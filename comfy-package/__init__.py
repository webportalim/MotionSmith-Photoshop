import comfy.model_management as model_management
import folder_paths
import nodes as comfy_nodes  # not "nodes": the import of .nodes below would replace it
from server import PromptServer

from . import workflows
from .nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS
from .routes import register

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]


def _vram_info():
    device = model_management.get_torch_device()
    return {
        "device": str(device),
        "total": model_management.get_total_memory(device),
        "free": model_management.get_free_memory(device),
    }


def _check_workflow(workflow):
    return workflows.check(workflow, comfy_nodes.NODE_CLASS_MAPPINGS, folder_paths.get_full_path)


register(PromptServer.instance.routes, _vram_info, _check_workflow)
