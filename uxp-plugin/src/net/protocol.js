// Binary message format shared with comfy-package/protocol.py:
// [uint32 LE: header length][UTF-8 JSON header][image bytes][mask bytes][reference bytes]

const PROTOCOL_VERSION = 2;

function planeSize(plane) {
  return plane ? plane.w * plane.h * plane.components : 0;
}

function pack(header, image, mask, reference) {
  const planes = [[header.image, image], [header.mask, mask], [header.reference, reference]];
  if (planes.some(([plane, data]) => planeSize(plane) !== (data ? data.length : 0))) {
    throw new Error("Protocol: buffer size does not match the header");
  }
  // Escaped to ASCII, so no TextEncoder is needed.
  const json = JSON.stringify({ protocol: PROTOCOL_VERSION, ...header }).replace(
    /[\u0080-\uffff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
  );
  const bytes = new Uint8Array(4 + json.length + planes.reduce((sum, [plane]) => sum + planeSize(plane), 0));
  new DataView(bytes.buffer).setUint32(0, json.length, true);
  for (let i = 0; i < json.length; i++) bytes[4 + i] = json.charCodeAt(i);
  let at = 4 + json.length;
  for (const [, data] of planes) {
    if (!data) continue;
    bytes.set(data, at);
    at += data.length;
  }
  return bytes.buffer;
}

function unpack(buffer) {
  if (buffer.byteLength < 4) throw new Error("Protocol: message is too short");
  const headerLength = new DataView(buffer).getUint32(0, true);
  if (4 + headerLength > buffer.byteLength) throw new Error("Protocol: header is truncated");
  let encoded = "";
  for (const byte of new Uint8Array(buffer, 4, headerLength)) {
    encoded += "%" + byte.toString(16).padStart(2, "0");
  }
  const header = JSON.parse(decodeURIComponent(encoded));
  if (header.protocol !== PROTOCOL_VERSION) {
    throw new Error(`Protocol: version ${header.protocol} is not supported, expected ${PROTOCOL_VERSION}`);
  }
  const imageStart = 4 + headerLength;
  const imageSize = planeSize(header.image);
  const maskSize = planeSize(header.mask);
  if (imageStart + imageSize + maskSize !== buffer.byteLength) {
    throw new Error("Protocol: message size does not match the header");
  }
  return {
    header,
    image: new Uint8Array(buffer, imageStart, imageSize),
    mask: header.mask ? new Uint8Array(buffer, imageStart + imageSize, maskSize) : null,
  };
}

// ComfyUI's binary /ws message: [uint32 BE event = 1][uint32 BE format: 1 JPEG, 2 PNG][image file].
// Returns { type, data } or null for other messages.
function unpackPreview(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength <= 8 || view.getUint32(0) !== 1) return null;
  return { type: view.getUint32(4) === 2 ? "image/png" : "image/jpeg", data: new Uint8Array(buffer, 8) };
}

module.exports = { PROTOCOL_VERSION, pack, unpack, unpackPreview };
