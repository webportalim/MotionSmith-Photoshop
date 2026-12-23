"""Workflows are two files: ComfyUI's API JSON and a .ms.json sidecar that binds it to the panel.

A binding is [node title, input name]. The title is the node's _meta.title in the API JSON.

ui.<parameter>.options is a list of {"value", "label", "set"}: the panel sends the value, and "set"
gives the values of further bindings that belong to it.

instructions.<mode> is text for edit models that goes before the prompt in that mode.
"""

import copy
import json
import logging
import pathlib

FOLDER = pathlib.Path(__file__).parent / "workflows"
SIDECAR_KEYS = ("id", "label", "api", "modes", "size", "bind")


class WorkflowError(ValueError):
    pass


def load(folder=FOLDER):
    """Return {id: {"sidecar", "prompt", "errors"}}; broken files are listed with their errors."""
    result = {}
    for path in sorted(pathlib.Path(folder).glob("*.ms.json")):
        sidecar, prompt, errors = {}, {}, []
        try:
            sidecar = json.loads(path.read_text("utf-8"))
            missing = [key for key in SIDECAR_KEYS if key not in sidecar]
            if missing:
                raise WorkflowError(f"missing in sidecar: {', '.join(missing)}")
            prompt = json.loads((path.parent / sidecar["api"]).read_text("utf-8"))
        except (OSError, ValueError) as error:
            errors.append(f"{path.name}: {error}")
            logging.error("[MotionSmith LensArt] %s", errors[-1])
        name = sidecar.get("id") or path.name.removesuffix(".ms.json")
        if name in result:
            errors.append(f"{path.name}: id {name} is used twice")
        result[name] = {"sidecar": sidecar, "prompt": prompt, "errors": errors}
    return result


def _by_title(prompt, title):
    return [node for node in prompt.values() if node.get("_meta", {}).get("title") == title]


def check(workflow, node_classes, model_path):
    """All reasons why the workflow cannot run here. `model_path(folder, file)` is None if missing."""
    errors = list(workflow["errors"])
    if errors:
        return errors
    sidecar, prompt = workflow["sidecar"], workflow["prompt"]
    for name in sorted({node["class_type"] for node in prompt.values()} - set(node_classes)):
        errors.append(f"missing node: {name}")
    if "job_id" not in sidecar["bind"]:
        errors.append("bind.job_id is missing")
    for parameter, targets in sidecar["bind"].items():
        for title, input_name in targets:
            nodes = _by_title(prompt, title)
            if len(nodes) != 1:
                errors.append(f"{parameter}: {len(nodes)} nodes are titled {title}, expected 1")
                continue
            node_class = node_classes.get(nodes[0]["class_type"])
            if node_class is None:
                continue
            inputs = node_class.INPUT_TYPES()
            if not any(input_name in inputs.get(kind, {}) for kind in ("required", "optional")):
                errors.append(f"{parameter}: {title} has no input {input_name}")
    for model in sidecar.get("requires", {}).get("models", []):
        if model_path(model["folder"], model["file"]) is None:
            errors.append(f"missing model: {model['folder']}/{model['file']}")
    return errors


def _checked(name, value, ui):
    if value is None:
        raise WorkflowError(f"params.{name} is missing")
    if "min" in ui or "max" in ui:
        valid = isinstance(value, (int, float)) and not isinstance(value, bool)
        if not valid or not ui.get("min", value) <= value <= ui.get("max", value):
            raise WorkflowError(f"params.{name} must be from {ui.get('min')} to {ui.get('max')}, got {value!r}")
    return value


def stamp(workflow, job_id, params, mode=None):
    """The API prompt with the panel's values written into the bound inputs.

    For samplers without a denoise input, a workflow binds these two instead of steps and denoise:
    schedule_steps is the length of a full schedule, schedule_denoise the part of it that runs. That
    part always has `steps` steps, so few-step models also react to small denoise changes.
    """
    sidecar = workflow["sidecar"]
    prompt = copy.deepcopy(workflow["prompt"])
    ui = sidecar.get("ui", {})

    def value_of(name):
        limits = ui.get(name, {})
        return _checked(name, params.get(name, limits.get("default")), limits)

    chosen = {}
    for name, limits in ui.items():
        if "options" in limits:
            value = value_of(name)
            option = next((o for o in limits["options"] if o["value"] == value), None)
            if option is None:
                raise WorkflowError(f"params.{name} has no option {value!r}")
            chosen.update(option["set"])

    for parameter, targets in sidecar["bind"].items():
        if parameter == "job_id":
            value = job_id
        elif parameter in chosen:
            value = chosen[parameter]
        elif parameter in ("schedule_steps", "schedule_denoise"):
            steps = value_of("steps")
            value = round(steps / value_of("denoise"))
            if parameter == "schedule_denoise":
                value = steps / value
        else:
            value = value_of(parameter)
        if parameter == "prompt" and mode in sidecar.get("instructions", {}):
            value = f"{sidecar['instructions'][mode]} {value}".strip()
        for title, input_name in targets:
            _by_title(prompt, title)[0]["inputs"][input_name] = value
    return prompt
