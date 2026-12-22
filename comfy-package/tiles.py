"""Refines an image larger than the model's size in overlapping tiles."""

import cv2
import numpy as np


CELL = 16  # px; a multiple of every model's latent cell, so all tiles can share one noise field
TILE = 1024
OVERLAP = 192
BLEND = 96  # px over which neighboring tiles change over


def tile_starts(length):
    """Evenly spread starts of tiles that cover `length` (a multiple of CELL)."""
    if length <= TILE:
        return [0]
    count = -(-(length - OVERLAP) // (TILE - OVERLAP))
    return [round(i * (length - TILE) / (count - 1) / CELL) * CELL for i in range(count)]


def _weight(starts, i, size):
    """Weight of tile i along one axis. Neighbors change over in the middle of their overlap, away
    from the tile edges, where a tile knows least about its surroundings. All weights add up to 1."""
    position = np.arange(size) + 0.5

    def rise(border):
        t = np.clip((position - border) / BLEND + 0.5, 0, 1)
        return t * t * (3 - 2 * t)

    weight = np.ones(size)
    if i > 0:
        weight *= rise((starts[i - 1] + size - starts[i]) / 2)
    if i + 1 < len(starts):
        weight *= 1 - rise((starts[i + 1] - starts[i] + size) / 2)
    return weight


def plan(w, h, visible):
    """Tiles that show something of `visible` (None: everything) as (area, left, top, weight)."""
    xs, ys = tile_starts(w), tile_starts(h)
    tile_w, tile_h = min(TILE, w), min(TILE, h)
    result = []
    for row, top in enumerate(ys):
        for column, left in enumerate(xs):
            area = np.s_[top : top + tile_h, left : left + tile_w]
            weight = np.outer(_weight(ys, row, tile_h), _weight(xs, column, tile_w)).astype(np.float32)
            if visible is None or visible[area][weight > 0].any():
                result.append((area, left, top, weight[..., None]))
    return result


def _color_drift(source, tile):
    """Smooth color shift back to the source, otherwise neighboring tiles would differ in flat areas.
    The median ignores small objects that got another color; they would get a halo."""
    h, w = tile.shape[:2]
    grid = (w // CELL, h // CELL)
    difference = cv2.resize(source - tile, grid, interpolation=cv2.INTER_AREA).reshape(grid[1], grid[0], 3)
    difference = cv2.GaussianBlur(cv2.medianBlur(difference.astype(np.float32), 5), (0, 0), 2)
    return cv2.resize(difference.reshape(grid[1], grid[0], 3), (w, h), interpolation=cv2.INTER_CUBIC)


def refine(image, visible, run):
    """`run(tile, left, top, tile_count)` returns the refined tile. Images are float HxWx3 in 0..255."""
    h, w = image.shape[:2]
    bottom, right = -h % CELL, -w % CELL
    source = np.pad(image, ((0, bottom), (0, right), (0, 0)), mode="edge").astype(np.float32)
    if visible is not None:
        visible = np.pad(visible, ((0, bottom), (0, right)))
    result = source.copy()
    boxes = plan(source.shape[1], source.shape[0], visible)
    for area, left, top, weight in boxes:
        tile = run(source[area], left, top, len(boxes))
        tile = tile + _color_drift(source[area], tile)
        result[area] += (tile - source[area]) * weight
    return np.clip(result[:h, :w], 0, 255)
