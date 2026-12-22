const test = require("node:test");
const assert = require("node:assert/strict");
const { pack, unpack, unpackPreview } = require("../../uxp-plugin/src/net/protocol.js");
const fixture = require("../protocol_fixture.json");

const header = (components, mask) => ({
  image: { w: 3, h: 2, components },
  mask: mask ? { w: 3, h: 2, components: 1 } : null,
  params: { prompt: "ığüşöç 🎨 \"x\"\n" },
});
const ramp = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 37) % 256);

test("round trip with and without mask", () => {
  for (const components of [3, 4]) {
    for (const mask of [ramp(6), null]) {
      const image = ramp(6 * components);
      const out = unpack(pack(header(components, mask), image, mask));
      assert.deepEqual(out.header, { protocol: 2, ...header(components, mask) });
      assert.deepEqual(out.image, image);
      assert.deepEqual(out.mask, mask);
    }
  }
});

test("a reference picture follows the mask", () => {
  const reference = { w: 2, h: 1, components: 3 };
  for (const mask of [ramp(6), null]) {
    const plain = new Uint8Array(pack({ ...header(3, mask), reference: null }, ramp(18), mask));
    const bytes = new Uint8Array(pack({ ...header(3, mask), reference }, ramp(18), mask, ramp(6)));
    assert.deepEqual(bytes.slice(-6), ramp(6));
    assert.deepEqual(bytes.slice(-6 - 18 - (mask ? 6 : 0), -6), plain.slice(-18 - (mask ? 6 : 0)));
    assert.throws(() => pack({ ...header(3, mask), reference }, ramp(18), mask, null));
  }
});

test("shared fixture: raw UTF-8 header is decoded", () => {
  const raw = Uint8Array.from(Buffer.from(fixture.hex, "hex"));
  assert.deepEqual(unpack(raw.buffer).header, fixture.header);
});

test("rejects size mismatches", () => {
  assert.throws(() => pack(header(4, false), ramp(23), null));
  assert.throws(() => pack(header(4, true), ramp(24), null));
  const good = pack(header(4, false), ramp(24), null);
  assert.throws(() => unpack(good.slice(0, -1)));
  assert.throws(() => unpack(good.slice(0, 3)));
  assert.throws(() => unpack(good.slice(0, 20)));
});

test("preview message", () => {
  const message = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 255, 216]).buffer;
  assert.deepEqual(unpackPreview(message), { type: "image/jpeg", data: Uint8Array.from([255, 216]) });
  assert.equal(unpackPreview(Uint8Array.from([0, 0, 0, 3, 0, 0, 0, 1, 65]).buffer), null);
});
