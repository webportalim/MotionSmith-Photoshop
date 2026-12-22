import pathlib
import sys
import types

ROOT = pathlib.Path(__file__).parents[2]

# comfy-package/__init__.py needs a running ComfyUI, so the modules are loaded through a bare package.
if "motionsmith_ps" not in sys.modules:
    package = types.ModuleType("motionsmith_ps")
    package.__path__ = [str(ROOT / "comfy-package")]
    sys.modules["motionsmith_ps"] = package
