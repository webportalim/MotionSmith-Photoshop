import json
import tempfile
import unittest
import uuid
from pathlib import Path

import cv2
import numpy as np
from aiohttp import web
from aiohttp.test_utils import AioHTTPTestCase

from support import ROOT
from motionsmith_ps import masks, protocol, routes, sizing, stitch, tiles, workflows
from motionsmith_ps.store import Job, JobStore, jobs


def photo(w, h):
    """Smooth test image with detail that still survives resizing."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    channels = [128 + 90 * np.sin(x / 23 + k) * np.cos(y / 31 - k) for k in range(3)]
    return np.stack(channels, axis=-1).round().astype(np.uint8)


class SizingTests(unittest.TestCase):
    def test_size_is_near_target_in_whole_cells(self):
        for w, h in ((512, 512), (1764, 1364), (3840, 2160), (3000, 1000), (400, 300)):
            with self.subTest(size=(w, h)):
                work_w, work_h = sizing.work_size(w, h, 1.0, 16)
                self.assertEqual((work_w % 16, work_h % 16), (0, 0))
                self.assertAlmostEqual(work_w * work_h / 1e6, 1.0, delta=0.03)
                self.assertAlmostEqual((work_w / work_h) / (w / h), 1.0, delta=0.03)


class MaskTests(unittest.TestCase):
    def selections(self):
        h, w = 700, 900
        rectangle = np.zeros((h, w), np.uint8)
        rectangle[200:420, 300:610] = 255
        corner = np.zeros((h, w), np.uint8)
        corner[500:, 650:] = 255
        soft = cv2.GaussianBlur(rectangle, (0, 0), 25)
        parts = np.zeros((h, w), np.uint8)
        parts[100:140, 100:140] = parts[500:520, 700:760] = 255
        dot = np.zeros((h, w), np.uint8)
        dot[333, 444] = 1
        return {"rectangle": rectangle, "corner": corner, "soft": soft, "parts": parts, "dot": dot}

    def in_crop_size(self, model):
        rows = np.arange(700) * model.shape[0] // 700
        columns = np.arange(900) * model.shape[1] // 900
        return model[rows][:, columns]

    def test_everything_painted_for_a_hard_selection_is_visible(self):
        selections = self.selections()
        for name in ("rectangle", "corner", "parts"):
            for feather in (0, 1, 16, 60):
                for expand in (0, 8, 40):
                    for work in ((1152, 896), (448, 352)):
                        with self.subTest(name, feather=feather, expand=expand, work=work):
                            painted = self.in_crop_size(masks.model_mask(selections[name], expand, work, 16))
                            layer = masks.layer_mask(selections[name], expand, feather, work, 16)
                            self.assertTrue((painted[selections[name] > 0]).all())
                            self.assertEqual(layer[painted].min(), 255)

    def test_layer_mask_ends_near_the_selection(self):
        selection = self.selections()["rectangle"]
        layer = masks.layer_mask(selection, 8, 16, (1152, 896), 16)
        ys, xs = np.nonzero(layer)
        # expand 8 + cell diagonal 18 + feather 16, and the blur adds at most another feather
        self.assertGreaterEqual(xs.min(), 300 - 58)
        self.assertLessEqual(ys.max(), 419 + 58)

    def test_soft_selection_keeps_a_soft_layer_mask(self):
        layer = masks.layer_mask(self.selections()["soft"], 8, 16, (1152, 896), 16)
        self.assertGreater(((layer > 25) & (layer < 230)).mean(), 0.08)

    def test_model_mask_is_whole_cells_and_not_everything(self):
        model = masks.model_mask(self.selections()["rectangle"], 32, (1152, 896), 16)
        cells = model.reshape(56, 16, 72, 16)
        self.assertTrue((cells.any(axis=(1, 3)) == cells.all(axis=(1, 3))).all())
        self.assertLess(model.mean(), 0.35)

    def test_mask_works_for_crop_smaller_than_latent(self):
        selection = np.zeros((20, 30), np.uint8)
        selection[5:10, 5:10] = 255
        model = masks.model_mask(selection, 2, (1216, 816), 16)
        self.assertEqual(model.shape, (816, 1216))
        self.assertTrue(model.any() and not model.all())

    def test_layer_mask_keeps_canvas_edge_opaque(self):
        layer = masks.layer_mask(self.selections()["corner"], 8, 16, (1152, 896), 16)
        self.assertEqual(layer[-1, -1], 255)
        self.assertEqual(layer[-1, 700], 255)

    def test_empty_selection_is_refused(self):
        with self.assertRaises(ValueError):
            masks.model_mask(np.zeros((8, 8), np.uint8), 1, (16, 16), 16)


class StitchTests(unittest.TestCase):
    def shift(self, a, b):
        window = cv2.createHanningWindow(a.shape[1::-1], cv2.CV_64F)
        (dx, dy), _ = cv2.phaseCorrelate(a[..., 0].astype(np.float64), b[..., 0].astype(np.float64), window)
        return abs(dx), abs(dy)

    def test_resizing_there_and_back_does_not_move_the_image(self):
        for w, h in ((512, 512), (1764, 1364), (1500, 500), (400, 300)):
            with self.subTest(size=(w, h)):
                original = photo(w, h)
                work = stitch.resize(original.astype(np.float32), sizing.work_size(w, h, 1.0, 16))
                patch = stitch.stitch(original, work, None)
                self.assertEqual(patch.shape, original.shape)
                dx, dy = self.shift(original, patch)
                self.assertLess(max(dx, dy), 0.02)
                self.assertLess(np.abs(patch.astype(int) - original).mean(), 1.0)

    def test_color_shift_is_removed_and_limited(self):
        original = photo(640, 480)
        painted = np.zeros((480, 640), bool)
        painted[100:300, 100:400] = True
        output = original.astype(np.float32) + np.array([5, -4, 40], np.float32)
        output[painted] = 30
        patch = stitch.stitch(original, output, painted).astype(int)
        # Channel 2 is off by 40 but may only be corrected by 12.
        np.testing.assert_allclose(patch[150, 150], [25, 34, 18], atol=1)
        self.assertLessEqual(np.abs(patch - original)[~painted][:, :2].max(), 1)

    def test_color_shift_that_varies_over_the_image_is_removed(self):
        original = np.full((480, 640, 3), 128, np.uint8)
        painted = np.zeros((480, 640), bool)
        painted[150:330, 200:440] = True
        output = original + np.linspace(-6, 6, 640, dtype=np.float32)[None, :, None]
        patch = stitch.stitch(original, output, painted).astype(int)
        self.assertLessEqual(np.abs(patch - 128)[~painted].max(), 1)
        self.assertLessEqual(np.abs(patch - 128)[painted].max(), 2)

    def test_color_is_left_alone_without_enough_outside(self):
        painted = np.ones((100, 100), bool)
        painted[:4] = False
        offset = stitch.color_correction(np.zeros((100, 100, 3)), np.full((100, 100, 3), 9.0), painted)
        self.assertEqual(offset.tolist(), [0, 0, 0])

    def test_transparent_pixels_get_the_average_color(self):
        pixels = np.zeros((4, 4, 4), np.uint8)
        pixels[:2] = (200, 100, 50, 255)
        self.assertEqual(np.unique(stitch.flatten_alpha(pixels).reshape(-1, 3), axis=0).tolist(), [[200, 100, 50]])
        self.assertTrue((stitch.flatten_alpha(np.zeros((2, 2, 4), np.uint8)) == 255).all())


class TileTests(unittest.TestCase):
    def test_tiles_cover_every_length(self):
        for length in (16, 1024, 1040, 2048, 3840, 7680):
            starts = tiles.tile_starts(length)
            self.assertEqual((starts[0], max(starts[-1] + tiles.TILE, length)), (0, max(length, tiles.TILE)))
            for a, b in zip(starts, starts[1:]):
                self.assertGreaterEqual(a + tiles.TILE - b, tiles.OVERLAP)
            self.assertTrue(all(start % tiles.CELL == 0 for start in starts))

    def test_unchanged_tiles_give_the_same_image(self):
        image = photo(2100, 1100).astype(np.float32)
        result = tiles.refine(image, None, lambda tile, left, top, count: tile.copy())
        self.assertEqual(result.shape, image.shape)
        self.assertLess(np.abs(result - image).max(), 0.01)

    def test_color_shift_of_single_tiles_leaves_no_edge(self):
        image = np.full((1024, 2000, 3), 128, np.float32)
        result = tiles.refine(image, None, lambda tile, left, top, count: tile + (20 if left else -20))
        self.assertLess(np.abs(result - image).max(), 0.1)

    def test_only_visible_tiles_are_refined(self):
        visible = np.zeros((1024, 4096), np.uint8)
        visible[500, 10] = 255
        seen = []
        tiles.refine(np.zeros((1024, 4096, 3), np.float32), visible, lambda tile, left, top, count: seen.append(left) or tile)
        self.assertEqual(seen, [0])


class StoreTests(unittest.TestCase):
    def test_oldest_job_is_dropped(self):
        store = JobStore(limit=2)
        for name in "abc":
            store.add(Job(name, {}, None, None, None, None))
        self.assertIsNone(store.get("a"))
        self.assertEqual(store.get("c").id, "c")
        self.assertTrue(store.remove("c"))
        self.assertFalse(store.remove("c"))


class FakeNode:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"job_id": (), "text": (), "steps": ()}}


class WorkflowTests(unittest.TestCase):
    sidecar = {
        "id": "x", "label": "X", "api": "x.api.json", "modes": ["img2img"], "size": {"target_mp": 1, "multiple": 16},
        "bind": {"job_id": [["IN", "job_id"]], "prompt": [["TEXT", "text"]], "steps": [["TEXT", "steps"], ["IN", "steps"]]},
        "ui": {"steps": {"default": 4, "min": 1, "max": 12}},
        "requires": {"models": [{"folder": "vae", "file": "a.safetensors"}]},
    }
    prompt = {
        "1": {"class_type": "In", "inputs": {}, "_meta": {"title": "IN"}},
        "2": {"class_type": "Text", "inputs": {"text": ""}, "_meta": {"title": "TEXT"}},
    }

    def load(self, sidecar=None, prompt=None):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "x.ms.json").write_text(json.dumps(sidecar or self.sidecar), "utf-8")
            Path(folder, "x.api.json").write_text(json.dumps(prompt or self.prompt), "utf-8")
            return workflows.load(folder)["x"]

    def check(self, workflow, classes=("In", "Text"), found=True):
        return workflows.check(workflow, {name: FakeNode for name in classes}, lambda *a: "path" if found else None)

    def test_schedule_keeps_the_step_count_and_follows_denoise(self):
        bind = {"job_id": [["IN", "job_id"]], "schedule_steps": [["IN", "total"]], "schedule_denoise": [["IN", "part"]]}
        ui = {"steps": {"default": 4, "min": 1, "max": 12}, "denoise": {"min": 0.05, "max": 1.0}}
        workflow = self.load({**self.sidecar, "bind": bind, "ui": ui})
        totals = []
        for denoise in (1, 0.8, 0.65, 0.5, 0.25, 0.05):
            inputs = workflows.stamp(workflow, "id", {"denoise": denoise})["1"]["inputs"]
            self.assertEqual(round(inputs["total"] * inputs["part"]), 4)  # what SplitSigmasDenoise runs
            totals.append(inputs["total"])
        self.assertEqual(totals, [4, 5, 6, 8, 16, 80])
        with self.assertRaises(workflows.WorkflowError):
            workflows.stamp(workflow, "id", {"denoise": 0})

    def test_valid_workflow(self):
        self.assertEqual(self.check(self.load()), [])

    def test_problems_are_named(self):
        self.assertIn("missing node: Text", self.check(self.load(), classes=("In",)))
        self.assertIn("missing model: vae/a.safetensors", self.check(self.load(), found=False))
        bind = {"job_id": [["IN", "job_id"]], "seed": [["NOPE", "seed"]], "cfg": [["TEXT", "cfg"]]}
        errors = " | ".join(self.check(self.load({**self.sidecar, "bind": bind})))
        self.assertIn("0 nodes are titled NOPE", errors)
        self.assertIn("TEXT has no input cfg", errors)
        twice = {**self.prompt, "3": self.prompt["2"]}
        self.assertIn("2 nodes are titled TEXT", " | ".join(self.check(self.load(prompt=twice))))
        self.assertTrue(self.check(self.load({"id": "x"})))

    def test_stamp(self):
        workflow = self.load()
        prompt = workflows.stamp(workflow, "job", {"prompt": "hi", "unknown": 1})
        self.assertEqual(prompt["1"]["inputs"], {"job_id": "job", "steps": 4})
        self.assertEqual(prompt["2"]["inputs"], {"text": "hi", "steps": 4})
        self.assertEqual(workflow["prompt"], self.prompt)
        for steps in (0, 13, "4", True):
            with self.subTest(steps=steps), self.assertRaises(workflows.WorkflowError):
                workflows.stamp(workflow, "job", {"prompt": "hi", "steps": steps})
        with self.assertRaises(workflows.WorkflowError):
            workflows.stamp(workflow, "job", {})

    def test_an_instruction_goes_before_the_prompt_in_its_mode(self):
        workflow = self.load({**self.sidecar, "instructions": {"outpaint": "Extend."}})
        text = lambda *mode: workflows.stamp(workflow, "id", {"prompt": "a cat"}, *mode)["2"]["inputs"]["text"]
        self.assertEqual((text("outpaint"), text("img2img"), text()), ("Extend. a cat", "a cat", "a cat"))

    def test_an_option_sets_its_bindings(self):
        bind = {"job_id": [["IN", "job_id"]], "kind": [["TEXT", "text"]]}
        options = [{"value": v, "label": v, "set": {"kind": f"{v}-node"}} for v in ("a", "b")]
        workflow = self.load({**self.sidecar, "bind": bind, "ui": {"control": {"default": "a", "options": options}}})
        text = lambda params: workflows.stamp(workflow, "id", params)["2"]["inputs"]["text"]
        self.assertEqual((text({}), text({"control": "b"})), ("a-node", "b-node"))
        with self.assertRaises(workflows.WorkflowError):
            text({"control": "c"})

    def test_shipped_sidecars_match_their_prompts(self):
        for name, workflow in workflows.load().items():
            with self.subTest(name):
                self.assertEqual(workflow["errors"], [])
                titles = [node["_meta"]["title"] for node in workflow["prompt"].values()]
                for targets in workflow["sidecar"]["bind"].values():
                    for title, _ in targets:
                        self.assertEqual(titles.count(title), 1, title)


class JobRouteTests(AioHTTPTestCase):
    async def get_application(self):
        table = web.RouteTableDef()
        routes.register(table, dict, lambda workflow: [])
        app = web.Application()
        app.add_routes(table)
        return app

    def body(self, **changes):
        w, h = 640, 480
        self.image = np.dstack([photo(w, h), np.full((h, w), 255, np.uint8)])
        selection = np.zeros((h, w), np.uint8)
        selection[200:300, 200:300] = 255
        header = {
            "protocol": 2, "job_id": str(uuid.uuid4()), "mode": "inpaint_fill", "workflow": "flux2_klein_4b_inpaint",
            "image": {"w": w, "h": h, "components": 4}, "mask": {"w": w, "h": h, "components": 1},
            "params": {"prompt": "a", "seed": 1, "feather": 16, "expand": 32}, **changes,
        }
        payload = self.image.tobytes() + (selection.tobytes() if header["mask"] else b"")
        return header, protocol.pack_prefix(header) + payload

    async def test_job_life(self):
        header, body = self.body()
        response = await self.client.post("/motionsmith/ps/jobs", data=body)
        value = await response.json()
        self.assertEqual(response.status, 200, value)
        self.assertEqual(value["work"], {"w": 1152, "h": 864})
        self.assertIn(header["job_id"], json.dumps(value["prompt"]))
        url = f"/motionsmith/ps/jobs/{header['job_id']}"
        self.assertEqual((await self.client.get(url + "/result")).status, 404)

        job = jobs.get(header["job_id"])
        job.patch = stitch.stitch(job.original, job.work_image, job.painted)
        listed = await (await self.client.get("/motionsmith/ps/jobs")).json()
        self.assertEqual([(j["job_id"], j["params"]["prompt"]) for j in listed], [(header["job_id"], "a")])
        response = await self.client.get(url + "/result")
        raw = await response.read()
        length = int.from_bytes(raw[:4], "little")
        result = protocol.parse_header(raw[4:4 + length])
        self.assertEqual(result["image"], {"w": 640, "h": 480, "components": 3})
        self.assertEqual(len(raw), 4 + length + 640 * 480 * 4)
        self.assertEqual((await self.client.delete(url)).status, 204)
        self.assertIsNone(jobs.get(header["job_id"]))
        self.assertEqual(await (await self.client.get("/motionsmith/ps/jobs")).json(), [])

    async def test_txt2img_uses_the_selection_as_layer_mask(self):
        for masked in (True, False):
            changes = {"mode": "txt2img", "workflow": "flux2_klein_4b_txt2img", **({} if masked else {"mask": None})}
            header, body = self.body(**changes)
            response = await self.client.post("/motionsmith/ps/jobs", data=body)
            self.assertEqual(response.status, 200, await response.text())
            job = jobs.get(header["job_id"])
            self.assertIsNone(job.painted)
            self.assertEqual((job.work_image.min(), job.work_image.max()), (127.5, 127.5))
            if masked:
                self.assertEqual((job.layer_mask > 0).sum(), 100 * 100)
            else:
                self.assertIsNone(job.layer_mask)
            jobs.remove(job.id)

    async def test_reference_picture_reaches_the_job(self):
        header, body = self.body(reference={"w": 30, "h": 20, "components": 4})
        reference = np.dstack([photo(30, 20), np.full((20, 30), 255, np.uint8)])
        url = "/motionsmith/ps/jobs"
        self.assertEqual((await self.client.post(url, data=body)).status, 400)
        response = await self.client.post(url, data=body + reference.tobytes())
        self.assertEqual(response.status, 200, await response.text())
        np.testing.assert_array_equal(jobs.get(header["job_id"]).reference, reference[..., :3])
        jobs.remove(header["job_id"])

    async def test_outpaint_keeps_the_old_picture_and_fills_the_rest(self):
        header, body = self.body(mode="outpaint")
        old = self.image[..., :3].copy()
        self.image[:, 500:] = 0  # new area: transparent
        mask = np.zeros(self.image.shape[:2], np.uint8)
        mask[:, 500:] = 255
        body = protocol.pack_prefix(header) + self.image.tobytes() + mask.tobytes()
        response = await self.client.post("/motionsmith/ps/jobs", data=body)
        self.assertEqual(response.status, 200, await response.text())
        job = jobs.get(header["job_id"])
        np.testing.assert_array_equal(job.original[:, :500], old[:, :500])
        np.testing.assert_array_equal(job.original[:, 500:], np.repeat(old[:, 499:500], 140, axis=1))
        # 500 of 640 px are column 900 of 1152 in generation size.
        plain = np.clip(stitch.resize(job.original.astype(np.float32), (1152, 864)), 0, 255)
        np.testing.assert_allclose(job.work_image[:, :900], plain[:, :900], atol=1e-3)
        self.assertGreater(abs(job.work_image[:, 905:] - plain[:, 905:]).mean(), 5)
        self.assertTrue((job.layer_mask[:, 500:] == 255).all())
        jobs.remove(job.id)

    async def test_enhance_works_larger_than_its_result(self):
        for scale, work in ((1, (1280, 960)), (4, (4619, 3464)), ("selection", (1280, 960))):  # 16 MP at most
            changes = {"mask": None, "params": {"scale": scale}}
            if scale == "selection":
                changes = {"params": {"feather": 16}}
            header, body = self.body(mode="enhance", workflow="seedvr2_3b_restore", **{**changes, "params": {"seed": 1, **changes["params"]}})
            with self.subTest(scale=scale):
                response = await self.client.post("/motionsmith/ps/jobs", data=body)
                value = await response.json()
                self.assertEqual(response.status, 200, value)
                self.assertEqual((value["work"]["w"], value["work"]["h"]), work)
                job = jobs.get(header["job_id"])
                patch = stitch.stitch(job.original, job.work_image.astype(np.float32), job.painted)
                if scale == "selection":
                    self.assertTrue((job.layer_mask[200:300, 200:300] == 255).all())
                    self.assertEqual(job.layer_mask[:200 - 2 * 16 - 2].max(), 0)  # rim and blur, a feather each
                else:
                    self.assertIsNone(job.layer_mask)
                    self.assertEqual(patch.shape, (480 * scale, 640 * scale, 3))
                # Same picture at the same place.
                small = stitch.resize(patch.astype(np.float32), (640, 480))
                self.assertLess(abs(small - self.image[..., :3]).mean(), 2)
                jobs.remove(job.id)

    async def test_bad_enhance_jobs_are_refused(self):
        for params, masked in (({"scale": 3}, False), ({"scale": 2}, True), ({"scale": True}, False)):
            with self.subTest(params=params):
                changes = {} if masked else {"mask": None}
                body = self.body(mode="enhance", workflow="seedvr2_3b_restore", params={"seed": 1, **params}, **changes)[1]
                self.assertEqual((await self.client.post("/motionsmith/ps/jobs", data=body)).status, 400)

    async def test_bad_jobs_are_refused(self):
        for changes in (
            {"job_id": "x"}, {"job_id": str(uuid.uuid4()).upper()}, {"mode": "other"}, {"mode": "img2img"},
            {"mask": None}, {"workflow": "nope"}, {"params": None}, {"params": {"seed": 1}},
            {"params": {"prompt": "a", "seed": 1, "feather": -1}},
            {"params": {"prompt": "a", "seed": 1, "steps": 99}},
        ):
            with self.subTest(changes=changes):
                response = await self.client.post("/motionsmith/ps/jobs", data=self.body(**changes)[1])
                self.assertEqual(response.status, 400, await response.text())


if __name__ == "__main__":
    unittest.main()
