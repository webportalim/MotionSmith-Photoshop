const { imaging } = require("photoshop");
const { placeInCrop } = require("./crop.js");

const SRGB = "sRGB IEC61966-2.1";
const THUMBNAIL = 256;

// Photoshop's 16-bit range is 0..32768.
function to8Bit(data) {
  if (data instanceof Uint8Array) return data;
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = (data[i] * 255 + 16384) >> 15;
  return out;
}

async function toCropBuffer({ imageData, sourceBounds }, crop) {
  try {
    const components = imageData.components;
    return { data: placeInCrop(to8Bit(await imageData.getData()), sourceBounds, components, crop), components };
  } finally {
    imageData.dispose();
  }
}

const cropBounds = (crop) => ({
  left: crop.left,
  top: crop.top,
  right: crop.left + crop.w,
  bottom: crop.top + crop.h,
});

// 8-bit sRGB pixels of the whole crop. Without layerID: the composite. Call inside a modal.
// Read in document depth: componentSize 8 fails on 16-bit documents with alpha (Photoshop 26.5).
async function readPixels(documentID, crop, layerID) {
  const options = {
    documentID,
    sourceBounds: cropBounds(crop),
    colorSpace: "RGB",
    colorProfile: SRGB,
    applyAlpha: false,
  };
  if (layerID !== undefined) options.layerID = layerID;
  return toCropBuffer(await imaging.getPixels(options), crop);
}

// Selection with its soft edge, one byte per pixel. Call inside a modal.
async function readSelection(documentID, crop) {
  const result = await imaging.getSelection({ documentID, sourceBounds: cropBounds(crop) });
  return (await toCropBuffer(result, crop)).data;
}

// The visible pixels of one layer, at most `longSide` px: { data, w, h, components }. Inside a modal.
async function readLayer(documentID, layer, canvas, longSide) {
  const { left, top, right, bottom } = layer.boundsNoEffects;
  const box = { left: Math.max(0, left), top: Math.max(0, top), right: Math.min(canvas.w, right), bottom: Math.min(canvas.h, bottom) };
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  if (w <= 0 || h <= 0) throw new Error("The selected layer has no pixels inside the canvas.");
  const options = { documentID, layerID: layer.id, sourceBounds: box, colorSpace: "RGB", colorProfile: SRGB, applyAlpha: false };
  if (Math.max(w, h) > longSide) options.targetSize = w >= h ? { width: longSide } : { height: longSide };
  const { imageData } = await imaging.getPixels(options);
  try {
    const { width, height, components } = imageData;
    return { data: to8Bit(await imageData.getData()), w: width, h: height, components };
  } finally {
    imageData.dispose();
  }
}

// Small copy of the composite for the content test. Takes a few ms.
async function readThumbnail(documentID, canvas) {
  const { imageData } = await imaging.getPixels({
    documentID,
    targetSize: canvas.w >= canvas.h ? { width: Math.min(THUMBNAIL, canvas.w) } : { height: Math.min(THUMBNAIL, canvas.h) },
    colorSpace: "RGB",
    colorProfile: SRGB,
    applyAlpha: false,
  });
  try {
    return { data: to8Bit(await imageData.getData()), components: imageData.components };
  } finally {
    imageData.dispose();
  }
}

module.exports = { SRGB, cropBounds, toCropBuffer, readLayer, readPixels, readSelection, readThumbnail };
