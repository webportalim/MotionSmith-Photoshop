module.exports = {
  // The panel's settings replace serverUrl, crop.padRatio and feather: see settings.js.
  serverUrl: "http://127.0.0.1:8188",
  // Photoshop retries for this long when another modal is open (seconds).
  modalTimeOut: 10,
  // Starting values from the plan; tuned with real images.
  crop: {
    padRatio: 0.35,
    padMin: 128,
    padMax: 512,
    minCrop: 512,
    maxAspect: 3.0,
    expand: 8,
  },
  feather: 16,
  // Long side of the reference picture that is sent, px.
  referenceSize: 1024,
  // From this enlargement per axis on, the panel offers the detailed mode.
  detailScale: 1.5,
  // Largest result of the enhance mode, px. The package has the same limit.
  maxResult: 100e6,
  // Default denoise per mode. inpaint_fill and txt2img and outpaint always start from noise.
  denoise: { inpaint_fill: 1.0, txt2img: 1.0, outpaint: 1.0, inpaint_refine: 0.45, img2img: 0.55 },
};
