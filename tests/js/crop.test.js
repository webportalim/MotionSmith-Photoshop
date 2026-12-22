const test = require("node:test");
const assert = require("node:assert/strict");
const { clipToCanvas, computeCrop, growCanvas, maskOutside, newArea, placeInCrop, workSize } = require("../../uxp-plugin/src/ps/crop.js");
const params = require("../../uxp-plugin/src/config.js").crop;

const uhd = { w: 3840, h: 2160 };

test("centered selection gets padding on every side", () => {
  // pad = 8 + round(1000 * 0.35) = 358
  assert.deepEqual(computeCrop({ left: 1400, top: 700, w: 1000, h: 600 }, uhd, params), {
    left: 1042, top: 342, w: 1716, h: 1316,
  });
});

test("corner selection shifts the box inwards without shrinking it", () => {
  const sel = { w: 1000, h: 600 };
  const centered = computeCrop({ ...sel, left: 1400, top: 700 }, uhd, params);
  const corner = computeCrop({ ...sel, left: 2840, top: 1560 }, uhd, params);
  assert.deepEqual([corner.w, corner.h], [centered.w, centered.h]);
  assert.deepEqual([corner.left + corner.w, corner.top + corner.h], [3840, 2160]);
});

test("document smaller than minCrop gives the whole canvas", () => {
  assert.deepEqual(computeCrop({ left: 0, top: 0, w: 400, h: 300 }, { w: 400, h: 300 }, params), {
    left: 0, top: 0, w: 400, h: 300,
  });
});

test("tiny selection uses minCrop, thin strip respects maxAspect", () => {
  const tiny = computeCrop({ left: 1000, top: 1000, w: 32, h: 32 }, uhd, params);
  assert.deepEqual([tiny.w, tiny.h], [512, 512]);
  const strip = computeCrop({ left: 400, top: 1000, w: 3000, h: 40 }, uhd, params);
  assert.ok(strip.w / strip.h <= params.maxAspect);
});

test("box is whole pixels, inside the canvas and contains the selection", () => {
  let seed = 1;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 5000; i++) {
    const doc = { w: 1 + random(8000), h: 1 + random(8000) };
    const left = random(doc.w), top = random(doc.h);
    const sel = { left, top, w: 1 + random(doc.w - left), h: 1 + random(doc.h - top) };
    const c = computeCrop(sel, doc, params);
    const info = JSON.stringify({ doc, sel, c });
    assert.ok(Object.values(c).every(Number.isInteger), info);
    assert.ok(c.left >= 0 && c.top >= 0 && c.left + c.w <= doc.w && c.top + c.h <= doc.h, info);
    assert.ok(c.left <= sel.left && c.top <= sel.top, info);
    assert.ok(c.left + c.w >= sel.left + sel.w && c.top + c.h >= sel.top + sel.h, info);
  }
});

test("clipToCanvas cuts overhang and drops outside selections", () => {
  const doc = { w: 100, h: 50 };
  assert.deepEqual(clipToCanvas({ left: -10, top: 5, right: 30, bottom: 90 }, doc), { left: 0, top: 5, w: 30, h: 45 });
  assert.equal(clipToCanvas({ left: 100, top: 0, right: 130, bottom: 20 }, doc), null);
  assert.equal(clipToCanvas({ left: -30, top: 0, right: 0, bottom: 20 }, doc), null);
});

test("placeInCrop restores trimmed buffers and cuts overhang", () => {
  const crop = { left: 10, top: 20, w: 4, h: 3 };
  const inside = placeInCrop(Uint8Array.of(1, 2, 3, 4), { left: 11, top: 21, right: 13, bottom: 23 }, 1, crop);
  assert.deepEqual([...inside], [0, 0, 0, 0, 0, 1, 2, 0, 0, 3, 4, 0]);
  const over = placeInCrop(Uint8Array.of(1, 2, 3, 4), { left: 9, top: 19, right: 11, bottom: 21 }, 1, crop);
  assert.deepEqual([...over], [4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const outside = placeInCrop(Uint8Array.of(9), { left: 0, top: 21, right: 1, bottom: 22 }, 1, crop);
  assert.ok(outside.every((v) => v === 0));
  const rgb = placeInCrop(Uint8Array.of(1, 2, 3), { left: 13, top: 22, right: 14, bottom: 23 }, 3, crop);
  assert.deepEqual([...rgb.subarray(33)], [1, 2, 3]);
  assert.throws(() => placeInCrop(new Uint8Array(5), { left: 0, top: 0, right: 2, bottom: 2 }, 1, crop));
});

test("work size: whole cells near the target, enlargement per axis", () => {
  const size = { target_mp: 1, multiple: 16 };
  const work = workSize({ w: 3840, h: 2160 }, size);
  assert.deepEqual([work.w, work.h], [1328, 752]); // same as sizing.work_size
  assert.ok(Math.abs(work.scale - 2.89) < 0.01);
  assert.ok(workSize({ w: 512, h: 512 }, size).scale < 1);
});

test("outpaint covers exactly the new area", () => {
  const canvas = { w: 400, h: 300 };
  const none = { left: 0, top: 0, right: 0, bottom: 0 };
  assert.deepEqual(newArea(canvas, { ...none, left: 50 }), { left: 0, top: 0, w: 50, h: 300 });
  assert.deepEqual(newArea(canvas, { ...none, right: 50 }), { left: 400, top: 0, w: 50, h: 300 });
  assert.deepEqual(newArea(canvas, { ...none, top: 40 }), { left: 0, top: 0, w: 400, h: 40 });
  assert.deepEqual(newArea(canvas, { ...none, bottom: 40 }), { left: 0, top: 300, w: 400, h: 40 });
  assert.deepEqual(newArea(canvas, { ...none, left: 10, right: 20 }), { left: 0, top: 0, w: 430, h: 300 });
  assert.deepEqual(newArea(canvas, { ...none, right: 20, bottom: 5 }), { left: 0, top: 0, w: 420, h: 305 });

  const { canvas: all, old } = growCanvas(canvas, { left: 10, top: 5, right: 20, bottom: 0 });
  const crop = { left: 0, top: 0, ...all };
  const mask = maskOutside(old, crop);
  assert.equal(mask.filter(Boolean).length, all.w * all.h - canvas.w * canvas.h);
  assert.deepEqual([mask[5 * all.w + 9], mask[5 * all.w + 10], mask[4 * all.w + 10]], [255, 0, 255]);
  assert.ok(maskOutside(old, { left: 410, top: 0, w: 20, h: 9 }).every(Boolean));
});
