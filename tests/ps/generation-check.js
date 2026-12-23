// Runs the plugin's own generate() on test documents, with a real model behind it.
const { action, app, constants, imaging } = require("photoshop");
const config = require("../../uxp-plugin/src/config.js");
const jobs = require("../../uxp-plugin/src/jobs.js");
const api = require("../../uxp-plugin/src/net/api.js");
const { readPixels } = require("../../uxp-plugin/src/ps/read.js");
const { readMode, readScene } = require("../../uxp-plugin/src/ps/scene.js");

const WORKFLOWS = {
  inpaint_fill: "flux2_klein_4b_inpaint",
  img2img: "flux2_klein_4b_img2img",
  txt2img: "flux2_klein_4b_txt2img",
  outpaint: "flux2_klein_4b_inpaint",
  enhance: "seedvr2_3b_restore",
};
const PARAMS = { prompt: "a smooth red ball", seed: 7, steps: 4, cfg: 1 };
const { REPLACE, EXTEND } = constants.SelectionType;

function generationCases({ run, modal, createDocument, waitForFile, sleep }) {
  let messages = 0;
  let pumping = false;

  // Same calls as the panel: ComfyUI's messages go to jobs.handleMessage while generate() waits.
  async function generate(mode, { onState = () => {}, denoise = 1, detail = false, control, scale, workflow = WORKFLOWS[mode], ...settings } = {}) {
    if (!pumping) {
      pumping = true;
      (async () => {
        for (;;) {
          const data = new Uint8Array(await waitForFile(`${++messages}.message`));
          jobs.handleMessage(JSON.parse(Array.from(data, (c) => String.fromCharCode(c)).join("")));
        }
      })().catch(() => {}); // the run is over
    }
    const progress = [];
    const callbacks = { onState, onProgress: (value) => progress.push(value), onPreview: () => {} };
    const value = await jobs.generate({ mode, workflow, params: { ...PARAMS, denoise, detail, ...(control ? { control, control_strength: 0.7 } : {}), ...(scale ? { scale } : {}) }, ...settings }, run.clientId, callbacks);
    return { ...value, progress };
  }

  const whole = (doc) => ({ left: 0, top: 0, w: doc.width, h: doc.height });
  const composite = (doc) => modal(() => readPixels(doc.id, whole(doc)));

  // Pixels that changed inside and outside the given boxes ({ left, top, right, bottom }).
  // A document with only a background is read as RGB, with layers as RGBA.
  function changes({ data: before, components: channels }, { data: after, components: channelsAfter }, width, boxes) {
    let inside = 0;
    let outside = 0;
    for (let i = 0, j = 0; i < before.length; i += channels, j += channelsAfter) {
      if (before[i] === after[j] && before[i + 1] === after[j + 1] && before[i + 2] === after[j + 2]) continue;
      const x = (i / channels) % width;
      const y = Math.floor(i / channels / width);
      if (boxes.some((b) => x >= b.left && x < b.right && y >= b.top && y < b.bottom)) inside++;
      else outside++;
    }
    return { inside, outside };
  }

  async function hasMask(doc, layerID) {
    const target = [{ _property: "hasUserMask" }, { _ref: "layer", _id: layerID }, { _ref: "document", _id: doc.id }];
    return (await action.batchPlay([{ _obj: "get", _target: target }], {}))[0].hasUserMask;
  }

  // How far the visible patch may extend beyond the selection: see layer_mask in masks.py.
  function grow(box, crop, work) {
    const cell = 16 * Math.max(crop.w / work.w, crop.h / work.h);
    const reach = config.crop.expand + Math.ceil(cell * Math.SQRT2) + 2 * config.feather;
    return { left: box.left - reach, top: box.top - reach, right: box.right + reach, bottom: box.bottom + reach };
  }

  async function withDocument(options, task) {
    const doc = await modal(() => createDocument(options));
    try {
      return await task(doc);
    } finally {
      await modal(() => doc.closeWithoutSaving());
    }
  }

  // Generates into the selection made of `boxes` and checks the patch, the layer and the undo.
  const inpaint = (w, h, boxes) => () =>
    withDocument({ w, h }, async (doc) => {
      await modal(async () => {
        for (let i = 0; i < boxes.length; i++) await doc.selection.selectRectangle(boxes[i], i ? EXTEND : REPLACE);
      });
      const before = await composite(doc);
      const states = doc.historyStates.length;
      const { crop, work, layerID, progress } = await generate("inpaint_fill");
      const after = await composite(doc);
      const group = doc.layers[0];
      const result = {
        crop, work, progress,
        layer: `${group.name} / ${group.layers[0].name}`,
        hasMask: await hasMask(doc, layerID),
        changed: changes(before, after, w, boxes.map((box) => grow(box, crop, work))),
        newHistoryStates: doc.historyStates.length - states,
      };
      await modal(() => { doc.activeHistoryState = doc.historyStates[doc.historyStates.length - 2]; });
      result.undone = changes(before, await composite(doc), w, []).outside === 0;
      if (!result.hasMask || result.changed.outside || !result.changed.inside || !result.undone || result.newHistoryStates !== 1) {
        result.error = "unexpected document change";
      }
      return result;
    });

  // A job of another client, made of the same workflow.
  async function queueOther() {
    const id = jobs.uuid();
    const size = { w: 64, h: 64 };
    const header = {
      job_id: id, mode: "img2img", workflow: WORKFLOWS.img2img, image: { ...size, components: 3 }, mask: null,
      params: { ...PARAMS, seed: Math.floor(Math.random() * 1e9), denoise: 1 },
    };
    const { prompt } = await api.createJob(header, new Uint8Array(64 * 64 * 3), null);
    await api.queue(id, prompt, "other-client");
    return id;
  }

  async function finalState(id) {
    for (;;) {
      const state = await api.jobState(id);
      if (state !== "waiting") return state;
      await sleep(200);
    }
  }

  // Cancels the panel's job when it reaches `when`; the other job must still succeed.
  async function cancelled(when, otherFirst) {
    const other = otherFirst ? await queueOther() : null;
    let later = null;
    let cancelledAt = null;
    const started = generate("img2img", {
      onState: (state) => {
        if (state !== "Kuyrukta") return;
        later = (async () => {
          const id = other || (await sleep(300), await queueOther());
          await sleep(when);
          cancelledAt = Date.now();
          jobs.cancel();
          return id;
        })();
      },
    });
    let outcome = "not cancelled";
    try {
      await started;
    } catch (error) {
      outcome = error instanceof jobs.Cancelled ? "cancelled" : String(error);
    }
    const ms = Date.now() - cancelledAt;
    const id = await later;
    const state = await finalState(id);
    await api.deleteJob(id); // nobody fetches its result
    return { outcome, ms, other: state };
  }

  return {
    T8: inpaint(3840, 2160, [{ left: 1900, top: 1000, right: 1932, bottom: 1032 }]),
    T9: inpaint(3840, 2160, [{ left: 400, top: 1000, right: 3400, bottom: 1040 }]),
    T10: inpaint(3000, 2000, [
      { left: 700, top: 600, right: 1000, bottom: 900 },
      { left: 1500, top: 1000, right: 1800, bottom: 1200 },
    ]),
    // The user opens another document while the model works.
    T11: () =>
      withDocument({ w: 1600, h: 1200 }, async (doc) => {
        await modal(() => doc.selection.selectRectangle({ left: 500, top: 400, right: 900, bottom: 800 }));
        let opened = null;
        const generated = generate("inpaint_fill", {
          onState: (state) => {
            if (state === "Kuyrukta") opened = modal(() => createDocument({ w: 800, h: 600 }));
          },
        });
        await generated;
        const other = await opened;
        const result = {
          target: doc.layers.map((l) => l.name),
          other: other.layers.map((l) => l.name),
          activeStays: app.activeDocument.id === other.id,
        };
        await modal(() => other.closeWithoutSaving());
        if (result.target[0] !== "MotionSmith" || result.other.includes("MotionSmith") || !result.activeStays) {
          result.error = "wrong document";
        }
        return result;
      }),
    T12: async () => {
      const doc = await modal(() => app.createDocument({ width: 600, height: 400, resolution: 72, mode: "CMYKColorMode", fill: "white" }));
      try {
        await generate("img2img");
        return { error: "CMYK was accepted" };
      } catch (error) {
        return { message: error.message, ...(/RGB 8 veya 16-bit/.test(error.message) ? {} : { error: "wrong message" }) };
      } finally {
        await modal(() => doc.closeWithoutSaving());
      }
    },
    IMG2IMG: () =>
      withDocument({ w: 1500, h: 1000 }, async (doc) => {
        const { crop, work, layerID } = await generate("img2img", { denoise: 0.55 });
        const layer = doc.layers[0].layers[0];
        const mask = await hasMask(doc, layerID);
        const result = { crop, work, layer: layer.name, bounds: { ...layer.bounds }, mask };
        if (mask || crop.w !== 1500 || crop.h !== 1000) result.error = "expected the whole canvas without a mask";
        return result;
      }),
    // Blank canvas, whole and inside a selection.
    TXT2IMG: async () => {
      const create = () => app.createDocument({ width: 1600, height: 900, resolution: 72, mode: "RGBColorMode", fill: "white" });
      const doc = await modal(create);
      try {
        const scene = readScene(doc);
        const mode = await readMode(scene);
        const full = await generate("txt2img");
        const fullMask = await hasMask(doc, full.layerID);
        await modal(() => { doc.activeHistoryState = doc.historyStates[doc.historyStates.length - 2]; });
        const box = { left: 300, top: 200, right: 700, bottom: 650 };
        await modal(() => doc.selection.selectRectangle(box));
        const before = await composite(doc);
        const part = await generate("txt2img");
        const changed = changes(before, await composite(doc), 1600, [box]);
        const result = { mode, full: full.crop, fullMask, part: part.crop, partMask: await hasMask(doc, part.layerID), changed, channels: [before.components, (await composite(doc)).components] };
        const good = mode === "txt2img" && !fullMask && result.partMask && !changed.outside && changed.inside > 100000;
        if (!good || part.crop.w !== 400 || part.crop.h !== 450) result.error = "unexpected txt2img result";
        return result;
      } finally {
        await modal(() => doc.closeWithoutSaving());
      }
    },
    // Three seeds give three layers, each undone on its own.
    VARIANTS: () =>
      withDocument({ w: 1200, h: 900 }, async (doc) => {
        await modal(() => doc.selection.selectRectangle({ left: 500, top: 300, right: 800, bottom: 600 }));
        const states = doc.historyStates.length;
        await generate("inpaint_fill", { variants: 3 });
        const layers = () => doc.layers[0].layers.map((l) => l.name.split(" · ")[1]);
        const result = { layers: layers(), newHistoryStates: doc.historyStates.length - states };
        await modal(() => { doc.activeHistoryState = doc.historyStates[doc.historyStates.length - 2]; });
        result.afterUndo = layers();
        const good = result.layers.join() === "9,8,7" && result.afterUndo.join() === "8,7";
        if (!good || result.newHistoryStates !== 3) result.error = "wrong variant layers";
        return result;
      }),
    // What is sent for each source. Nothing is generated.
    SOURCE: () =>
      withDocument({ w: 600, h: 400 }, async (doc) => {
        const content = doc.layers[0];
        const clean = await composite(doc);
        await modal(async () => {
          const group = await doc.createLayerGroup({ name: "MotionSmith" });
          const layer = await doc.createLayer({ name: "earlier result" });
          layer.move(group, constants.ElementPlacement.PLACEINSIDE);
          const imageData = await imaging.createImageDataFromBuffer(new Uint8Array(600 * 400 * 3), {
            width: 600, height: 400, components: 3, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1",
          });
          await imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData });
          imageData.dispose();
        });
        const covered = await composite(doc);
        const states = doc.historyStates.length;
        const sent = {};
        const createJob = api.createJob;
        try {
          for (const source of ["composite", "clean", "layer"]) {
            if (source === "layer") await modal(() => { doc.activeLayers.forEach((l) => (l.selected = false)); content.selected = true; });
            api.createJob = async (_, data) => { sent[source] = { data, components: data.length / 240000 }; throw new Error("stop"); };
            await generate("img2img", { source }).catch((error) => { if (error.message !== "stop") throw error; });
          }
        } finally {
          api.createJob = createJob;
        }
        const same = (a, b) => changes(a, b, 600, []).outside === 0;
        const result = {
          composite: same(covered, sent.composite), clean: same(clean, sent.clean), layer: same(clean, sent.layer),
          differ: !same(clean, covered), groupVisible: doc.layers[0].visible, newHistoryStates: doc.historyStates.length - states,
        };
        if (![result.composite, result.clean, result.layer, result.differ, result.groupVisible].every(Boolean)) result.error = "wrong source";
        return result;
      }),
    SDXL: () =>
      withDocument({ w: 1500, h: 1000 }, async (doc) => {
        await modal(() => doc.selection.selectRectangle({ left: 500, top: 300, right: 900, bottom: 700 }));
        const { work, layerID, progress } = await generate("inpaint_fill", { workflow: "sdxl_realvis_lightning" });
        const result = { work, progress, layer: doc.layers[0].layers[0].name, mask: await hasMask(doc, layerID) };
        if (!result.mask || !progress.length) result.error = "no masked result";
        return result;
      }),
    // The canvas grows with the result, in one undo step; a second variant fits the grown canvas.
    OUTPAINT: () =>
      withDocument({ w: 1200, h: 800 }, async (doc) => {
        const before = await composite(doc);
        const states = doc.historyStates.length;
        const sides = { left: 200, top: 0, right: 0, bottom: 100 };
        const { crop, layerID } = await generate("outpaint", { grow: sides, variants: 2 });
        const size = [doc.width, doc.height];
        const after = await composite(doc);
        // Old pixels, except the blend along the two edges.
        const edge = config.crop.expand + 2 * config.feather + 48;
        let moved = 0;
        let empty = 0;
        for (let y = 0; y < 900; y++) {
          for (let x = 0; x < 1400; x++) {
            const j = (y * 1400 + x) * after.components;
            if (after.components === 4 && after.data[j + 3] < 255) empty++;
            if (x < 200 + edge || y >= 800 - edge) continue;
            const i = (y * 1200 + x - 200) * before.components;
            if ([0, 1, 2].some((c) => before.data[i + c] !== after.data[j + c])) moved++;
          }
        }
        const result = { crop, size, moved, empty, layers: doc.layers[0].layers.length, mask: await hasMask(doc, layerID), newHistoryStates: doc.historyStates.length - states };
        await modal(() => { doc.activeHistoryState = doc.historyStates[states - 1]; });
        result.afterUndo = [doc.width, doc.height];
        const good = size.join() === "1400,900" && result.layers === 2 && result.newHistoryStates === 2 && result.mask;
        if (!good || moved || empty || result.afterUndo.join() !== "1200,800") result.error = "wrong outpaint result";
        return result;
      }),
    // The active layer is sent as the third buffer and changes the result.
    REFERENCE: () =>
      withDocument({ w: 1200, h: 800 }, async (doc) => {
        const reference = await jobs.readReference();
        await modal(() => doc.selection.selectRectangle({ left: 400, top: 200, right: 800, bottom: 600 }));
        await generate("inpaint_fill");
        const without = await composite(doc);
        await modal(() => { doc.activeHistoryState = doc.historyStates[doc.historyStates.length - 2]; });
        await generate("inpaint_fill", { reference });
        const { inside } = changes(without, await composite(doc), 1200, [{ left: 0, top: 0, right: 1200, bottom: 800 }]);
        const result = { reference: [reference.name, reference.w, reference.h, reference.components], changed: inside };
        if (reference.w !== config.referenceSize || inside < 10000) result.error = "the reference had no effect";
        return result;
      }),
    // A selection is replaced in place, in both workflows.
    ENHANCE: () =>
      withDocument({ w: 1200, h: 800, select: (s) => s.selectRectangle({ left: 500, top: 300, right: 700, bottom: 500 }) }, async (doc) => {
        const result = {};
        for (const workflow of ["seedvr2_3b_restore", "z_image_turbo_detail"]) {
          const before = await composite(doc);
          const states = doc.historyStates.length;
          const { layerID } = await generate("enhance", { workflow, scale: 1 });
          const reach = 2 * config.feather + 2;
          const box = { left: 500 - reach, top: 300 - reach, right: 700 + reach, bottom: 500 + reach };
          result[workflow] = { ...changes(before, await composite(doc), 1200, [box]), mask: await hasMask(doc, layerID), newHistoryStates: doc.historyStates.length - states };
          const { inside, outside, mask, newHistoryStates } = result[workflow];
          if (inside < 20000 || outside || !mask || newHistoryStates !== 1) result.error = "wrong enhanced area";
        }
        try {
          await generate("enhance", { scale: 2 });
          result.error = "a selection was enlarged";
        } catch (error) {
          result.message = error.message;
        }
        return result;
      }),
    // The document grows with the first variant only, and one undo per variant brings it back.
    ENLARGE: () =>
      withDocument({ w: 900, h: 600 }, async (doc) => {
        const states = doc.historyStates.length;
        await generate("enhance", { scale: 2, variants: 2 });
        const size = [doc.width, doc.height];
        const [layer, earlier] = doc.layers[0].layers;
        const { data, components } = await composite(doc);
        // The test picture has red rising from left to right and green from top to bottom.
        // Its noise is redrawn, so only the average tells whether the picture moved.
        let red = 0;
        let green = 0;
        let points = 0;
        for (let y = 100; y < 1100; y += 50) {
          for (let x = 100; x < 1700; x += 50) {
            const i = (y * 1800 + x) * components;
            red += data[i] - (x / 1800) * 255;
            green += data[i + 1] - (y / 1200) * 255;
            points++;
          }
        }
        const shift = Math.max(Math.abs(red), Math.abs(green)) / points;
        const { left, top, right, bottom } = layer.bounds;
        const result = { size, bounds: [left, top, right, bottom], shift, variants: Boolean(earlier), newHistoryStates: doc.historyStates.length - states };
        await modal(() => { doc.activeHistoryState = doc.historyStates[states - 1]; });
        result.afterUndo = [doc.width, doc.height];
        const good = size.join() === "1800,1200" && result.bounds.join() === "0,0,1800,1200" && earlier && result.newHistoryStates === 2;
        if (!good || shift > 5 || result.afterUndo.join() !== "900,600") result.error = "wrong enlarged document";
        return result;
      }),
    CONTROL: () =>
      withDocument({ w: 1200, h: 800 }, async (doc) => {
        const result = {};
        for (const control of ["depth", "canny", "lineart"]) {
          const { layerID } = await generate("txt2img", { workflow: "sdxl_realvis_control", control });
          result[control] = Boolean(layerID);
        }
        if (doc.layers[0].layers.length !== 3) result.error = "expected three layers";
        return result;
      }),
    // Phase 2 gate: a 4K canvas in detailed mode.
    DETAIL: () =>
      withDocument({ w: 3840, h: 2160 }, async (doc) => {
        const { crop, work, layerID, progress } = await generate("img2img", { denoise: 0.55, detail: true });
        const result = { crop, work, layer: doc.layers[0].layers[0].name, layerID, progressMessages: progress.length };
        if (progress.length < 40) result.error = "no tiles were refined";
        return result;
      }),
    // The document is closed, or gets smaller, while the model works. The results must stay available.
    PENDING: async () => {
      const result = {};
      const runWith = async (change) => {
        const doc = await modal(() => createDocument({ w: 1200, h: 900 }));
        await modal(() => doc.selection.selectRectangle({ left: 700, top: 500, right: 1000, bottom: 800 }));
        let changed = null;
        let message = "placed";
        try {
          await generate("inpaint_fill", { onState: (state) => { if (state === "Kuyrukta") changed = modal(() => change(doc)); } });
        } catch (error) {
          message = error.message;
        }
        await changed;
        const [header] = await jobs.pendingJobs();
        return { doc, message, header };
      };

      const closed = await runWith((doc) => doc.closeWithoutSaving());
      const count = app.documents.length;
      await jobs.placePending(closed.header, run.clientId);
      const opened = app.activeDocument;
      result.closed = {
        message: closed.message, newDocuments: app.documents.length - count,
        size: [opened.width, opened.height], layers: opened.layers.map((l) => l.name),
      };
      await modal(() => opened.closeWithoutSaving());

      const resized = await runWith((doc) => doc.resizeCanvas(800, 600, constants.AnchorPosition.TOPLEFT));
      await jobs.placePending(resized.header, run.clientId);
      result.resized = { message: resized.message, layers: resized.doc.layers.map((l) => l.name), bounds: { ...resized.doc.layers[0].layers[0].bounds } };
      await modal(() => resized.doc.closeWithoutSaving());
      result.left = (await jobs.pendingJobs()).length;
      const good = result.closed.newDocuments === 1 && result.closed.size.join() === "1200,900" &&
        [result.closed, result.resized].every((r) => r.message !== "placed" && r.layers[0] === "MotionSmith");
      if (!good || result.left) result.error = "a finished result was lost";
      return result;
    },
    CANCEL: () =>
      withDocument({ w: 1500, h: 1000 }, async (doc) => {
        const layers = doc.layers.length;
        const result = { running: await cancelled(1500, false), waiting: await cancelled(300, true) };
        result.layersUnchanged = doc.layers.length === layers;
        const good = [result.running, result.waiting].every((r) => r.outcome === "cancelled" && r.other === "success");
        if (!good || !result.layersUnchanged) result.error = "cancel failed";
        return result;
      }),
  };
}

module.exports = { generationCases };
