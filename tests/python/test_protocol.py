"""Run with ComfyUI's Python: python -m unittest discover -s tests/python"""

import json
import struct
import unittest

from aiohttp import web
from aiohttp.test_utils import AioHTTPTestCase

from support import ROOT
from motionsmith_ps import protocol, routes

FIXTURE = ROOT / "tests" / "protocol_fixture.json"


def body(header, payload):
    return protocol.pack_prefix(header) + payload


def header(w=2, h=2, components=4, mask=True, **extra):
    return {
        "protocol": 2,
        "image": {"w": w, "h": h, "components": components},
        "mask": {"w": w, "h": h, "components": 1} if mask else None,
        **extra,
    }


class HeaderTests(unittest.TestCase):
    def test_rejects_bad_planes(self):
        for bad in (
            {"w": 0, "h": 1, "components": 4},
            {"w": -1, "h": 1, "components": 4},
            {"w": 1.5, "h": 1, "components": 4},
            {"w": True, "h": 1, "components": 4},
            {"w": 1, "h": 1, "components": 2},
            {"w": 1 << 20, "h": 1 << 20, "components": 4},
            None,
        ):
            with self.subTest(bad=bad), self.assertRaises(protocol.ProtocolError):
                protocol.payload_sizes({"image": bad, "mask": None})

    def test_rejects_mask_of_other_size(self):
        value = header()
        value["mask"]["w"] = 3
        with self.assertRaises(protocol.ProtocolError):
            protocol.payload_sizes(value)

    def test_shared_fixture(self):
        fixture = json.loads(FIXTURE.read_text("utf-8"))
        raw = bytes.fromhex(fixture["hex"])
        (length,) = struct.unpack("<I", raw[:4])
        self.assertEqual(protocol.parse_header(raw[4:4 + length]), fixture["header"])


class EchoTests(AioHTTPTestCase):
    async def get_application(self):
        table = web.RouteTableDef()
        routes.register(table, lambda: {"device": "test", "total": 2, "free": 1}, lambda workflow: [])
        # Far below the test bodies: the route must not depend on ComfyUI's --max-upload-size.
        app = web.Application(client_max_size=1024)
        app.add_routes(table)
        return app

    async def post(self, data):
        response = await self.client.post("/motionsmith/ps/echo", data=data)
        return response, await response.read()

    async def test_health(self):
        response = await self.client.get("/motionsmith/ps/health", headers={"Origin": "file://"})
        value = await response.json()
        self.assertEqual((value["protocol"], value["origin"]), (2, "file://"))

    async def test_round_trip(self):
        for components in (3, 4):
            for mask in (True, False):
                with self.subTest(components=components, mask=mask):
                    size = 700 * 500 * (components + mask)
                    payload = bytes(i * 7 % 251 for i in range(size))
                    sent = body(header(700, 500, components, mask, prompt="ığüşöç 🎨"), payload)
                    response, received = await self.post(sent)
                    self.assertEqual(response.status, 200)
                    self.assertEqual(received, sent)

    async def test_rejects_malformed_bodies(self):
        good = body(header(), bytes(20))
        cases = {
            "empty": b"",
            "short": good[:-1],
            "long": good + b"\0",
            "huge header": struct.pack("<I", 0xFFFFFFFF) + b"{}",
            "not json": struct.pack("<I", 3) + b"abc",
            "not an object": struct.pack("<I", 2) + b"[]",
            "other protocol": body({**header(), "protocol": 1}, bytes(20)),
        }
        for name, data in cases.items():
            with self.subTest(name):
                response, _ = await self.post(data)
                self.assertEqual(response.status, 400)


if __name__ == "__main__":
    unittest.main()
