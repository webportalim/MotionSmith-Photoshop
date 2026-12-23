// Cuts the connection to ComfyUI in the middle of a generation: node tests/ps/reconnect-check.js [URL]
// Uses the panel's own network code through a proxy that can be switched off. Photoshop is replaced
// by stand-ins, so this runs without it. Generates two images.
const net = require("node:net");
const Module = require("node:module");
const assert = require("node:assert/strict");

const target = new URL(process.argv[2] || "http://127.0.0.1:8188");
const PORT = 8197;
const crop = { w: 1024, h: 1024 };
const document = { id: 1, name: "a.psd", width: crop.w, height: crop.h };
const written = [];

const standIns = {
  photoshop: { app: { activeDocument: document, documents: [document] }, constants: {}, core: {}, imaging: {} },
  "./ps/modal.js": { runModal: (_, task) => task() },
  "./ps/scene.js": { readScene: () => ({ documentID: 1, canvas: crop, selection: null }) },
  "./ps/read.js": { readPixels: async () => ({ data: new Uint8Array(crop.w * crop.h * 3).fill(255), components: 3 }) },
  "./ps/write.js": { findGroup: () => null, writeLayer: (_, job) => written.push(job.image.length) },
};
const load = Module._load;
Module._load = (name, ...rest) => standIns[name] || load(name, ...rest);
require("../../uxp-plugin/src/config.js").serverUrl = `http://127.0.0.1:${PORT}`;
const api = require("../../uxp-plugin/src/net/api.js");
const { connect } = require("../../uxp-plugin/src/net/socket.js");
const jobs = require("../../uxp-plugin/src/jobs.js");

const sockets = new Set();
let online = true;
const proxy = net.createServer((client) => {
  if (!online) return client.destroy();
  const server = net.connect(target.port, target.hostname);
  for (const socket of [client, server]) {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => (sockets.delete(socket), client.destroy(), server.destroy()));
  }
  client.pipe(server).pipe(client);
});

function cut(ms) {
  online = false;
  for (const socket of sockets) socket.destroy();
  setTimeout(() => (online = true), ms);
}

async function main() {
  await new Promise((resolve) => proxy.listen(PORT, "127.0.0.1", resolve));
  const clientId = jobs.uuid();
  let previews = 0;
  let closed = 0;
  let opened;
  const ready = new Promise((resolve) => (opened = resolve));
  connect(clientId, {
    onOpen: async () => (opened(), await jobs.handleReconnect()),
    onClose: () => closed++,
    onMessage: jobs.handleMessage,
    onPreview: jobs.handlePreview,
  });
  await ready;

  // Short cut: the job still runs afterwards. Long cut: it finishes while there is no connection.
  for (const [steps, offline] of [[12, 1000], [4, 20000]]) {
    let done = false;
    const params = { prompt: "a red ball", seed: Math.floor(Math.random() * 1e9), steps, cfg: 1 };
    const { work } = await jobs.generate({ mode: "txt2img", workflow: "flux2_klein_4b_txt2img", params }, clientId, {
      onState() {},
      onProgress() {
        if (!done) cut(offline);
        done = true;
      },
      onPreview: () => previews++,
    });
    assert.ok(done, "the connection was never cut");
    console.log(`${offline} ms offline: placed, generated at ${work.w}x${work.h}`);
  }
  assert.deepEqual(written, [crop.w * crop.h * 3, crop.w * crop.h * 3]);
  assert.ok(closed >= 2);
  assert.ok(previews > 0, "no previews");
  assert.deepEqual(await api.finishedJobs(), []);
  console.log(`connection lost ${closed} times, ${previews} previews`);
}

const timeout = setTimeout(() => (console.error("Timed out"), process.exit(1)), 110000);
main().then(
  () => (clearTimeout(timeout), process.exit(0)),
  (error) => (console.error(error), process.exit(1))
);
