import math
import uuid

import cv2
import numpy as np

from .masks import layer_mask, model_mask
from .protocol import ProtocolError
from .sizing import work_size
from .stitch import flatten_alpha, resize
from .store import Job

INPAINT_MODES = ("inpaint_fill", "inpaint_refine", "outpaint")
MODES = INPAINT_MODES + ("img2img", "txt2img", "enhance")
SCALES = (1, 2, 4)
MAX_OUTPUT_PIXELS = 100_000_000
# Enhance works twice as large as the result and shrinks it: small faces and text survive only that way.
ENHANCE_MARGIN = 2
ENHANCE_PIXELS = 16_000_000  # above this size the margin gets smaller, down to none
MAX_EDGE = 1024  # feather and expand, px
NOISE_CELL = 5  # px, in generation size


def _edge_param(params, name):
    value = params.get(name, 0)
    if type(value) is not int or not 0 <= value <= MAX_EDGE:
        raise ProtocolError(f"params.{name} must be an integer from 0 to {MAX_EDGE}")
    return value


def check_header(header):
    try:
        valid_id = str(uuid.UUID(header.get("job_id"))) == header["job_id"]
    except (ValueError, TypeError, AttributeError):
        valid_id = False
    if not valid_id:
        raise ProtocolError("job_id must be a lowercase UUID")
    if header.get("mode") not in MODES:
        raise ProtocolError(f"mode must be one of {MODES}")
    if not isinstance(header.get("params"), dict):
        raise ProtocolError("params is missing")
    masked = header.get("mask") is not None
    if header["mode"] in INPAINT_MODES and not masked:
        raise ProtocolError("inpaint modes need a mask")
    if header["mode"] == "img2img" and masked:
        raise ProtocolError("img2img takes no mask")


def _prepare_enhance(message, original):
    """The result is the crop, enlarged by params.scale. All of it is new, so nothing is masked for the model."""
    header = message.header
    h, w = original.shape[:2]
    scale = header["params"].get("scale", 1)
    if type(scale) is not int or scale not in SCALES:
        raise ProtocolError(f"params.scale must be one of {SCALES}")
    if w * h * scale * scale > MAX_OUTPUT_PIXELS:
        raise ProtocolError(f"the result would have more than {MAX_OUTPUT_PIXELS // 1_000_000} megapixels")
    visible = None
    if message.mask is not None:
        if scale != 1:
            raise ProtocolError("a selection cannot be enlarged")
        selection = _selection(message)
        # The whole crop is new and in place, so the rim only hides the change.
        visible = layer_mask(selection, 0, _edge_param(header["params"], "feather"), (w, h), 1)
    size = (w * scale, h * scale)
    margin = min(ENHANCE_MARGIN, max(1, math.sqrt(ENHANCE_PIXELS / (size[0] * size[1]))))

    def enlarged(factor):  # 8-bit, because these pictures can be large
        result = resize(original.astype(np.float32), (round(size[0] * factor), round(size[1] * factor)))
        return np.clip(np.rint(result), 0, 255).astype(np.uint8)

    target = enlarged(1)
    return Job(header["job_id"], header, target, target if margin == 1 else enlarged(margin), None, visible)


def _selection(message):
    plane = message.header["mask"]
    selection = np.frombuffer(message.mask, np.uint8).reshape(plane["h"], plane["w"])
    if not selection.any():
        raise ProtocolError("the selection is empty")
    return selection


def _pixels(buffer, plane):
    return flatten_alpha(np.frombuffer(buffer, np.uint8).reshape(plane["h"], plane["w"], plane["components"]))


def _extend_edges(original, new):
    """Repeats the edge pixels of the old picture over the new area; `new` is the mask around it."""
    rows, columns = (np.flatnonzero((new == 0).any(axis=axis)) for axis in (1, 0))
    if not rows.size:
        raise ProtocolError("nothing of the old picture is in the crop")
    top, bottom, left, right = rows[0], rows[-1] + 1, columns[0], columns[-1] + 1
    h, w = new.shape
    return np.pad(original[top:bottom, left:right], ((top, h - bottom), (left, w - right), (0, 0)), mode="edge")


def _blur_and_noise(image, new):
    """Makes the new area of an outpaint image visibly unfinished, in the colors next to it.

    Edit models keep what looks finished (stripes, plain blur, a flat color). They replace noise when
    the workflow's outpaint instruction tells them to.
    """
    h, w = new.shape
    distance = cv2.distanceTransform(new.astype(np.uint8), cv2.DIST_L2, 5)
    result = image
    for part in (0.004, 0.01, 0.025, 0.06):
        sigma = part * max(w, h)
        share = np.clip(distance / (2 * sigma), 0, 1)[..., None]
        result = result * (1 - share) + cv2.GaussianBlur(image, (0, 0), sigma) * share
    noise = np.random.default_rng(0).normal(0, 20, (h // NOISE_CELL + 1, w // NOISE_CELL + 1, 3))
    noise = noise.repeat(NOISE_CELL, 0).repeat(NOISE_CELL, 1)[:h, :w]
    return np.where(new[..., None], np.clip(result + noise, 0, 255), image).astype(np.float32)


def prepare(message, size):
    """Buffers to a job in generation size. `size` is the workflow's {"target_mp", "multiple"}."""
    header = message.header
    plane = header["image"]
    original = _pixels(message.image, plane)
    if header["mode"] == "enhance":
        return _prepare_enhance(message, original)
    w, h = plane["w"], plane["h"]
    cell = size["multiple"]
    work = work_size(w, h, size["target_mp"], cell)
    reference = None if message.reference is None else _pixels(message.reference, header["reference"])

    painted = visible = None
    if message.mask is not None:
        selection = _selection(message)
        if header["mode"] == "outpaint":
            original = _extend_edges(original, selection)
        if header["mode"] == "txt2img":  # nothing around the selection to blend with
            visible = selection.copy()
        else:
            feather = _edge_param(header["params"], "feather")
            expand = _edge_param(header["params"], "expand")
            painted = model_mask(selection, expand, work, cell)
            visible = layer_mask(selection, expand, feather, work, cell)

    if header["mode"] == "txt2img":
        # Models without an empty start would let a white canvas shine through.
        image = np.full((work[1], work[0], 3), 127.5, np.float32)
    else:
        image = np.clip(resize(original.astype(np.float32), work), 0, 255)
        if header["mode"] == "outpaint":
            image = _blur_and_noise(image, cv2.resize(selection, work, interpolation=cv2.INTER_AREA) > 0)
    return Job(header["job_id"], header, original, image, painted, visible, reference)
