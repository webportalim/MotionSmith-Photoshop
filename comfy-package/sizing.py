import math


def work_size(w, h, target_mp, multiple):
    """Generation size: about target_mp megapixels, the crop's aspect ratio, whole latent cells."""
    s = math.sqrt(target_mp * 1_000_000 / (w * h))

    def snap(v):
        return max(multiple, round(v * s / multiple) * multiple)

    return snap(w), snap(h)
