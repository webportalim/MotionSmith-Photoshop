import importlib.util
import sys
import types
import unittest
from unittest import mock

from aiohttp import web

from support import ROOT


class PackageTests(unittest.TestCase):
    def test_workflows_are_checked_against_comfyui_nodes(self):
        """The package has its own nodes.py, which must not take the place of ComfyUI's."""
        fakes = {name: types.ModuleType(name) for name in ("comfy", "comfy.model_management", "folder_paths", "nodes", "server")}
        fakes["comfy"].model_management = fakes["comfy.model_management"]
        fakes["folder_paths"].get_full_path = lambda folder, file: "path"
        fakes["nodes"].NODE_CLASS_MAPPINGS = {"CoreNode": object}
        fakes["server"].PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=web.RouteTableDef()))
        # ComfyUI loads custom nodes the same way.
        folder = ROOT / "comfy-package"
        spec = importlib.util.spec_from_file_location("ms_loaded", folder / "__init__.py", submodule_search_locations=[str(folder)])
        package = importlib.util.module_from_spec(spec)
        with mock.patch.dict(sys.modules, {**fakes, "ms_loaded": package}):
            spec.loader.exec_module(package)
            sidecar = {"bind": {"job_id": []}}
            prompt = {"1": {"class_type": "CoreNode"}, "2": {"class_type": "Other"}}
            errors = package._check_workflow({"sidecar": sidecar, "prompt": prompt, "errors": []})
        self.assertEqual(errors, ["missing node: Other"])
        self.assertEqual(set(package.NODE_CLASS_MAPPINGS), {"MSPSInput", "MSPSReference", "MSPSLora", "MSPSDetail", "MSPSRestore", "MSPSOutput"})


if __name__ == "__main__":
    unittest.main()
