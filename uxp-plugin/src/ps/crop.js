// Pure geometry in whole document pixels. No Photoshop calls, so Node can test it.

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// Selection bounds may reach outside the canvas. Returns null when nothing is left inside it.
function clipToCanvas(bounds, doc) {
  const left = clamp(Math.floor(bounds.left), 0, doc.w);
  const top = clamp(Math.floor(bounds.top), 0, doc.h);
  const w = clamp(Math.ceil(bounds.right), 0, doc.w) - left;
  const h = clamp(Math.ceil(bounds.bottom), 0, doc.h) - top;
  return w > 0 && h > 0 ? { left, top, w, h } : null;
}

// The box is shifted inwards at the canvas edge, not cut, so an edge selection keeps its full context.
function computeCrop(sel, doc, p) {
  const longSide = Math.max(sel.w, sel.h);
  const pad = p.expand + Math.min(p.padMax, Math.max(p.padMin, Math.round(longSide * p.padRatio)));
  let w = Math.min(doc.w, Math.max(p.minCrop, sel.w + 2 * pad));
  let h = Math.min(doc.h, Math.max(p.minCrop, sel.h + 2 * pad));
  if (w / h > p.maxAspect) h = Math.min(doc.h, Math.ceil(w / p.maxAspect));
  if (h / w > p.maxAspect) w = Math.min(doc.w, Math.ceil(h / p.maxAspect));
  const left = clamp(Math.round(sel.left + sel.w / 2 - w / 2), 0, doc.w - w);
  const top = clamp(Math.round(sel.top + sel.h / 2 - h / 2), 0, doc.h - h);
  return { left, top, w, h };
}

// Outpaint: the canvas with `grow` px more on each side, and the old canvas in its coordinates.
function growCanvas(canvas, grow) {
  return {
    canvas: { w: canvas.w + grow.left + grow.right, h: canvas.h + grow.top + grow.bottom },
    old: { left: grow.left, top: grow.top, w: canvas.w, h: canvas.h },
  };
}

// Smallest box around everything that is new.
function newArea(canvas, grow) {
  const { canvas: all } = growCanvas(canvas, grow);
  const vertical = grow.top || grow.bottom;
  const horizontal = grow.left || grow.right;
  const box = { left: 0, top: 0, ...all };
  if (!vertical && !(grow.left && grow.right)) {
    if (grow.left) box.w = grow.left;
    else Object.assign(box, { left: canvas.w, w: grow.right });
  } else if (!horizontal && !(grow.top && grow.bottom)) {
    if (grow.top) box.h = grow.top;
    else Object.assign(box, { top: canvas.h, h: grow.bottom });
  }
  return box;
}

// 255 where the crop is outside the box, 0 inside it.
function maskOutside(box, crop) {
  const mask = new Uint8Array(crop.w * crop.h).fill(255);
  const x0 = Math.max(0, box.left - crop.left);
  const x1 = Math.min(crop.w, box.left + box.w - crop.left);
  const y1 = Math.min(crop.h, box.top + box.h - crop.top);
  for (let y = Math.max(0, box.top - crop.top); y < y1; y++) mask.fill(0, y * crop.w + x0, y * crop.w + x1);
  return mask;
}

// Photoshop trims empty edges from what it returns. Puts such a buffer back at its place in the
// full crop, zero elsewhere. `bounds` is where the buffer came from, in document pixels.
function placeInCrop(data, bounds, components, crop) {
  const w = bounds.right - bounds.left;
  const h = bounds.bottom - bounds.top;
  if (data.length !== w * h * components) {
    throw new Error(`Buffer has ${data.length} values, expected ${w}x${h}x${components}`);
  }
  if (bounds.left === crop.left && bounds.top === crop.top && w === crop.w && h === crop.h) return data;

  const out = new Uint8Array(crop.w * crop.h * components);
  const x0 = Math.max(bounds.left, crop.left);
  const x1 = Math.min(bounds.right, crop.left + crop.w);
  const y0 = Math.max(bounds.top, crop.top);
  const y1 = Math.min(bounds.bottom, crop.top + crop.h);
  if (x1 <= x0) return out;
  for (let y = y0; y < y1; y++) {
    const from = ((y - bounds.top) * w + x0 - bounds.left) * components;
    const to = ((y - crop.top) * crop.w + x0 - crop.left) * components;
    out.set(data.subarray(from, from + (x1 - x0) * components), to);
  }
  return out;
}

// Generation size and enlargement per axis; `size` is the workflow's { target_mp, multiple }.
// Same as sizing.py, only for display: the size that counts is computed there.
function workSize(crop, size) {
  const s = Math.sqrt((size.target_mp * 1e6) / (crop.w * crop.h));
  const snap = (v) => Math.max(size.multiple, Math.round((v * s) / size.multiple) * size.multiple);
  const work = { w: snap(crop.w), h: snap(crop.h) };
  return { ...work, scale: Math.max(crop.w / work.w, crop.h / work.h) };
}

module.exports = { clipToCanvas, computeCrop, growCanvas, maskOutside, newArea, placeInCrop, workSize };
