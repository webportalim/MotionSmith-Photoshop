// Pixel round trip of the active document through the package's echo route.
const { app, imaging } = require("photoshop");
const config = require("../../uxp-plugin/src/config.js");
const { computeCrop } = require("../../uxp-plugin/src/ps/crop.js");
const { runModal } = require("../../uxp-plugin/src/ps/modal.js");
const { cropBounds, readPixels, readSelection, toCropBuffer } = require("../../uxp-plugin/src/ps/read.js");
const { readScene } = require("../../uxp-plugin/src/ps/scene.js");
const { writeLayer } = require("../../uxp-plugin/src/ps/write.js");

// Number of differing values, the largest difference and the signed mean per component: rounding
// averages out to about 0, a color shift does not. Color under zero alpha has no meaning.
function difference(a, b, components) {
  if (a.length !== b.length) throw new Error(`Buffer sizes differ: ${a.length} and ${b.length}`);
  let count = 0;
  let max = 0;
  const sum = new Array(components).fill(0);
  for (let i = 0; i < a.length; i += components) {
    if (components === 4 && a[i + 3] === 0 && b[i + 3] === 0) continue;
    for (let c = 0; c < components; c++) {
      const d = b[i + c] - a[i + c];
      if (d === 0) continue;
      count++;
      max = Math.max(max, Math.abs(d));
      sum[c] += d;
    }
  }
  const pixels = a.length / components;
  return { count, max, mean: sum.map((v) => Number((v / pixels).toFixed(3))) };
}

function withAlpha({ data, components }) {
  if (components === 4) return data;
  const out = new Uint8Array((data.length / 3) * 4);
  for (let i = 0, o = 0; i < data.length; i += 3, o += 4) {
    out[o] = data[i];
    out[o + 1] = data[i + 1];
    out[o + 2] = data[i + 2];
    out[o + 3] = 255;
  }
  return out;
}

// echo(header, image, mask) resolves to the unpacked answer.
async function testPixels(echo) {
  const doc = app.activeDocument;
  if (!doc) throw new Error("No document is open.");
  const { documentID, canvas, selection } = readScene(doc);
  const crop = selection ? computeCrop(selection, canvas, config.crop) : { left: 0, top: 0, ...canvas };

  const source = await runModal("MotionSmith: read", async () => ({
    pixels: await readPixels(documentID, crop),
    mask: selection ? await readSelection(documentID, crop) : null,
  }));

  const size = { w: crop.w, h: crop.h };
  const result = await echo(
    {
      crop,
      doc: canvas,
      image: { ...size, components: source.pixels.components },
      mask: source.mask && { ...size, components: 1 },
    },
    source.pixels.data,
    source.mask
  );

  const layerID = await runModal("MotionSmith: write", (context) =>
    writeLayer(context, {
      documentID,
      crop,
      image: result.image,
      components: result.header.image.components,
      mask: result.mask,
      layerName: "MS echo",
      historyName: "MotionSmith: echo",
    })
  );

  return runModal("MotionSmith: compare", async () => {
    const before = withAlpha(source.pixels);
    const layer = withAlpha(await readPixels(documentID, crop, layerID));
    const composite = withAlpha(await readPixels(documentID, crop));
    const report = {
      crop,
      layer: difference(before, layer, 4),
      composite: difference(before, composite, 4),
    };
    if (source.mask) {
      const mask = await imaging.getLayerMask({ documentID, layerID, sourceBounds: cropBounds(crop) });
      report.mask = difference(source.mask, (await toCropBuffer(mask, crop)).data, 1);
    }
    return report;
  });
}

module.exports = { testPixels };
