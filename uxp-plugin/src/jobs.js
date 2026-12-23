// One generation from the click to the new layer.
const { app, constants } = require("photoshop");
const config = require("./config.js");
const api = require("./net/api.js");
const { computeCrop, growCanvas, maskOutside, newArea, placeInCrop } = require("./ps/crop.js");
const { runModal } = require("./ps/modal.js");
const { MODE_LABELS, usesSelection } = require("./ps/mode.js");
const { SRGB, readLayer, readPixels, readSelection } = require("./ps/read.js");
const { readScene } = require("./ps/scene.js");
const { findGroup, writeLayer } = require("./ps/write.js");

class Cancelled extends Error {}

// The generation that runs now: { cancelled, label, onProgress, onPreview } and, while ComfyUI works on one
// of its variants, { id, resolve, reject, queued, detailNode }.
let active = null;

function uuid() {
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16));
  hex[12] = 4;
  hex[16] = 8 + (hex[16] % 4);
  return hex
    .map((v) => v.toString(16))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

// ComfyUI messages; those of other jobs are ignored.
function handleMessage({ type, data }) {
  if (!active || !data || data.prompt_id !== active.id) return;
  if (type === "progress") active.onProgress(data.value / data.max, data.node === active.detailNode, active.label);
  else if (type === "execution_success") active.resolve();
  else if (type === "execution_error") active.reject(new Error(data.exception_message.trim()));
  else if (type === "execution_interrupted") active.reject(new Cancelled());
}

// ComfyUI sends previews only to the client whose job runs.
function handlePreview(preview) {
  if (active && active.queued) active.onPreview(preview);
}

// Messages sent while the socket was down are lost, so ask for the outcome.
async function handleReconnect() {
  const job = active;
  if (!job || !job.queued) return;
  const state = await api.jobState(job.id);
  if (state === "success") job.resolve();
  else if (state === "error") job.reject(new Error("The job failed or was stopped in ComfyUI."));
  else if (state === "lost") job.reject(new Error("ComfyUI was restarted and the job was lost."));
}

// generate() stops at its next step and takes the job out of ComfyUI.
function cancel() {
  if (!active) return;
  active.cancelled = true;
  if (active.reject) active.reject(new Cancelled());
}

// The part of the canvas that is sent. `scene` comes from readScene. For outpaint it is a part of the
// canvas enlarged by `grow`.
function cropFor(mode, { canvas, selection }, grow) {
  if (mode === "outpaint") return computeCrop(newArea(canvas, grow), growCanvas(canvas, grow).canvas, config.crop);
  if (usesSelection(mode) || (mode === "enhance" && selection)) return computeCrop(selection, canvas, config.crop);
  if (mode !== "txt2img" || !selection) return { left: 0, top: 0, ...canvas };
  return computeCrop(selection, canvas, { ...config.crop, expand: 0, padMin: 0, padMax: 0, minCrop: 1 });
}

const hasSize = (doc, { w, h }) => doc.width === w && doc.height === h;

const scaled = ({ w, h }, scale = 1) => ({ w: w * scale, h: h * scale });

// The canvas after the result is placed: outpaint adds a border, enhance can enlarge the picture.
const finalCanvas = ({ doc, grow, params }) => (grow ? growCanvas(doc, grow).canvas : scaled(doc, params.scale));

// A job fits the canvas it was made from and, for later variants, the one that its result leaves.
const fits = (doc, header) => hasSize(doc, header.doc) || hasSize(doc, finalCanvas(header));

// Writes a finished job into the document and frees it in the package.
async function place(header, documentID) {
  const { job_id: id, mode, workflow, crop, params, grow } = header;
  const target = app.documents.find((d) => d.id === documentID);
  const first = target && hasSize(target, header.doc); // not enlarged by an earlier variant
  const result = await api.result(id);
  const layerID = await runModal("MotionSmith: write", (context) =>
    writeLayer(context, {
      documentID,
      crop: { ...crop, ...scaled(crop, params.scale) }, // only the whole canvas is enlarged, so left and top stay
      image: result.image,
      components: result.header.image.components,
      mask: result.mask,
      layerName: `MS ${mode.replace("inpaint_", "")} · ${params.seed} · ${workflow}`,
      historyName: `MotionSmith: ${MODE_LABELS[mode]}`,
      grow: first ? grow : null,
      scale: first && params.scale > 1 ? params.scale : null,
    })
  );
  await api.deleteJob(id);
  return layerID;
}

// Finished jobs without a layer: Photoshop was busy, the document was closed or changed its size,
// or the connection or Photoshop itself went away.
async function pendingJobs() {
  return (await api.finishedJobs()).filter((header) => !active || header.job_id !== active.id);
}

// Document ids start again with Photoshop, so they only count for jobs of this panel session.
function documentOf(header, clientId) {
  const { client, document } = header;
  const same = client === clientId
    ? (d) => d.id === document.id
    : (d) => d.name === document.name && fits(d, header);
  return app.documents.find(same) || null;
}

// At its old position, or in a new document when its own is not open.
async function placePending(header, clientId) {
  const target = documentOf(header, clientId);
  if (target) return place(header, target.id);
  const { w, h } = finalCanvas(header);
  const doc = await runModal("MotionSmith: new document", () =>
    app.createDocument({ width: w, height: h, resolution: 72, mode: constants.NewDocumentMode.RGB, depth: 8, profile: SRGB, fill: "white" })
  );
  return place(header, doc.id);
}

// source: "composite", "clean" (without the MotionSmith group) or "layer" (the active layer).
async function readSource(context, doc, crop, source) {
  if (source === "layer") {
    const [layer, ...others] = doc.activeLayers;
    if (!layer || others.length || layer.kind === constants.LayerKind.GROUP) throw new Error("Select a single layer as the source.");
    return readPixels(doc.id, crop, layer.id);
  }
  const group = source === "clean" ? findGroup(doc) : null;
  if (!group || !group.visible) return readPixels(doc.id, crop);
  const suspension = await context.hostControl.suspendHistory({ documentID: doc.id, name: "MotionSmith: read" });
  try {
    group.visible = false;
    return await readPixels(doc.id, crop);
  } finally {
    group.visible = true; // visibility is not part of the history
    await context.hostControl.resumeHistory(suspension, false);
  }
}

// Pixels and mask for outpaint. What the crop has outside the old canvas is empty; the package fills it.
async function readForOutpaint(context, doc, canvas, crop, grow, source) {
  const { old } = growCanvas(canvas, grow);
  const left = Math.max(old.left, crop.left);
  const top = Math.max(old.top, crop.top);
  const right = Math.min(old.left + old.w, crop.left + crop.w);
  const bottom = Math.min(old.top + old.h, crop.top + crop.h);
  const part = { left: left - old.left, top: top - old.top, w: right - left, h: bottom - top };
  const { data, components } = await readSource(context, doc, part, source);
  return {
    pixels: { data: placeInCrop(data, { left, top, right, bottom }, components, crop), components },
    mask: maskOutside(old, crop),
  };
}

// The active layer as the reference picture for generate().
async function readReference() {
  const doc = app.activeDocument;
  if (!doc) throw new Error("No document is open.");
  const { canvas } = readScene(doc);
  const [layer, ...others] = doc.activeLayers;
  if (!layer || others.length || layer.kind === constants.LayerKind.GROUP) throw new Error("Select a single layer as the reference.");
  const picture = await runModal("MotionSmith: reference", () => readLayer(doc.id, layer, canvas, config.referenceSize));
  return { ...picture, name: layer.name };
}

// Sends one job and waits until ComfyUI has finished it. Resolves to the size it worked in.
async function runJob(run, header, source, clientId, onState) {
  const id = header.job_id;
  const done = new Promise((resolve, reject) => Object.assign(run, { id, resolve, reject, queued: false }));
  done.catch(() => {}); // a cancel before `await done` is no unhandled rejection
  const step = async (promise) => {
    const value = await promise;
    if (run.cancelled) throw new Cancelled();
    return value;
  };
  try {
    onState("Preparing");
    const { prompt, work } = await step(api.createJob(header, source.pixels.data, source.mask, source.reference));
    onState("Queued");
    run.detailNode = Object.keys(prompt).find((key) => prompt[key].class_type === "MSPSDetail");
    run.queued = true;
    await step(api.queue(id, prompt, clientId));
    await done;
    return work;
  } catch (error) {
    if (error instanceof Cancelled) {
      if (run.queued) await api.cancel(id);
      await api.deleteJob(id);
    }
    throw error;
  }
}

// settings: { mode, workflow, params, source, variants, grow, reference }; grow: px per side for
// outpaint, reference: from readReference. Every variant uses the next seed and
// becomes its own layer on top of the earlier ones. Resolves to { layerID, crop, work }.
async function generate(settings, clientId, { onState, onProgress, onPreview }) {
  if (active) throw new Error("A job is already running.");
  const run = { cancelled: false, onProgress, onPreview };
  active = run;
  try {
    const doc = app.activeDocument;
    if (!doc) throw new Error("No document is open.");
    const { documentID, canvas, selection } = readScene(doc);
    if (usesSelection(settings.mode) && !selection) throw new Error("This mode needs a selection.");
    const { grow = null, reference = null } = settings;
    if (settings.mode === "outpaint" && !(grow.left || grow.top || grow.right || grow.bottom)) {
      throw new Error("For outpaint, enter the pixels for at least one side.");
    }
    const masked = settings.mode === "outpaint" || (Boolean(selection) && settings.mode !== "img2img");
    const crop = cropFor(settings.mode, { canvas, selection }, grow);
    const { scale = 1 } = settings.params;
    if (scale > 1 && selection) throw new Error("Only the whole image can be enlarged. Remove the selection.");
    if (settings.mode === "enhance" && crop.w * crop.h * scale * scale > config.maxResult) {
      throw new Error(`The result would exceed ${config.maxResult / 1e6} megapixels. Choose a smaller size.`);
    }

    // Read once: a later variant must not see the earlier ones.
    onState("Reading");
    const source = await runModal("MotionSmith: read", async (context) => {
      if (settings.mode === "outpaint") return readForOutpaint(context, doc, canvas, crop, grow, settings.source);
      return {
        pixels: await readSource(context, doc, crop, settings.source),
        mask: masked ? await readSelection(documentID, crop) : null,
      };
    });
    source.reference = reference && reference.data;

    const size = { w: crop.w, h: crop.h };
    const { variants = 1 } = settings;
    let result = null;
    for (let i = 0; i < variants; i++) {
      if (run.cancelled) throw new Cancelled();
      const header = {
        job_id: uuid(),
        client: clientId,
        document: { id: documentID, name: doc.name },
        mode: settings.mode,
        workflow: settings.workflow,
        crop,
        doc: canvas,
        image: { ...size, components: source.pixels.components },
        mask: masked ? { ...size, components: 1 } : null,
        reference: reference && { w: reference.w, h: reference.h, components: reference.components },
        grow: settings.mode === "outpaint" ? grow : null,
        params: { feather: config.feather, expand: config.crop.expand, ...settings.params, seed: settings.params.seed + i },
      };
      run.label = variants > 1 ? `${i + 1}/${variants} ` : "";
      const state = (text) => onState(run.label + text);
      const work = await runJob(run, header, source, clientId, state);

      state("Placing");
      const target = app.documents.find((d) => d.id === documentID);
      if (!target) throw new Error("The document was closed. The result is under Waiting results.");
      if (!fits(target, header)) {
        throw new Error("The canvas size changed. The result is under Waiting results.");
      }
      const layerID = await place(header, documentID);
      result = { layerID, crop, work };
    }
    return result;
  } finally {
    active = null;
  }
}

module.exports = {
  Cancelled, cancel, cropFor, documentOf, generate, handleMessage, handlePreview, handleReconnect, pendingJobs, placePending, readReference, uuid,
};
