const test = require("node:test");
const assert = require("node:assert/strict");
const { detectMode, isBlank } = require("../../uxp-plugin/src/ps/mode.js");

const pixels = (...list) => Uint8Array.from(list.flat());

test("flat or fully transparent canvas is blank", () => {
  for (const v of [0, 128, 255]) assert.ok(isBlank(new Uint8Array(300).fill(v), 3));
  assert.ok(isBlank(pixels([10, 20, 30], [12, 18, 31]), 3)); // within the tolerance
  assert.ok(isBlank(pixels([255, 0, 9, 0], [0, 255, 7, 0]), 4)); // color under zero alpha is ignored
  assert.ok(isBlank(pixels([5, 5, 5, 255], [5, 5, 5, 255]), 4));
});

test("any picture is content", () => {
  assert.ok(!isBlank(pixels([10, 20, 30], [13, 20, 30]), 3));
  // One flat color on a transparent canvas, in either order, and a soft alpha edge.
  assert.ok(!isBlank(pixels([5, 5, 5, 255], [5, 5, 5, 0]), 4));
  assert.ok(!isBlank(pixels([5, 5, 5, 0], [5, 5, 5, 255]), 4));
  assert.ok(!isBlank(pixels([5, 5, 5, 255], [5, 5, 5, 100]), 4));
});

test("mode table", () => {
  assert.deepEqual(
    [[false, false], [false, true], [true, false], [true, true]].map((v) => detectMode(...v)),
    ["txt2img", "txt2img", "img2img", "inpaint_fill"]
  );
});
