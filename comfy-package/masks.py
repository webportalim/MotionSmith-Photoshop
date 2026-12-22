"""Two different masks come from the Photoshop selection S.

Model mask: where the model may paint, S grown by a few pixels to whole latent cells. The workflow
keeps the latent outside of it, so there the patch equals the document apart from VAE loss.
Layer mask: where the patch is visible. It covers everything the model painted and fades out beyond
it. Fading inside the painted area would cut through new objects that end near the mask edge.
"""

import math

import cv2
import numpy as np


def model_mask(selection, expand, work_size, cell):
    """Boolean mask in work size, in whole latent cells: S > 0 grown by `expand` crop pixels."""
    outside = (selection == 0).astype(np.uint8)
    if outside.all():
        raise ValueError("selection is empty")
    distance = cv2.distanceTransform(outside, cv2.DIST_L2, cv2.DIST_MASK_PRECISE)
    grown = distance <= expand

    # Every latent cell touched by the mask belongs to it.
    cells = _any_per_cell(_any_per_cell(grown, work_size[1] // cell, 0), work_size[0] // cell, 1)
    return cells.repeat(cell, axis=0).repeat(cell, axis=1)


def _any_per_cell(mask, count, axis):
    length = mask.shape[axis]
    if count >= length:  # crop smaller than the latent: several cells per pixel
        return mask.take(np.arange(count) * length // count, axis=axis)
    starts = -(-np.arange(count) * length // count)  # rounded up
    return np.logical_or.reduceat(mask, starts, axis=axis)


def layer_mask(selection, expand, feather, work_size, cell):
    """S grown over the model mask, keeping its own soft edge, plus a feathered rim."""
    h, w = selection.shape
    cell_in_crop = cell * max(w / work_size[0], h / work_size[1])
    # A touched cell reaches at most one cell diagonal further than the grown selection.
    radius = expand + math.ceil(cell_in_crop * math.sqrt(2)) + feather
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))
    mask = cv2.dilate(selection, kernel)
    if feather <= 0:
        return mask
    size = 2 * feather + 1  # the blur ends at `feather`, so painted pixels stay fully visible
    # Replicated border: without it the mask fades at the canvas edge.
    return cv2.GaussianBlur(mask, (size, size), feather / 3, borderType=cv2.BORDER_REPLICATE)
