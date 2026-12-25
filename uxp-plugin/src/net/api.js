const config = require("../config.js");
const { pack, unpack, PROTOCOL_VERSION } = require("./protocol.js");

const PACKAGE = "/motionsmith/ps";

async function request(path, options) {
  const response = await fetch(config.serverUrl + path, options);
  if (response.ok) return response;
  let detail = await response.text();
  try {
    const { error } = JSON.parse(detail);
    detail = (error && error.message) || error || detail;
  } catch (_) {
    // Not JSON: show the text as it is.
  }
  if (response.status === 404 && path === PACKAGE + "/health") {
    detail = "This ComfyUI runs without the MotionSmith package. Close it and start run_comfyui_lensart.bat";
  }
  throw new Error(`${detail} (${response.status})`);
}

const post = (path, body) =>
  request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function health() {
  const value = await (await request(PACKAGE + "/health")).json();
  if (value.protocol !== PROTOCOL_VERSION) {
    const old = value.protocol < PROTOCOL_VERSION ? "the ComfyUI package" : "the Photoshop plugin";
    throw new Error(`Protocol versions differ. Update ${old}.`);
  }
  return value;
}

const workflows = async () => (await request(PACKAGE + "/workflows")).json();

// Returns { prompt, work: { w, h } }.
async function createJob(header, image, mask, reference) {
  const response = await request(PACKAGE + "/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: pack(header, image, mask, reference),
  });
  return response.json();
}

// ComfyUI sends no previews unless they are asked for.
const queue = (jobId, prompt, clientId) =>
  post("/prompt", { prompt, prompt_id: jobId, client_id: clientId, extra_data: { preview_method: "auto" } });

// Removes the job if it waits, stops it if it runs. Never touches another ComfyUI job.
async function cancel(jobId) {
  await post("/queue", { delete: [jobId] });
  await post("/interrupt", { prompt_id: jobId });
}

// "success", "error" (also after an interrupt), "waiting" or, after a ComfyUI restart, "lost".
async function jobState(jobId) {
  const queue = await (await request("/queue")).json();
  if ([...queue.queue_running, ...queue.queue_pending].some((item) => item[1] === jobId)) return "waiting";
  const history = await (await request("/history/" + jobId)).json();
  return history[jobId] ? history[jobId].status.status_str : "lost";
}

const loras = async () => (await request("/models/loras")).json();

// Unloads the models once the running job is finished.
const freeMemory = () => post("/free", { unload_models: true, free_memory: true });

// Headers of the jobs whose result is waiting in the package.
const finishedJobs = async () => (await request(PACKAGE + "/jobs")).json();

const result = async (jobId) => unpack(await (await request(`${PACKAGE}/jobs/${jobId}/result`)).arrayBuffer());

const deleteJob = (jobId) => request(`${PACKAGE}/jobs/${jobId}`, { method: "DELETE" });

module.exports = { health, loras, freeMemory, workflows, createJob, queue, cancel, jobState, finishedJobs, result, deleteJob };
