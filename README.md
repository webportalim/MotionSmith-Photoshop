# MotionSmith LensArt for Adobe Photoshop

[![MotionSmith LensArt for Adobe Photoshop](uxp-plugin/assets/lensart.jpg)](https://www.motionsmithai.com/p/motionsmith-lensart-photoshop.html)

A free, open source Photoshop panel that sends the selection or the canvas to ComfyUI on your own computer and puts the result back as a new layer. Fill, replace, outpaint, sharpen, add detail and enlarge.

**[Download for Windows (.zip)](https://huggingface.co/Serqan/MotionSmith-LensArt-Photoshop-Plugin)** · [Product page](https://www.motionsmithai.com/p/motionsmith-lensart-photoshop.html) · [Documentation](https://www.motionsmithai.com/p/motionsmith-lensart-photoshop-docs.html)

## Requirements

- Windows, 64-bit, and Photoshop 25.10 or later
- An NVIDIA graphics card with a current driver. Without one it runs on the processor, which is very slow.
- [Git](https://git-scm.com/download/win) and 64-bit [Python 3.12](https://www.python.org/downloads/windows/). Python is not needed if you already have the portable build of ComfyUI.
- About 10 GB of free disk space for ComfyUI, plus 9.5 to 34.3 GB for the models you choose

## Install

1. [Download the .zip](https://huggingface.co/Serqan/MotionSmith-LensArt-Photoshop-Plugin) and extract all of it into the folder where you want ComfyUI. Leave the `motionsmith_ps-<version>.zip` inside it as it is.
2. Close ComfyUI if it is running. Double-click `MotionSmith_Photoshop-setup_backend.bat`. If you already have ComfyUI, enter its folder; otherwise press Enter to install a new one.
3. Read the last lines. If they say `WITH PROBLEMS`, fix what is listed and run the file again.
4. Double-click `MotionSmith_Photoshop-download_models.bat` and choose the models. Klein 4B (16.1 GB) is enough to start. If a download stops, run the file again and it continues.
5. Close Photoshop and double-click `MotionSmith_Photoshop-install_plugin.bat`. It installs the panel from the `.ccx` file next to it, and Creative Cloud is not needed.
6. In Photoshop, open **Plugins > MotionSmith LensArt** and press **Start ComfyUI** at the top. Photoshop asks for permission, then the ComfyUI window opens. Leave it open. A green dot means the panel is connected. You can also start ComfyUI yourself with `run_comfyui_lensart.bat` in its folder.

If ComfyUI runs at another address, change it under **Settings** at the bottom of the panel. The button is only there for the standard address.

To update, extract the new download, close ComfyUI and Photoshop, run the setup file again with your ComfyUI folder and then `MotionSmith_Photoshop-install_plugin.bat`. The panel shows a warning if the two versions differ.

## Use

| Modes and workflows | Options below them | Presets and settings |
|---|---|---|
| ![Prompt, modes and workflows](docs/panel-modes.png) | ![Source, ControlNet, numbers and LoRA](docs/panel-options.png) | ![Prompt presets, settings and links](docs/panel-settings.png) |

1. Open an RGB image with 8 or 16 bits and select the area you want to change.
2. Write what should appear there. Leave **Mode** on **Auto** or choose one below.
3. Press **Generate**. The result arrives as a new layer, masked to your selection. One undo removes it. If **Generate** is off, the line below it says why.

| Mode | What it does |
|---|---|
| Auto | txt2img on an empty canvas, Fill with a selection, img2img otherwise |
| Fill | Paints new content into the selection |
| Replace | Changes the selected content but keeps part of it. A higher **Denoise** changes more |
| img2img | Reworks the whole image |
| txt2img | Creates a new image from the prompt |
| Outpaint | Adds the pixels you enter on each side |
| Enhance | Sharpens, adds detail and enlarges |

- **Source** is what the model sees: everything visible, the picture without earlier results, or only the active layer.
- **Variants** makes up to 8 results, each on its own layer. **Lock seed** keeps the seed, so that you can compare other settings.
- **LoRA** lists the files in ComfyUI's `loras` folder. Use one that is made for the chosen model.

### Enhancing and enlarging

Choose **Enhance** under **Mode**. With a selection only that area is processed, otherwise the whole image. No prompt is needed.

- **Sharpen** (SeedVR2): Cleans up blurry, compressed or small images. This option stays closest to the original.
- **Add detail** (Z-Image Turbo): Sharpens, then adds texture such as skin, hair and fabric. The **High** setting can change faces.
- **Size:** 2x and 4x enlarge the whole image. The document grows too, and undo brings back its old size. The result can have at most 100 megapixels. With a selection the size does not change.

### Outpaint, reference and ControlNet

- **Outpaint:** Choose it as the mode and enter how many pixels to add on each side. The canvas grows when the result arrives; undo brings back its old size. Describe the scene briefly in the prompt (example: "an old town street at dusk"); without a prompt, dark edges may stay black.
- **Reference image** (Klein): Select the layer to use as the reference and press **Use active layer**. Mention the image in the prompt: "image 1" in txt2img, "image 2" in the other modes.
- **ControlNet** (SDXL): The result follows the depth, edges or lines of the document. txt2img also uses the picture on the canvas.

## Models

The download file saves the models under these names. If you add them by hand, use the same ones. If a model is missing, the panel says so next to the workflow.

| Workflow | Files under `models` |
|---|---|
| Klein 4B | `diffusion_models/flux-2-klein-4b.safetensors`, `text_encoders/qwen_3_4b.safetensors`, `vae/flux2-vae.safetensors` |
| SDXL | `checkpoints/SDXL/realvisxlV50_v50LightningBakedvae_full_fp16.safetensors` |
| SDXL · ControlNet | The SDXL file and `controlnet/SDXL/controlnet-union-sdxl-1.0_promax.safetensors`. Also the [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) node package, which downloads its depth and line models on first use |
| SeedVR2 · Sharpen | `diffusion_models/seedvr2_3b_fp8_e4m3fn.safetensors`, `vae/seedvr2_ema_vae_fp16.safetensors` |
| Z-Image Turbo · Add detail | The Sharpen files and `diffusion_models/z_image_turbo_nvfp4.safetensors`, `text_encoders/qwen_3_4b.safetensors`, `vae/ae.safetensors` |

### Adding a model

Put two files into `motionsmith_ps\workflows`: the API JSON exported from ComfyUI (`name.api.json`) and `name.ms.json`, which connects it to the panel. Example: `sdxl_realvis_lightning`. No code change or ComfyUI restart is needed, just reopen Photoshop.

## Develop

`uxp-plugin` is the Photoshop panel, `comfy-package` the ComfyUI nodes. The panel needs no build step.

1. Link or copy `comfy-package` to `ComfyUI\custom_nodes\motionsmith_ps` and install its `requirements.txt` with ComfyUI's Python.
2. Close Photoshop and register the panel from this folder. Add `-Remove` to undo it.

   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\install-plugin.ps1
   ```

3. Restart Photoshop after a change in the panel, and ComfyUI after a change in Python.

Run the tests with `node --test tests/js/*.js` and, with ComfyUI's Python, `python -m unittest discover -s tests/python`. This builds the download into `dist`:

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-packages.ps1
```

## License

[GPL-3.0](LICENSE). You may use, change and share it, also commercially. If you share a changed version, share its source under the same license. ComfyUI, the other nodes and the models have their own licenses.

Adobe and Photoshop are trademarks of Adobe Inc. This plugin is not made or endorsed by Adobe.
