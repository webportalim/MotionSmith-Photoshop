const { shell, versions } = require("uxp");
const { action, app } = require("photoshop");
const config = require("../config.js");
const api = require("../net/api.js");
const { connect } = require("../net/socket.js");
const jobs = require("../jobs.js");
const { Busy } = require("../ps/modal.js");
const { workSize } = require("../ps/crop.js");
const { MODE_LABELS, startsFromNoise, usesSelection } = require("../ps/mode.js");
const { readMode, readScene } = require("../ps/scene.js");
const settings = require("../settings.js");
const { createChoices } = require("./choices.js");

const HOME_URL = "https://www.motionsmithai.com/p/motionsmith-lensart-photoshop.html";
const DOCS_URL = "https://www.motionsmithai.com/p/motionsmith-lensart-photoshop-docs.html";

// The setup file registers this address for the current user. It opens run_comfyui_lensart.bat.
const START_URL = "motionsmithcomfyui://start";
// That file always starts ComfyUI here, so the button is of no use with another address.
const START_ADDRESS = /^http:\/\/(127\.0\.0\.1|localhost):8188$/;
const START_MS = 90000; // no second start while the first one loads

const $ = (id) => document.getElementById(id);
const clientId = jobs.uuid();
const SCENE_EVENTS = ["set", "select", "make", "open", "close", "delete", "inverse", "historyStateChanged"];
const NUMBERS = ["denoise", "steps", "cfg", "lora_strength", "control_strength"];
const GROW = { left: "growLeft", top: "growTop", right: "growRight", bottom: "growBottom" };
const MAX_GROW = 8192;
const AUTO = "auto";
const MAX_VARIANTS = 8;
const LORAS_SHOWN = 8;
// Without a prompt Klein 4B can leave the new area black next to dark edges.
const OUTPAINT_HINT = "Describe the scene briefly. If left empty, dark edges may stay black.";
const REMEMBERED = ["prompt", "negative", "variants", "lora_strength", ...Object.values(GROW)]; // text fields

const saved = settings.load();

const modeChoice = createChoices($("mode"), () => (refresh(), remember()));
modeChoice.setOptions([
  { value: AUTO, label: "Auto" },
  { value: "inpaint_fill", label: "Fill" },
  { value: "inpaint_refine", label: "Replace" },
  { value: "img2img", label: "img2img" },
  { value: "txt2img", label: "txt2img" },
  { value: "outpaint", label: "Outpaint" },
  { value: "enhance", label: "Enhance" },
]);
modeChoice.value = saved.mode || AUTO;
const scaleChoice = createChoices($("scale"), () => (refresh(), remember()));
scaleChoice.setOptions([
  { value: 1, label: "Same size" },
  { value: 2, label: "Enlarge 2x" },
  { value: 4, label: "Enlarge 4x" },
]);
scaleChoice.value = saved.scale || 1;
const workflowChoice = createChoices($("workflow"), () => {
  applyDefaults(chosenWorkflow());
  refresh();
  remember();
});
workflowChoice.value = saved.workflow || null;
const detailChoice = createChoices($("detail"), () => remember());
detailChoice.setOptions([
  { value: "fast", label: "Fast" },
  { value: "detail", label: "Detailed" },
]);
detailChoice.value = saved.detail || "fast";
const sourceChoice = createChoices($("source"), () => remember());
sourceChoice.setOptions([
  { value: "composite", label: "Visible" },
  { value: "clean", label: "Without earlier results" },
  { value: "layer", label: "Active layer" },
]);
sourceChoice.value = saved.source || "composite";
const loraChoice = createChoices($("lora"), () => {
  $("loraFilter").value = "";
  showLoras();
  refresh();
  remember();
});
loraChoice.value = saved.lora || "";
const controlChoice = createChoices($("control"), () => remember());
controlChoice.value = saved.control || null;
const amountChoice = createChoices($("amount"), () => remember());
amountChoice.value = saved.amount || null;
const presetChoice = createChoices($("presets"), () => {
  const { name, prompt, negative } = presets.find((p) => p.name === presetChoice.value);
  $("prompt").value = prompt;
  $("negative").value = negative;
  $("presetName").value = name;
  remember();
});

let presets = saved.presets || []; // { name, prompt, negative }
let loras = [];
let reference = null; // from jobs.readReference

let connected = false;
let startedAt = 0; // when Start ComfyUI was pressed, 0 if it was not
let running = false;
let workflows = [];
let modeShown = null; // the mode the workflow and denoise fields were set for
let recentWorkflows = []; // ids that a mode change replaced, latest first
let scene = { error: "No document is open." }; // or { mode, canvas, selection }

function showMessage(text, isError) {
  $("message").textContent = text;
  $("message").className = isError ? "error" : "";
}

function remember() {
  const state = {
    mode: modeChoice.value,
    workflow: workflowChoice.value,
    detail: detailChoice.value,
    source: sourceChoice.value,
    lora: loraChoice.value,
    control: controlChoice.value,
    scale: scaleChoice.value,
    amount: amountChoice.value,
    presets,
    // From the config, not the fields: those may hold something that was never applied.
    serverUrl: config.serverUrl,
    feather: config.feather,
    context: Math.round(config.crop.padRatio * 100),
  };
  for (const name of REMEMBERED) state[name] = $(name).value;
  settings.save(state);
}

const chosenMode = () => (modeChoice.value === AUTO ? scene.mode : modeChoice.value);
const chosenWorkflow = () => workflows.find((w) => w.id === workflowChoice.value);

function refresh() {
  const mode = chosenMode();
  if (mode !== modeShown) {
    modeShown = mode;
    $("denoise").value = String(config.denoise[mode] || 1);
    selectWorkflow(mode);
  }
  const workflow = chosenWorkflow();
  const supported = Boolean(workflow) && !workflow.errors.length && workflow.modes.includes(mode);
  const growing = mode === "outpaint";
  $("growField").style.display = growing ? "" : "none";
  $("prompt").setAttribute("placeholder", growing ? OUTPAINT_HINT : "What should be generated?");
  // Enhance takes no prompt; one left from another mode would change the picture.
  const enhancing = mode === "enhance";
  $("prompt").style.display = enhancing ? "none" : "";
  $("scaleField").style.display = enhancing && !scene.selection ? "" : "none";
  $("scene").textContent = scene.error || describeScene(mode, supported);
  for (const name of NUMBERS) {
    $(name + "Field").style.display = workflow && usesNumber(name, workflow, mode) ? "" : "none";
  }
  $("negative").style.display = workflow && usesNegative(workflow) ? "" : "none";
  $("loraField").style.display = workflow && workflow.ui.lora ? "" : "none";
  $("referenceField").style.display = workflow && workflow.ui.reference ? "" : "none";
  $("referenceName").textContent = reference ? `${reference.name} · ${reference.w}x${reference.h}` : "None";
  $("controlField").style.display = workflow && workflow.ui.control ? "" : "none";
  if (workflow && workflow.ui.control) showOptions(controlChoice, workflow.ui.control);
  $("amountField").style.display = workflow && workflow.ui.amount ? "" : "none";
  if (workflow && workflow.ui.amount) showOptions(amountChoice, workflow.ui.amount);
  $("detailField").style.display = supported && offersDetail(mode, workflow) ? "" : "none";
  const ready = connected && !running && supported && hasArea(mode);
  $("generate").disabled = !ready;
  $("blocked").textContent = ready || running ? "" : whyBlocked(mode, workflow);
  $("cancel").disabled = !running;
}

function usesNumber(name, workflow, mode) {
  const ui = workflow.ui[name];
  if (!ui || ui.hidden) return false;
  if (name === "denoise") return !startsFromNoise(mode);
  return name !== "lora_strength" || Boolean(loraChoice.value);
}

const usesNegative = ({ ui }) => Boolean(ui.negative) && !ui.negative.hidden;

function showOptions(choice, { options, default: first }) {
  if (!options.some((o) => o.value === choice.value)) choice.value = first;
  choice.setOptions(options);
}

// A selection is enhanced in place, only the whole picture can be enlarged.
const chosenScale = () => (scene.selection ? 1 : scaleChoice.value);

// Pixels per side for outpaint, or null while a field is not usable.
function readGrow() {
  const grow = {};
  for (const side of Object.keys(GROW)) {
    grow[side] = $(GROW[side]).value.trim() ? readNumber(GROW[side]) : 0;
    if (!Number.isInteger(grow[side]) || grow[side] < 0 || grow[side] > MAX_GROW) return null;
  }
  return Object.values(grow).some(Boolean) ? grow : null;
}

// Whether the document has what the mode needs.
function hasArea(mode) {
  if (scene.error) return false;
  if (mode === "outpaint") return readGrow() !== null;
  return Boolean(scene.selection || !usesSelection(mode));
}

// Why Generate is off, in the order in which the user can fix it.
function whyBlocked(mode, workflow) {
  if (!connected) return "ComfyUI is not connected.";
  if (scene.error) return scene.error;
  if (!mode) return "";
  const label = MODE_LABELS[mode];
  const fitting = workflows.filter((w) => !w.errors.length && w.modes.includes(mode));
  if (!fitting.length) return `No workflow for ${label} is ready. A model or node is missing.`;
  if (!fitting.includes(workflow)) return `For ${label}, choose this workflow: ${fitting.map((w) => w.label).join(" or ")}.`;
  if (!hasArea(mode)) return mode === "outpaint" ? `Enter 1-${MAX_GROW} px for at least one side.` : "Select an area first.";
  return "";
}

const cropOf = (mode) => jobs.cropFor(mode, scene, mode === "outpaint" ? readGrow() : null);

const sizeOf = (mode, workflow) => workSize(cropOf(mode), workflow.size);

const offersDetail = (mode, workflow) =>
  hasArea(mode) &&
  Boolean(workflow.ui.detail) &&
  sizeOf(mode, workflow).scale > config.detailScale;

const enlargement = (scale) => (scale > 1 ? ` · ${scale.toFixed(1)}x upscaling` : "");

function describeScene(mode, supported) {
  const label = MODE_LABELS[mode];
  if (usesSelection(mode) && !scene.selection) return `${label} · selection needed`;
  if (mode === "outpaint" && !readGrow()) return `${label} · enter 1-${MAX_GROW} px for at least one side`;
  if (connected && !supported) return `${label} · the chosen workflow does not support this mode`;
  const { w, h } = cropOf(mode);
  if (mode === "enhance") {
    const scale = chosenScale();
    return `${label} · ${scene.selection ? "selected area" : "whole image"} · ${w}x${h}${scale > 1 ? ` → ${w * scale}x${h * scale}` : ""}`;
  }
  if (!supported) return `${label} · crop ${w}x${h}`;
  const work = sizeOf(mode, chosenWorkflow());
  return `${label} · crop ${w}x${h} · generated at ${work.w}x${work.h}${enlargement(work.scale)}`;
}

// For the label Photoshop is not waited for (timeOut 0): an old label is better than a blocked
// tool, and generate() reads the document again.
async function updateScene(timeOut) {
  const doc = app.activeDocument;
  if (!doc) {
    scene = { error: "No document is open." };
  } else {
    try {
      const value = readScene(doc);
      scene = { ...value, mode: await readMode(value, timeOut) };
    } catch (error) {
      if (error instanceof Busy && timeOut === 0) return;
      scene = { error: error.message || String(error) };
    }
  }
  refresh();
}

let sceneTimer = null;
function sceneChanged() {
  clearTimeout(sceneTimer);
  if (!running) sceneTimer = setTimeout(() => updateScene(0), 300);
}

// Keeps the chosen workflow if it can do the mode. There is no mode until a document was read.
function selectWorkflow(mode) {
  const current = chosenWorkflow();
  const usable = workflows.filter((w) => !w.errors.length);
  const fits = (w) => w && !w.errors.length && (!mode || w.modes.includes(mode));
  const recent = recentWorkflows.map((id) => workflows.find((w) => w.id === id));
  const selected = [current, ...recent, ...usable].find(fits) || usable[0];
  if (!selected) return;
  if (current && selected !== current) recentWorkflows = [current.id, ...recentWorkflows.filter((id) => id !== current.id)];
  workflowChoice.value = selected.id;
  if (selected !== current || !$("steps").value) applyDefaults(selected);
}

function applyDefaults(workflow) {
  for (const name of ["steps", "cfg", "control_strength"]) if (workflow.ui[name]) $(name).value = String(workflow.ui[name].default);
}

async function loadWorkflows() {
  workflows = await api.workflows();
  workflowChoice.setOptions(
    workflows.map(({ id, label, errors }) => ({
      value: id,
      label: errors.length ? `${label} (${errors.join(", ")})` : label,
      disabled: errors.length > 0,
    }))
  );
  selectWorkflow(chosenMode());
  if (workflows.every((w) => w.errors.length)) showMessage("No workflow can be used. The list shows what is missing.", true);
}

// The chosen LoRA and what matches the search. ComfyUI does not tell which model a file is for.
function showLoras() {
  const words = $("loraFilter").value.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = words.length ? loras.filter((name) => words.every((word) => name.toLowerCase().includes(word))) : [];
  const names = [loraChoice.value, ...matches.slice(0, LORAS_SHOWN)].filter((name, i, all) => name && all.indexOf(name) === i);
  loraChoice.setOptions([
    { value: "", label: "None" },
    ...names.map((value) => ({ value, label: value.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "") })),
  ]);
}

async function loadLoras() {
  loras = await api.loras();
  if (!loras.includes(loraChoice.value)) loraChoice.value = "";
  showLoras();
}

const showPresets = () => presetChoice.setOptions(presets.map(({ name }) => ({ value: name, label: name })));

function savePreset() {
  const name = $("presetName").value.trim();
  if (!name) return showMessage("Enter a name for the preset.", true);
  const preset = { name, prompt: $("prompt").value || "", negative: $("negative").value || "" };
  presets = [...presets.filter((p) => p.name !== name), preset];
  presetChoice.value = name;
  showPresets();
  remember();
  showMessage(`Preset saved: ${name}`);
}

function deletePreset() {
  const name = $("presetName").value.trim();
  if (!presets.some((p) => p.name === name)) return showMessage("Choose the preset to delete.", true);
  presets = presets.filter((p) => p.name !== name);
  $("presetName").value = "";
  showPresets();
  remember();
  showMessage(`Preset deleted: ${name}`);
}

const applySettings = () =>
  settings.apply({ serverUrl: $("serverUrl").value, feather: readNumber("feather"), context: readNumber("context") });

function saveSettings() {
  const { serverUrl } = config;
  try {
    applySettings();
  } catch (error) {
    return showMessage(error.message, true);
  }
  remember();
  showMessage("Settings saved.");
  refresh();
  if (config.serverUrl !== serverUrl) reconnect();
}

async function takeReference() {
  try {
    reference = await jobs.readReference();
    showMessage(`Reference set: ${reference.name}`);
  } catch (error) {
    showMessage(error.message || String(error), true);
  }
  refresh();
}

function dropReference() {
  reference = null;
  refresh();
}

// Photoshop asks the user before it opens the browser.
async function openPage(url) {
  try {
    const problem = await shell.openExternal(url, "Opens the MotionSmith website.");
    if (problem) showMessage(problem, true);
  } catch (error) {
    showMessage(error.message, true);
  }
}

// Photoshop asks the user before it opens the file.
async function startComfy() {
  startedAt = Date.now();
  showOffline();
  let problem;
  try {
    problem = await shell.openExternal(START_URL, "Starts ComfyUI on this computer.");
  } catch (error) {
    problem = error.message || String(error);
  }
  if (problem) {
    startedAt = 0;
    if (!connected) showOffline();
    showMessage(`ComfyUI was not started: ${problem}`, true);
  } else {
    showMessage("ComfyUI can take a minute to start. If no window opens, run the setup file again or start run_comfyui_lensart.bat.");
  }
}

// The socket tries again every few seconds and calls this each time, so the button comes back by itself.
function showOffline() {
  const starting = Date.now() - startedAt < START_MS;
  setConnection(false, starting ? "Starting ComfyUI…" : "Cannot connect to ComfyUI");
  if (!starting && START_ADDRESS.test(config.serverUrl)) $("startComfy").style.display = "block";
}

async function freeMemory() {
  try {
    await api.freeMemory();
    showMessage("ComfyUI is unloading its models.");
  } catch (error) {
    showMessage(error.message, true);
  }
}

function setConnection(value, text) {
  connected = value;
  $("dot").className = value ? "on" : "";
  $("connectionText").textContent = text;
  $("startComfy").style.display = "none";
  refresh();
}

// Text fields: the number type formats by locale and cannot show seeds above 2147483647.
const readNumber = (name) => {
  const text = $(name).value.trim().replace(",", ".");
  return text === "" ? NaN : Number(text);
};

function readParams(mode) {
  const workflow = chosenWorkflow();
  const params = { prompt: $("prompt").value || "", denoise: config.denoise[mode] };
  for (const name of NUMBERS) {
    if (!usesNumber(name, workflow, mode)) continue;
    const ui = workflow.ui[name];
    const value = readNumber(name);
    if (!(value >= ui.min && value <= ui.max)) {
      throw new Error(`${name} must be from ${ui.min} to ${ui.max}.`);
    }
    params[name] = value;
  }
  if (usesNegative(workflow)) params.negative = $("negative").value || "";
  if (workflow.ui.control) params.control = controlChoice.value;
  if (workflow.ui.amount) params.amount = amountChoice.value;
  if (mode === "enhance") Object.assign(params, { prompt: "", scale: chosenScale() });
  if (workflow.ui.lora) params.lora = loraChoice.value;
  params.detail = offersDetail(mode, workflow) && detailChoice.value === "detail";
  if (!$("lockSeed").checked || !$("seed").value.trim()) $("seed").value = String(Math.floor(Math.random() * 2 ** 32));
  params.seed = readNumber("seed");
  if (!Number.isSafeInteger(params.seed) || params.seed < 0) throw new Error("Seed must be zero or a positive whole number.");
  return params;
}

// null hides it.
function showPreview(preview) {
  if (preview) {
    const characters = Array.from(preview.data, (byte) => String.fromCharCode(byte));
    $("preview").src = `data:${preview.type};base64,${btoa(characters.join(""))}`;
  }
  $("preview").style.display = preview ? "block" : "none";
}

function pendingRow(header) {
  const row = document.createElement("div");
  row.className = "pendingJob";
  const text = document.createElement("div");
  const { mode, crop, document: source, params } = header;
  text.textContent = `${MODE_LABELS[mode]} · ${crop.w}x${crop.h} · ${source.name} · ${params.prompt.slice(0, 40)}`;
  row.appendChild(text);
  const buttons = document.createElement("div");
  buttons.className = "choices";
  const add = (label, task) => {
    const button = document.createElement("div");
    button.className = "choice";
    button.textContent = label;
    button.addEventListener("click", async () => {
      if (row.className.includes("disabled")) return; // the first click still works on it
      row.className += " disabled";
      try {
        await task();
        showMessage("");
      } catch (error) {
        showMessage(error.message || String(error), true);
      }
      await refreshPending();
    });
    buttons.appendChild(button);
  };
  add(jobs.documentOf(header, clientId) ? "Place" : "Open in new document", () => jobs.placePending(header, clientId));
  add("Delete", () => api.deleteJob(header.job_id));
  row.appendChild(buttons);
  return row;
}

// Results that are finished but not in a document yet.
async function refreshPending() {
  let list;
  try {
    list = await jobs.pendingJobs();
  } catch (_) {
    return; // no connection: the list is read again when it is back
  }
  $("pending").innerHTML = "";
  if (!list.length) return;
  const title = document.createElement("sp-label");
  title.textContent = "Waiting results";
  $("pending").appendChild(title);
  for (const header of list) $("pending").appendChild(pendingRow(header));
}

const setProgress = (value) => ($("bar").style.width = `${Math.round(value * 100)}%`);

async function generate() {
  running = true;
  setProgress(0);
  refresh();
  try {
    // The label may be behind the document; the mode is decided now.
    await updateScene();
    if (scene.error) throw new Error(scene.error);
    const mode = chosenMode();
    const variants = readNumber("variants");
    if (!Number.isInteger(variants) || variants < 1 || variants > MAX_VARIANTS) {
      throw new Error(`Variants must be a whole number from 1 to ${MAX_VARIANTS}.`);
    }
    remember();
    const request = {
      mode,
      workflow: workflowChoice.value,
      params: readParams(mode),
      source: sourceChoice.value,
      variants,
      grow: mode === "outpaint" ? readGrow() : null,
      reference: chosenWorkflow().ui.reference ? reference : null,
    };
    if (mode === "outpaint" && !request.grow) throw new Error(`For outpaint, enter 1-${MAX_GROW} px for at least one side.`);
    const { crop, work } = await jobs.generate(request, clientId, {
      onState: (text) => showMessage(text + "…"),
      onProgress: (value, detailing, label) => {
        setProgress(value);
        showMessage(`${label}${detailing ? "Adding detail" : "Generating"}… ${Math.round(value * 100)}%`);
      },
      onPreview: showPreview,
    });
    const { scale } = request.params;
    showMessage(
      mode === "enhance"
        ? `Done · ${crop.w * scale}x${crop.h * scale}`
        : `Done · crop ${crop.w}x${crop.h} · generated at ${work.w}x${work.h}${enlargement(Math.max(crop.w / work.w, crop.h / work.h))}`
    );
    if (mode === "outpaint" && !request.params.prompt.trim()) {
      showMessage("Done. If the new area has black parts, describe the scene briefly in the prompt and try again.");
    }
  } catch (error) {
    if (error instanceof jobs.Cancelled) {
      showMessage("Cancelled.");
    } else {
      console.error(error);
      const text = error.message || String(error);
      const memory = /out of memory|allocation on device/i.test(text);
      showMessage(memory ? "The graphics card ran out of memory. Press \"Free memory\" and try again." : text, true);
    }
  } finally {
    running = false;
    setProgress(0);
    showPreview(null);
    refresh();
    sceneChanged();
    refreshPending();
  }
}

const start = {
  prompt: "",
  negative: "",
  variants: "1",
  lora_strength: "1",
  growLeft: "",
  growTop: "",
  growRight: "",
  growBottom: "",
  feather: config.feather,
  context: Math.round(config.crop.padRatio * 100),
  serverUrl: config.serverUrl,
  ...saved,
};
for (const name of [...REMEMBERED, "feather", "context", "serverUrl"]) $(name).value = String(start[name]);
applySettings();
showLoras();
showPresets();

for (const id of Object.values(GROW)) $(id).addEventListener("input", refresh);
$("takeReference").addEventListener("click", takeReference);
$("dropReference").addEventListener("click", dropReference);
$("loraFilter").addEventListener("input", showLoras);
$("savePreset").addEventListener("click", savePreset);
$("deletePreset").addEventListener("click", deletePreset);
$("saveSettings").addEventListener("click", saveSettings);
$("startComfy").addEventListener("click", startComfy);
$("freeMemory").addEventListener("click", freeMemory);
for (const id of ["banner", "openHome"]) $(id).addEventListener("click", () => openPage(HOME_URL));
$("openDocs").addEventListener("click", () => openPage(DOCS_URL));
$("generate").addEventListener("click", generate);
$("cancel").addEventListener("click", jobs.cancel);
action.addNotificationListener(SCENE_EVENTS, sceneChanged);
action.addNotificationListener(["open", "close"], () => connected && refreshPending());

const reconnect = connect(clientId, {
  async onOpen() {
    try {
      const { package: installed } = await api.health();
      await loadWorkflows();
      await loadLoras();
      setConnection(true, "ComfyUI connected");
      if (startedAt) showMessage("");
      startedAt = 0;
      if (installed !== versions.plugin) {
        showMessage(`Versions differ: ComfyUI package ${installed}, Photoshop plugin ${versions.plugin}. Update the older one.`, true);
      }
      await jobs.handleReconnect();
      await refreshPending();
    } catch (error) {
      setConnection(false, error.message);
    }
  },
  onClose: showOffline,
  onMessage(message) {
    jobs.handleMessage(message);
    // The queue changed: a job of an earlier panel session may be ready.
    if (message.type === "status" && connected && !running) refreshPending();
  },
  onPreview: jobs.handlePreview,
});
sceneChanged();
