// Mode detection without Photoshop calls, so Node can test it.

const MODE_LABELS = {
  txt2img: "txt2img",
  img2img: "img2img",
  inpaint_fill: "Inpaint · doldur",
  inpaint_refine: "Inpaint · değiştir",
  outpaint: "Outpaint",
  enhance: "İyileştir",
};

const TOLERANCE = 2; // 8-bit levels

// Blank: fully transparent, or one flat color (white, black, grey) over the whole canvas.
function isBlank(data, components) {
  const min = new Array(components).fill(255);
  const max = new Array(components).fill(0);
  let visible = false;
  let hidden = false;
  for (let i = 0; i < data.length; i += components) {
    if (components === 4 && data[i + 3] === 0) {
      hidden = true; // its color has no meaning
      if (visible) return false;
      continue;
    }
    if (hidden) return false;
    visible = true;
    for (let c = 0; c < components; c++) {
      if (data[i + c] < min[c]) min[c] = data[i + c];
      if (data[i + c] > max[c]) max[c] = data[i + c];
    }
    for (let c = 0; c < components; c++) if (max[c] - min[c] > TOLERANCE) return false;
  }
  return true;
}

function detectMode(hasContent, hasSelection) {
  if (!hasContent) return "txt2img";
  return hasSelection ? "inpaint_fill" : "img2img";
}

// txt2img also works without a selection.
const usesSelection = (mode) => mode === "inpaint_fill" || mode === "inpaint_refine";

// These paint completely new content, so there is no denoise to choose.
const startsFromNoise = (mode) => ["inpaint_fill", "txt2img", "outpaint"].includes(mode);

module.exports = { startsFromNoise, MODE_LABELS, isBlank, detectMode, usesSelection };
