"""Binary message format shared with the UXP plugin (uxp-plugin/src/net/protocol.js).

[uint32 LE: header length][UTF-8 JSON header][image bytes][mask bytes][reference bytes]

header["image"], header["mask"] and header["reference"] are {"w", "h", "components"}, 8 bits per
component. The mask is null when there is none; the reference picture is only sent with a new job.
"""

import json
import struct
from dataclasses import dataclass

PROTOCOL_VERSION = 2
MAX_HEADER_BYTES = 1 << 20
MAX_PAYLOAD_BYTES = 1 << 30


class ProtocolError(ValueError):
    pass


@dataclass
class Message:
    header: dict
    image: memoryview
    mask: memoryview | None
    reference: memoryview | None = None


def _plane_size(header, name, allowed_components):
    plane = header.get(name)
    if not isinstance(plane, dict):
        raise ProtocolError(f"header.{name} is missing")
    values = [plane.get(key) for key in ("w", "h", "components")]
    if any(type(v) is not int or v <= 0 for v in values):
        raise ProtocolError(f"header.{name} needs positive integer w, h and components")
    w, h, components = values
    if components not in allowed_components:
        raise ProtocolError(f"header.{name}.components must be one of {allowed_components}, got {components}")
    return w * h * components


def payload_sizes(header):
    """Return (image bytes, mask bytes, reference bytes) announced by the header."""
    image = _plane_size(header, "image", (3, 4))
    mask = 0
    if header.get("mask") is not None:
        mask = _plane_size(header, "mask", (1,))
        if any(header["mask"][key] != header["image"][key] for key in ("w", "h")):
            raise ProtocolError("mask and image sizes differ")
    reference = 0 if header.get("reference") is None else _plane_size(header, "reference", (3, 4))
    if image + mask + reference > MAX_PAYLOAD_BYTES:
        raise ProtocolError(f"payload of {image + mask + reference} bytes is over the {MAX_PAYLOAD_BYTES} byte limit")
    return image, mask, reference


def parse_header(raw):
    try:
        header = json.loads(bytes(raw).decode("utf-8"))
    except ValueError as error:
        raise ProtocolError(f"header is not valid UTF-8 JSON: {error}") from error
    if not isinstance(header, dict):
        raise ProtocolError("header must be a JSON object")
    if header.get("protocol") != PROTOCOL_VERSION:
        raise ProtocolError(f"protocol {header.get('protocol')!r} is not supported, expected {PROTOCOL_VERSION}")
    return header


def pack_prefix(header):
    """Length field and header; the image and mask bytes follow it on the wire."""
    raw = json.dumps(header).encode("utf-8")
    return struct.pack("<I", len(raw)) + raw


async def read_message(stream):
    """Read one message from an aiohttp StreamReader, without a copy of the whole body."""
    prefix = await _read_exactly(stream, 4)
    (header_length,) = struct.unpack("<I", prefix)
    if not 0 < header_length <= MAX_HEADER_BYTES:
        raise ProtocolError(f"header length {header_length} is out of range")
    header = parse_header(await _read_exactly(stream, header_length))
    sizes = payload_sizes(header)
    payload = memoryview(await _read_exactly(stream, sum(sizes)))
    if await stream.read(1):
        raise ProtocolError("body is longer than the header announces")
    planes = []
    for size in sizes:
        planes.append(payload[:size] if size else None)
        payload = payload[size:]
    return Message(header, *planes)


async def _read_exactly(stream, size):
    buffer = bytearray()
    while len(buffer) < size:
        chunk = await stream.read(min(size - len(buffer), 1 << 20))
        if not chunk:
            raise ProtocolError(f"body ended early: expected {size} more bytes, got {len(buffer)}")
        buffer += chunk
    return buffer
