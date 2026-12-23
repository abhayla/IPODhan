"""Side-by-side text recognition for `anchor_grid`'s ruled cells.

A long letter needs a couple of thousand small recognitions (Sagar Defence: 93
investors on 6 pages). One at a time on onnxruntime's own thread pool, extra
threads mostly spin, and the letter passed the caller's 120 s limit. One thread
per recognition with several recognitions at once reads the same pictures and
gets the same text for about half the processor time.
"""

import copy
import ctypes
import hashlib
import os
import threading
from concurrent.futures import ThreadPoolExecutor

MAX_WORKERS = 4


def worker_count():
    try:
        cores = len(os.sched_getaffinity(0))
    except AttributeError:
        cores = os.cpu_count() or 1
    return max(1, min(MAX_WORKERS, cores))


_M_TRIM_THRESHOLD = -1
_M_MMAP_THRESHOLD = -3
_M_ARENA_MAX = -8
KEEP_FREED_BYTES = 64 * 1024 * 1024
MALLOC_ARENAS = 2


def set_up_memory():
    """Two glibc settings for the reading threads. Call before they start.

    Arenas: each new thread otherwise reserves its own address space, and the
    sidecar runs under an address-space ceiling (`memory_guard`). Freed buffers
    are kept for the next page: with the onnxruntime arena off (the same
    ceiling), a fifth of the whole read went on handing pages back to the
    kernel and faulting them in again. Does nothing without glibc.
    """
    try:
        mallopt = ctypes.CDLL(None).mallopt
    except (OSError, AttributeError, TypeError):
        return False
    done = [mallopt(_M_ARENA_MAX, MALLOC_ARENAS),
            mallopt(_M_MMAP_THRESHOLD, KEEP_FREED_BYTES),
            mallopt(_M_TRIM_THRESHOLD, KEEP_FREED_BYTES)]
    return all(done)


class _ReadOnce:
    """The recogniser, remembering each single picture it has already read."""

    def __init__(self, recogniser):
        self._recogniser = recogniser
        self._read = {}

    def __call__(self, images):
        # A batch is padded to its widest picture, so it must go through whole.
        if len(images) != 1:
            return self._recogniser(images)
        key = (images[0].shape, hashlib.sha1(images[0].tobytes()).digest())
        if key not in self._read:
            self._read[key] = self._recogniser(images)[0]
        return self._read[key], 0.0


class CellReader:
    """What `anchor_grid` takes as its engine: the full OCR call for the rare
    whole-cell read, `text_recognizer` for one line, `each` for many at once."""

    def __init__(self, engine, recogniser, workers):
        self._engine = engine
        self._one_at_a_time = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=workers)
        self.text_recognizer = _ReadOnce(recogniser)

    def __call__(self, image):
        # The full call runs on every core already; two at once only contend.
        with self._one_at_a_time:
            return self._engine(image)

    def each(self, fn, items):
        """`[fn(item) for item in items]`, run together. `fn` must not call `each`."""
        return list(self._pool.map(fn, items))


def _session_run(wrapped, threads):
    """A run function over the model an `OrtInferSession` holds, on `threads`
    threads that sleep when idle.

    onnxruntime's default pool pins a thread to each core and spins while it
    waits, so one busy core stalls all of them: on a loaded machine the same
    letter took three times as long.
    """
    import onnxruntime

    shared = wrapped.session
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.log_severity_level = 4
    options.enable_cpu_mem_arena = False  # as RapidOCR sets it, for the memory ceiling
    session = onnxruntime.InferenceSession(
        shared._model_path, sess_options=options, providers=shared.get_providers())
    name = session.get_inputs()[0].name

    def run(batch):
        return session.run(None, {name: batch})

    run.session = session  # so a later copy of this model can be made from it
    return run


_MODELS = (("text_detector", "infer"), ("text_cls", "infer"), ("text_recognizer", "session"))


def calm_engine(engine):
    """Put a RapidOCR engine's own models on sleeping, unpinned threads.

    Changes the engine for the whole process: for the anchor sidecar, which is
    its own process, not for the filing extractor. Does nothing the second time.
    """
    if getattr(engine, "calm", False):
        return
    engine.calm = True
    for part, attribute in _MODELS:
        model = getattr(engine, part)
        setattr(model, attribute, _session_run(getattr(model, attribute), worker_count()))


def cell_reader(engine):
    """A `CellReader` over a RapidOCR engine, its recogniser on one thread each.
    Call before `calm_engine`, so the copy is taken from the engine's own model.
    """
    recogniser = copy.copy(engine.text_recognizer)
    recogniser.session = _session_run(engine.text_recognizer.session, 1)
    return CellReader(engine, recogniser, worker_count())
