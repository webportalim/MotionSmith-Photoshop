# MotionSmith LensArt for Adobe Photoshop

Sends the selection or the canvas in Photoshop to a local ComfyUI and puts the result back as a new masked layer.

## Requirements

- Windows, Photoshop 25.10 or later
- ComfyUI and at least one group of the models below. If a model is missing, the panel says so next to the workflow.

| Workflow | Files under `models` |
|---|---|
| Klein 4B | `diffusion_models/flux-2-klein-4b.safetensors`, `text_encoders/qwen_3_4b.safetensors`, `vae/flux2-vae.safetensors` |
| SDXL | `checkpoints/SDXL/realvisxlV50_v50LightningBakedvae_full_fp16.safetensors` |
| SDXL · ControlNet | The SDXL file and `controlnet/SDXL/controlnet-union-sdxl-1.0_promax.safetensors`. Also the [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) node package, which downloads its depth and line models on first use |
| SeedVR2 · Sharpen | `diffusion_models/seedvr2_3b_fp8_e4m3fn.safetensors`, `vae/seedvr2_ema_vae_fp16.safetensors` |
| Z-Image Turbo · Add detail | The Sharpen files and `diffusion_models/z_image_turbo_nvfp4.safetensors`, `text_encoders/qwen_3_4b.safetensors`, `vae/ae.safetensors` |

## 1. Building the packages

Skip this step if you already have the `.ccx` and `.zip` files. In the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-packages.ps1
```

The files are written to the `dist` folder.

## 2. ComfyUI package

1. Extract `motionsmith_ps-<version>.zip` into `ComfyUI\custom_nodes`. The result must be `custom_nodes\motionsmith_ps\__init__.py`.
2. Install the required Python package. For portable ComfyUI, in the folder that contains `python_embeded`:

   ```powershell
   .\python_embeded\python.exe -m pip install -r ComfyUI\custom_nodes\motionsmith_ps\requirements.txt
   ```

3. Restart ComfyUI. `http://127.0.0.1:8188/motionsmith/ps/health` should show the version.

## 3. Photoshop plugin

**With Creative Cloud:** Double-click `MotionSmith-LensArt-Photoshop-<version>.ccx`.

**Without Creative Cloud:** Close Photoshop and run this in the project folder. Keep the folder where it is, because the plugin is loaded from there.

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-plugin.ps1
```

To uninstall, add `-Remove` at the end.

Open Photoshop: **Plugins > MotionSmith LensArt**. A green dot at the top means the panel is connected. If ComfyUI runs at another address, change it under **Settings** at the bottom of the panel.

## Updating

The ComfyUI package and the plugin must have the same version. If they differ, the panel shows a warning with both versions.

1. Close ComfyUI, delete the `custom_nodes\motionsmith_ps` folder and extract the new `.zip` in the same place. If you added your own workflow files to this folder, back them up first.
2. Double-click the new `.ccx` file. Without Creative Cloud, close Photoshop and run `tools\install-plugin.ps1` again.
3. Reopen ComfyUI and Photoshop.

## Enhancing and enlarging

Choose **Enhance** under **Mode**. With a selection only that area is processed, otherwise the whole image. No prompt is needed.

- **Sharpen** (SeedVR2): Cleans up blurry, compressed or small images. This option stays closest to the original.
- **Add detail** (Z-Image Turbo): Sharpens, then adds texture such as skin, hair and fabric. The **High** setting can change faces.
- **Size:** 2x and 4x enlarge the whole image. The document grows too, and undo brings back its old size. The result can have at most 100 megapixels. With a selection the size does not change.

## Outpaint, reference and ControlNet

- **Outpaint:** Choose it as the mode and enter how many pixels to add on each side. The canvas grows when the result arrives; undo brings back its old size. Describe the scene briefly in the prompt (example: "an old town street at dusk"); without a prompt, dark edges may stay black.
- **Reference image** (Klein): Select the layer to use as the reference and press **Use active layer**. Mention the image in the prompt: "image 1" in txt2img, "image 2" in the other modes.
- **ControlNet** (SDXL): The result follows the depth, edges or lines of the document. txt2img also uses the picture on the canvas.

## Adding a model

Put two files into `motionsmith_ps\workflows`: the API JSON exported from ComfyUI (`name.api.json`) and `name.ms.json`, which connects it to the panel. Example: `sdxl_realvis_lightning`. No code change or ComfyUI restart is needed, just reopen Photoshop.
