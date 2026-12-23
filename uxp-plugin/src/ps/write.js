const { app, constants, imaging } = require("photoshop");
const { SRGB } = require("./read.js");

const GROUP_NAME = "MotionSmith";

const findGroup = (doc) => doc.layers.find((l) => l.name === GROUP_NAME && l.kind === constants.LayerKind.GROUP);

// Adds the outpaint border: first left and top, then right and bottom.
async function growDocument(doc, { left, top, right, bottom }) {
  const { BOTTOMRIGHT, TOPLEFT } = constants.AnchorPosition;
  if (left || top) await doc.resizeCanvas(doc.width + left, doc.height + top, BOTTOMRIGHT);
  if (right || bottom) await doc.resizeCanvas(doc.width + right, doc.height + bottom, TOPLEFT);
}

async function resultGroup(doc) {
  const existing = findGroup(doc);
  if (existing) return existing;
  const group = await doc.createLayerGroup({ name: GROUP_NAME });
  if (doc.layers[0].id !== group.id) group.move(doc.layers[0], constants.ElementPlacement.PLACEBEFORE);
  return group;
}

// Adds the patch as a new layer in one history state. Call inside a modal.
// Pixels are 8-bit sRGB in crop size; without a mask no layer mask is added.
// `grow` enlarges the canvas in the same step, `scale` the whole picture.
async function writeLayer(executionContext, { documentID, crop, image, components, mask, layerName, historyName, grow, scale }) {
  const doc = app.documents.find((d) => d.id === documentID);
  if (!doc) throw new Error("The target document was closed.");

  const previous = app.activeDocument;
  // The layer DOM calls act on the active document.
  if (previous.id !== documentID) app.activeDocument = doc;
  const suspension = await executionContext.hostControl.suspendHistory({ documentID, name: historyName });

  if (grow) await growDocument(doc, grow);
  if (scale) await doc.resizeImage(doc.width * scale, doc.height * scale, doc.resolution, constants.ResampleMethod.BICUBICSMOOTHER);
  const group = await resultGroup(doc);
  const layer = await doc.createLayer({ name: layerName });
  layer.move(group, constants.ElementPlacement.PLACEINSIDE);

  const targetBounds = { left: crop.left, top: crop.top };
  const size = { width: crop.w, height: crop.h };
  const pixels = await imaging.createImageDataFromBuffer(image, {
    ...size, components, colorSpace: "RGB", colorProfile: SRGB,
  });
  try {
    await imaging.putPixels({ documentID, layerID: layer.id, imageData: pixels, targetBounds });
  } finally {
    pixels.dispose();
  }

  if (mask) {
    const maskData = await imaging.createImageDataFromBuffer(mask, {
      ...size, components: 1, colorSpace: "Grayscale",
    });
    try {
      await imaging.putLayerMask({ documentID, layerID: layer.id, imageData: maskData, targetBounds });
    } finally {
      maskData.dispose();
    }
  }

  // An exception above skips this: Photoshop then rolls the suspended document back itself.
  await executionContext.hostControl.resumeHistory(suspension);
  if (previous.id !== documentID) app.activeDocument = previous;
  return layer.id;
}

module.exports = { findGroup, writeLayer };
