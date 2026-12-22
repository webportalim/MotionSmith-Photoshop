import numpy as np
import torch

from . import tiles
from .sizing import work_size
from .stitch import resize, stitch
from .store import jobs

REFERENCE_MP = 1.0


def _job(job_id):
    job = jobs.get(job_id)
    if job is None:
        raise RuntimeError(f"MotionSmith PS job {job_id!r} is not in memory. Start it from the Photoshop panel.")
    return job


def _to_tensor(pixels):
    return torch.from_numpy(np.clip(pixels, 0, 255).astype(np.float32) / 255)[None]


def _to_numpy(image):
    return image[0, ..., :3].cpu().float().numpy() * 255


class MSPSInput:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"job_id": ("STRING", {"default": ""})}}

    RETURN_TYPES = ("IMAGE", "MASK", "INT", "INT", "IMAGE")
    RETURN_NAMES = ("image", "mask", "width", "height", "source")
    FUNCTION = "load"
    CATEGORY = "MotionSmith"
    DESCRIPTION = "Pixels and model mask sent by the MotionSmith PS panel, in generation size. In txt2img the image is grey; source is always the document."

    def load(self, job_id):
        job = _job(job_id)
        h, w = job.work_image.shape[:2]
        painted = np.ones((h, w), bool) if job.painted is None else job.painted
        source = resize(job.original.astype(np.float32), (w, h))
        return _to_tensor(job.work_image), torch.from_numpy(painted.astype(np.float32))[None], w, h, _to_tensor(source)


class MSPSReference:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"conditioning": ("CONDITIONING",), "vae": ("VAE",), "job_id": ("STRING", {"default": ""})}}

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "append"
    CATEGORY = "MotionSmith"
    DESCRIPTION = "For edit models: adds the panel's reference picture as one more reference latent, if there is one."

    def append(self, conditioning, vae, job_id):
        picture = _job(job_id).reference
        if picture is None:
            return (conditioning,)
        import node_helpers  # only inside ComfyUI; the tests import this module without it

        h, w = picture.shape[:2]
        size = work_size(w, h, min(REFERENCE_MP, w * h / 1e6), tiles.CELL)
        latent = vae.encode(_to_tensor(resize(picture.astype(np.float32), size)))
        return (node_helpers.conditioning_set_values(conditioning, {"reference_latents": [latent]}, append=True),)


class MSPSLora:
    def __init__(self):
        self.loader = None

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "clip": ("CLIP",),
                "lora_name": ("STRING", {"default": ""}),
                "strength": ("FLOAT", {"default": 1.0, "min": -10.0, "max": 10.0, "step": 0.05}),
            }
        }

    RETURN_TYPES = ("MODEL", "CLIP")
    FUNCTION = "load"
    CATEGORY = "MotionSmith"
    DESCRIPTION = "ComfyUI's LoRA loader, but an empty name means no LoRA."

    def load(self, model, clip, lora_name, strength):
        if not lora_name:
            return (model, clip)
        if self.loader is None:
            from nodes import LoraLoader  # ComfyUI's; the tests import this module without it

            self.loader = LoraLoader()
        return self.loader.load_lora(model, clip, lora_name, strength, strength)


class MSPSDetail:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "vae": ("VAE",),
                "noise": ("NOISE",),
                "guider": ("GUIDER",),
                "sampler": ("SAMPLER",),
                "sigmas": ("SIGMAS",),
                "job_id": ("STRING", {"default": ""}),
            }
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "refine"
    CATEGORY = "MotionSmith"
    DESCRIPTION = "If the panel asked for detail: enlarges the result to the crop and refines it in tiles."

    def refine(self, image, vae, noise, guider, sampler, sigmas, job_id):
        job = _job(job_id)
        if not job.header["params"].get("detail"):
            return (image,)
        import comfy.utils  # only inside ComfyUI; the tests import this module without it

        source = stitch(job.original, _to_numpy(image), job.painted)
        h, w = (-(-side // tiles.CELL) * tiles.CELL for side in source.shape[:2])
        progress = None
        field = None

        def run(tile, left, top, count):
            nonlocal field, progress
            progress = progress or comfy.utils.ProgressBar(count * (len(sigmas) - 1))
            latent = vae.encode(torch.from_numpy(tile / 255)[None])
            cell = tile.shape[0] // latent.shape[2]
            if field is None:
                field = noise.generate_noise({"samples": torch.zeros((1, latent.shape[1], h // cell, w // cell))})
            y, x = top // cell, left // cell
            tile_noise = field[:, :, y : y + latent.shape[2], x : x + latent.shape[3]]
            samples = guider.sample(
                tile_noise, latent, sampler, sigmas, callback=lambda *_: progress.update(1), disable_pbar=True, seed=noise.seed
            )
            return _to_numpy(vae.decode(samples))

        result = tiles.refine(source, job.layer_mask, run)
        return (torch.from_numpy(result.astype(np.float32) / 255)[None],)


class MSPSOutput:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",), "job_id": ("STRING", {"default": ""})}}

    RETURN_TYPES = ()
    FUNCTION = "store"
    OUTPUT_NODE = True
    CATEGORY = "MotionSmith"
    DESCRIPTION = "Fits the result to the Photoshop crop and keeps it in memory for the panel."

    def store(self, image, job_id):
        job = _job(job_id)
        job.patch = stitch(job.original, _to_numpy(image), job.painted)
        return {}


NODE_CLASS_MAPPINGS = {"MSPSInput": MSPSInput, "MSPSReference": MSPSReference, "MSPSLora": MSPSLora, "MSPSDetail": MSPSDetail, "MSPSOutput": MSPSOutput}
NODE_DISPLAY_NAME_MAPPINGS = {"MSPSInput": "MS PS Input", "MSPSReference": "MS PS Reference", "MSPSLora": "MS PS LoRA", "MSPSDetail": "MS PS Detail", "MSPSOutput": "MS PS Output"}
