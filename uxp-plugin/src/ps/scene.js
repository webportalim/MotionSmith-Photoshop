const { constants } = require("photoshop");
const { clipToCanvas } = require("./crop.js");
const { runModal } = require("./modal.js");
const { detectMode, isBlank } = require("./mode.js");
const { readThumbnail } = require("./read.js");

// Snapshot of what the document allows and what is selected. Throws on unsupported documents.
function readScene(doc) {
  const depth = doc.bitsPerChannel;
  const supportedDepth = depth === constants.BitsPerChannelType.EIGHT || depth === constants.BitsPerChannelType.SIXTEEN;
  if (doc.mode !== constants.DocumentMode.RGB || !supportedDepth) {
    throw new Error("An RGB document with 8 or 16 bits is needed.");
  }
  const canvas = { w: doc.width, h: doc.height };
  const bounds = doc.selection.bounds;
  return { documentID: doc.id, canvas, selection: bounds ? clipToCanvas(bounds, canvas) : null };
}

async function readMode(scene, timeOut) {
  const { data, components } = await runModal(
    "MotionSmith: mode",
    () => readThumbnail(scene.documentID, scene.canvas),
    timeOut
  );
  return detectMode(!isBlank(data, components), scene.selection !== null);
}

module.exports = { readScene, readMode };
