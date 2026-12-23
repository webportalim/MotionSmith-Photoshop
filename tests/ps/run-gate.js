// Gate tests in a real Photoshop: node tests/ps/run-gate.js [--server URL] [T1 T2 ...]
// T1-T7 check pixels only. The others generate images and take longer.
// Needs ComfyUI with the MotionSmith package running. Test documents are closed without saving.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");

const args = process.argv.slice(2);
const serverAt = args.indexOf("--server");
const server = serverAt < 0 ? "http://127.0.0.1:8188" : args.splice(serverAt, 2)[1];
const ALL = ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11", "T12", "IMG2IMG", "TXT2IMG", "DETAIL", "PENDING", "CANCEL", "VARIANTS", "SOURCE", "SDXL", "OUTPAINT", "REFERENCE", "CONTROL", "ENHANCE", "ENLARGE"];
const cases = args.length ? args : ALL;
const photoshop = process.env.PHOTOSHOP || "C:/Program Files/Adobe/Adobe Photoshop 2025/Photoshop.exe";
const root = path.join(__dirname, ".run");
const dir = path.join(root, randomUUID()); // a script left from a stopped run finds its folder gone and ends
const TIMEOUT_MS = 300000;
const clientId = randomUUID();

const exists = (name) => fs.existsSync(path.join(dir, name));
const read = (name) => fs.readFileSync(path.join(dir, name));

function write(name, data) {
  fs.writeFileSync(path.join(dir, name), data);
  fs.writeFileSync(path.join(dir, name + ".ready"), "1");
}

// Scripts in Photoshop have no network permission, so their requests go through files.
async function forward(id) {
  const { url, method, headers, body } = JSON.parse(read(`${id}.request`).toString());
  if (!url.startsWith(server + "/")) throw new Error(`Request to another server than ${server}: ${url}`);
  const response = await fetch(url, { method, headers, body: body ? read(`${id}.body`) : undefined });
  fs.writeFileSync(path.join(dir, `${id}.status`), JSON.stringify({ status: response.status }));
  write(`${id}.response`, Buffer.from(await response.arrayBuffer()));
}

function forwardSocket() {
  let count = 0;
  const socket = new WebSocket(server.replace("http", "ws") + "/ws?clientId=" + clientId);
  socket.onmessage = ({ data }) => {
    if (typeof data === "string") write(`${++count}.message`, data);
  };
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve(socket);
    socket.onerror = () => reject(new Error(`No WebSocket connection to ${server}`));
  });
}

async function main() {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const config = { dir: dir.replaceAll("\\", "/"), cases, server, clientId };
  fs.writeFileSync(path.join(root, "config.js"), `module.exports = ${JSON.stringify(config)};\n`);
  const socket = await forwardSocket();
  spawn(photoshop, [path.join(__dirname, "gate.psjs")], { detached: true, stdio: "ignore" }).unref();

  const deadline = Date.now() + TIMEOUT_MS;
  const pending = new Set(cases);
  let request = 1;
  let failed = false;
  while (pending.size || !exists("done")) {
    if (Date.now() > deadline) throw new Error(`Timed out, no result for ${[...pending].join(", ") || "script end"}`);
    while (exists(`${request}.request.ready`)) await forward(request++);
    for (const name of pending) {
      if (!exists(`${name}.result`)) continue;
      const text = fs.readFileSync(path.join(dir, `${name}.result`), "utf8");
      if (!text) continue;
      console.log(name, text);
      if (JSON.parse(text).error) failed = true;
      pending.delete(name);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  socket.close();
  if (failed) process.exitCode = 1;
  else fs.rmSync(root, { recursive: true, force: true }); // hundreds of MB
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
