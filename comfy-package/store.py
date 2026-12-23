import threading
from collections import OrderedDict
from dataclasses import dataclass

import numpy as np

MAX_JOBS = 8


@dataclass
class Job:
    id: str
    header: dict
    original: np.ndarray  # RGB, crop size; enhance: result size
    work_image: np.ndarray  # RGB 0..255, work size; float, enhance: 8-bit
    painted: np.ndarray | None  # model mask, work size
    layer_mask: np.ndarray | None  # crop size
    reference: np.ndarray | None = None  # RGB, the user's reference picture
    patch: np.ndarray | None = None  # the result


class JobStore:
    """Jobs in RAM, used from the event loop and ComfyUI's worker thread. The oldest goes first."""

    def __init__(self, limit=MAX_JOBS):
        self._jobs = OrderedDict()
        self._limit = limit
        self._lock = threading.Lock()

    def add(self, job):
        with self._lock:
            self._jobs[job.id] = job
            while len(self._jobs) > self._limit:
                self._jobs.popitem(last=False)

    def get(self, job_id):
        with self._lock:
            return self._jobs.get(job_id)

    def finished(self):
        with self._lock:
            return [job for job in self._jobs.values() if job.patch is not None]

    def remove(self, job_id):
        with self._lock:
            return self._jobs.pop(job_id, None) is not None


jobs = JobStore()
