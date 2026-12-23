import asyncio
import logging

from aiohttp import web

from . import workflows
from .prepare import check_header, prepare
from .protocol import PROTOCOL_VERSION, ProtocolError, pack_prefix, read_message
from .store import jobs

PACKAGE_VERSION = "0.6.0"
PREFIX = "/motionsmith/ps"


def _error(status, error):
    logging.warning("[MotionSmith LensArt] rejected request: %s", error)
    return web.json_response({"error": str(error)}, status=status)


async def _send(request, header, *planes):
    parts = [pack_prefix(header), *(memoryview(p).cast("B") for p in planes if p is not None)]
    response = web.StreamResponse(headers={"Content-Type": "application/octet-stream"})
    response.content_length = sum(len(part) for part in parts)
    await response.prepare(request)
    for part in parts:
        await response.write(part)
    await response.write_eof()
    return response


def register(routes, vram_info, check_workflow):
    @routes.get(PREFIX + "/health")
    async def health(request):
        return web.json_response({
            "package": PACKAGE_VERSION,
            "protocol": PROTOCOL_VERSION,
            "vram": vram_info(),
            "origin": request.headers.get("Origin"),
        })

    @routes.get(PREFIX + "/workflows")
    async def list_workflows(request):
        def build():
            return [
                {
                    "id": name,
                    "label": workflow["sidecar"].get("label", name),
                    "modes": workflow["sidecar"].get("modes", []),
                    "size": workflow["sidecar"].get("size"),
                    "ui": workflow["sidecar"].get("ui", {}),
                    "errors": check_workflow(workflow),
                }
                for name, workflow in workflows.load().items()
            ]

        return web.json_response(await asyncio.get_running_loop().run_in_executor(None, build))

    # Takes the pixels, returns the prompt that the panel sends to ComfyUI's own /prompt.
    @routes.post(PREFIX + "/jobs")
    async def create_job(request):
        try:
            message = await read_message(request.content)
            check_header(message.header)
        except ProtocolError as error:
            return _error(400, error)

        def build():
            workflow = workflows.load().get(message.header.get("workflow"))
            if workflow is None:
                raise ProtocolError(f"unknown workflow {message.header.get('workflow')!r}")
            problems = check_workflow(workflow)
            if problems:
                raise ProtocolError("; ".join(problems))
            if message.header["mode"] not in workflow["sidecar"]["modes"]:
                raise ProtocolError(f"the workflow does not support {message.header['mode']}")
            prompt = workflows.stamp(workflow, message.header["job_id"], message.header["params"], message.header["mode"])
            return prepare(message, workflow["sidecar"]["size"]), prompt

        try:
            job, prompt = await asyncio.get_running_loop().run_in_executor(None, build)
        except (ProtocolError, workflows.WorkflowError) as error:
            return _error(400, error)
        jobs.add(job)
        h, w = job.work_image.shape[:2]
        return web.json_response({"prompt": prompt, "work": {"w": w, "h": h}})

    # Finished jobs that the panel has not placed yet, also those of an earlier panel session.
    @routes.get(PREFIX + "/jobs")
    async def finished_jobs(request):
        return web.json_response([job.header for job in jobs.finished()])

    @routes.get(PREFIX + "/jobs/{id}/result")
    async def job_result(request):
        job = jobs.get(request.match_info["id"])
        if job is None or job.patch is None:
            return _error(404, "no result for this job")
        h, w = job.patch.shape[:2]
        header = {
            **job.header,
            "reference": None,
            "image": {"w": w, "h": h, "components": 3},
            "mask": None if job.layer_mask is None else {"w": w, "h": h, "components": 1},
        }
        return await _send(request, header, job.patch, job.layer_mask)

    @routes.delete(PREFIX + "/jobs/{id}")
    async def delete_job(request):
        jobs.remove(request.match_info["id"])
        return web.Response(status=204)

    # Returns the pixels unchanged. Used by the T1-T7 pixel gate (tests/ps).
    @routes.post(PREFIX + "/echo")
    async def echo(request):
        try:
            message = await read_message(request.content)
        except ProtocolError as error:
            return _error(400, error)
        return await _send(request, message.header, message.image, message.mask)
