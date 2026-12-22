import cv2
import numpy as np
from PIL import Image

COLOR_LIMIT = 12.0  # 8-bit levels
MIN_OUTSIDE = 0.05  # share of the crop needed for color matching
GRID = 16  # px per color measurement


def flatten_alpha(pixels):
    """RGB from RGB or RGBA; transparent areas get the average color of the opaque ones."""
    if pixels.shape[2] == 3:
        return pixels
    alpha = pixels[..., 3:].astype(np.float32) / 255
    if alpha.min() == 1:
        return pixels[..., :3].copy()
    rgb = pixels[..., :3].astype(np.float32)
    weight = alpha.sum()
    mean = (rgb * alpha).sum(axis=(0, 1)) / weight if weight else np.full(3, 255.0)
    return np.rint(rgb * alpha + mean * (1 - alpha)).astype(np.uint8)


def resize(image, size):
    """Lanczos for a float HxWx3 image; PIL's version also filters correctly when shrinking."""
    if (image.shape[1], image.shape[0]) == tuple(size):
        return image
    channels = [Image.fromarray(image[..., c].astype(np.float32)).resize(size, Image.Resampling.LANCZOS) for c in range(3)]
    return np.stack([np.asarray(c) for c in channels], axis=-1)


def color_correction(original, result, painted):
    """Smooth HxWx3 color shift that matches the result to the original.

    The VAE changes colors differently from place to place. The error is measured where the model did
    not paint and carried smoothly into the painted area.
    """
    outside = ~painted
    if outside.mean() < MIN_OUTSIDE:
        return np.zeros(3, np.float32)
    h, w = painted.shape
    grid = (max(1, w // GRID), max(1, h // GRID))
    outside = outside.astype(np.float32)
    difference = (original.astype(np.float32) - result) * outside[..., None]
    difference = cv2.resize(difference, grid, interpolation=cv2.INTER_AREA).reshape(grid[1], grid[0], 3)
    weight = cv2.resize(outside, grid, interpolation=cv2.INTER_AREA).reshape(grid[1], grid[0])

    # Close measurements dominate; far ones only count where there are no close ones.
    total = np.zeros_like(difference)
    total_weight = np.zeros_like(weight)
    sigma, share = 1.0, 1.0
    while True:
        total += share * cv2.GaussianBlur(difference, (0, 0), sigma).reshape(difference.shape)
        total_weight += share * cv2.GaussianBlur(weight, (0, 0), sigma)
        if sigma >= max(grid):
            break
        sigma, share = sigma * 2, share * 0.1
    field = np.clip(total / total_weight[..., None], -COLOR_LIMIT, COLOR_LIMIT)
    return cv2.resize(field, (w, h), interpolation=cv2.INTER_CUBIC)


def stitch(original, output, painted):
    """uint8 patch in crop size. `output` is HxWx3 in 0..255, `painted` the model mask or None."""
    h, w = original.shape[:2]
    result = resize(output, (w, h))
    if painted is not None:
        rows = np.arange(h) * painted.shape[0] // h
        columns = np.arange(w) * painted.shape[1] // w
        result = result + color_correction(original, result, painted[rows][:, columns])
    return np.clip(np.rint(result), 0, 255).astype(np.uint8)
