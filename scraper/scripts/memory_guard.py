"""
W-137 — shared memory ceiling for the extractor subprocesses.

The scraper's filing auto-persist service spawns `extract_filing.py` (and,
transitively, `extract_financials_pdf.py`'s core + `ocr_pages.py`'s OCR route)
once per hour per outstanding filing. A 400-page prospectus PDF held pdfplumber
page caches alive for the whole document, growing the process to 3.9-4.7 GB
RSS on an 8 GB VPS; the kernel OOM-killer then killed the process AND the pm2
daemon supervising it, restarting every app on the box.

This module gives every extractor entrypoint a hard virtual-memory ceiling
(`RLIMIT_AS`) so a runaway extraction raises a catchable `MemoryError` instead
of triggering the OOM killer. `RLIMIT_AS` bounds virtual address space, not
resident memory — libraries like onnxruntime/opencv (the OCR backend) can map
more virtual memory than they touch, so the default here is deliberately
generous; tune `EXTRACTOR_MAX_RSS_MB` down only after confirming the OCR route
still completes under the new value.

No-op on platforms without the `resource` module (Windows) — there is no
directly equivalent primitive there, and this guard is defense-in-depth for
the Linux VPS the auto-persist service actually runs on, not a portability
requirement.

Default: 3072 MB (VSZ, i.e. RLIMIT_AS — an address-space cap, not RSS).
Measured on the VPS (2026-09-05, staging venv, 8 GB box) under the PREVIOUS
2500 MB cap: the full `extract_filing.py` OCR route on a 522-page incident
DRHP peaked at 1,216 MB RSS in 1:17, and `ocr_pages.py --pages 0` on a scanned
ad peaked at 1,452 MB RSS — VSZ tracked roughly RSS + ~1.5 GB of mapped-but-
untouched library address space (onnxruntime/opencv). 3072 MB keeps that
same ~1.5 GB of headroom above the higher of the two measured RSS peaks.
Two scrapers (prod + staging) can run at once on the 8 GB box: 2 x 3072 MB
VSZ is fine because actual RSS use stays ~1.2-1.5 GB each — VSZ is address
space reserved, not memory paged in.

Round 4 — the limit of what THIS module can do: a C library (seen live on
the VPS: OpenBLAS, loaded transitively by numpy on the OCR route) can call
`abort()` directly at the C level when RLIMIT_AS refuses it an allocation
("OpenBLAS error: Memory allocation still failed after 10 retries, giving
up."). That terminates the process before ANY Python code — this module's
own exception handlers included — gets a chance to run, so stdout comes back
completely empty and the exit code is an ordinary-looking 1, not this
module's `EXIT_MEMORY_CEILING`. No amount of `try`/`except` here can catch a
process abort. Two mitigations, in order: (1) `_pin_blas_thread_env()` below
pins every BLAS/OMP thread-pool env var to 1 BEFORE numpy/onnxruntime/cv2 are
ever imported, which removes the specific trigger seen on the VPS (each
thread's own scratch allocation pushing the process over the ceiling on a
2 vCPU box) — this is a mitigation, not a guarantee, since a single-threaded
allocation can still exceed the ceiling on a large enough document; (2) the
NODE side (`filing-auto-persist.ts`'s `MEMORY_ABORT_STDERR_RE`) is the actual
backstop — it scans the captured stderr tail for the abort's own message
REGARDLESS of exit code, because that message is the only signal that
survives a C-level abort.
"""
import json
import os
import re

DEFAULT_MAX_RSS_MB = 3072

# The extractor CLI's own "the memory ceiling tripped" exit code. The node
# caller (`filing-auto-persist.ts`) treats this — like a signal-killed process
# ("exited null") — as a HARD failure that backs off for at least 24h instead
# of retrying hourly.
EXIT_MEMORY_CEILING = 3


def max_rss_mb():
    """The configured ceiling in MB (`EXTRACTOR_MAX_RSS_MB` env, default 2500)."""
    raw = os.environ.get("EXTRACTOR_MAX_RSS_MB", str(DEFAULT_MAX_RSS_MB))
    try:
        value = int(raw)
    except ValueError:
        value = DEFAULT_MAX_RSS_MB
    return value if value > 0 else DEFAULT_MAX_RSS_MB


# Round 4: threading env vars every BLAS/OMP-backed library (numpy, scipy,
# onnxruntime, opencv — the whole OCR route) reads AT IMPORT TIME to size its
# internal thread pools. Each thread gets its OWN scratch allocation, and
# under RLIMIT_AS those add up fast; on the VPS (2 vCPU) OpenBLAS's default
# thread count tried to grow past what the ceiling allowed and called abort()
# at the C level — `OpenBLAS error: Memory allocation still failed after 10
# retries, giving up.` — which no Python exception handler can catch (the
# process is gone, stdout is whatever happened to be flushed, i.e. nothing).
# Pinning every one of these to 1 thread both shrinks per-library scratch
# memory AND matches the 2 vCPU box (no thread thrash). MUST be set before
# numpy/onnxruntime/cv2 are ever imported — `memory_guard` is imported first
# in every CLI script specifically so this land before those heavy imports.
_THREAD_LIMIT_ENV_VARS = (
    "OPENBLAS_NUM_THREADS",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
)


def _pin_blas_thread_env():
    """`setdefault` — never overrides a value the caller/deploy env already
    set on purpose. Runs on EVERY platform (POSIX and Windows): the OpenBLAS
    abort is a property of the library being imported with many threads under
    tight memory, not of `RLIMIT_AS` itself, so this must apply even where
    the address-space ceiling below is a no-op (Windows has no `resource`)."""
    for var in _THREAD_LIMIT_ENV_VARS:
        os.environ.setdefault(var, "1")


# Round 4: run at IMPORT time, not only when `install_memory_ceiling()` is
# explicitly called. numpy/onnxruntime/cv2 read these env vars the moment
# THEY are imported, which can happen lazily deep inside a call (e.g.
# `anchor_report_text.py` does `import ocr_pages` mid-`extract()`, and
# `ocr_pages`'s own numpy/cv2 imports are themselves lazy, inside functions).
# Every one of those import sites is preceded by `import memory_guard`
# somewhere earlier in the same process — pinning here, unconditionally,
# means that is ALWAYS enough, regardless of whether the importer remembers
# to also call `install_memory_ceiling()` before its own heavy import.
_pin_blas_thread_env()


# Round 5 (MAJOR-A): the near-ceiling last resort in `is_memory_exhaustion`
# must be disabled entirely when the RLIMIT_AS guard was never actually
# installed (Windows, or `resource.setrlimit` itself failed) — otherwise
# VmSize's ~1.5 GB of harmless mapped-but-untouched headroom (see
# NEAR_CEILING_THRESHOLD below) can put an ordinary run "near" a ceiling that
# was never enforced in the first place. Set only by `install_memory_ceiling()`
# on success; read only by `is_near_memory_ceiling()`.
_installed_ceiling_mb = None


def ceiling_disabled_by_env():
    """W-159 round 2: `EXTRACTOR_MEMORY_CEILING=off` opts OUT of installing
    the RLIMIT_AS ceiling — any other value (including unset, the default)
    leaves production behaviour unchanged (ceiling installs as before).

    Exists so a test runner on a real POSIX box (unlike Windows, where the
    ceiling is already a no-op) can import `extract_filing.py` — which calls
    `install_memory_ceiling()` at module import — without pinning the
    *pytest process itself* to `max_rss_mb()`. The pr-gate CI job (ubuntu)
    sets this env for its pytest step for exactly that reason.
    """
    return os.environ.get("EXTRACTOR_MEMORY_CEILING", "").strip().lower() == "off"


def install_memory_ceiling():
    """Pin BLAS/OMP thread counts to 1 (all platforms), then set RLIMIT_AS to
    `max_rss_mb()` (POSIX only).

    Returns the limit (in MB) that was applied, or `None` when the platform
    has no `resource` module (Windows), `EXTRACTOR_MEMORY_CEILING=off` opted
    out (see `ceiling_disabled_by_env()`), or the call itself failed — a
    caller can use the return value to log/test without guessing whether the
    RLIMIT_AS half of the guard is actually active. The thread-pinning half
    always runs regardless of this return value. Also records the applied
    limit in `_installed_ceiling_mb` so `is_near_memory_ceiling()` can tell a
    genuinely-active ceiling apart from one that was never enforced.
    """
    global _installed_ceiling_mb
    _pin_blas_thread_env()
    if ceiling_disabled_by_env():
        _installed_ceiling_mb = None
        return None
    try:
        import resource
    except ImportError:
        _installed_ceiling_mb = None
        return None
    limit_bytes = max_rss_mb() * 1024 * 1024
    try:
        resource.setrlimit(resource.RLIMIT_AS, (limit_bytes, limit_bytes))
    except (ValueError, OSError):
        _installed_ceiling_mb = None
        return None
    _installed_ceiling_mb = max_rss_mb()
    return _installed_ceiling_mb


def memory_ceiling_error_json(limit_mb):
    """The JSON body emitted on stdout when a `MemoryError` is caught at the
    top level of an extractor script — the message text
    `filing-auto-persist.ts` does not parse (it treats any hard failure the
    same way), but a human reading the log/row sees exactly what happened."""
    return json.dumps({"error": "memory ceiling exceeded (%d MB)" % limit_mb})


# errno values raised by C extensions when RLIMIT_AS refuses an allocation.
# ENOMEM (12): "Cannot allocate memory" — the direct hit. EAGAIN (11): some
# allocators (and `can't start new thread`, which is raised as a bare
# RuntimeError, not OSError) surface a transient resource-unavailable errno
# under memory pressure rather than ENOMEM itself.
_MEMORY_EXHAUSTION_ERRNOS = frozenset({11, 12})

# Message substrings raised by non-MemoryError, non-OSError exception types
# when RLIMIT_AS starves an allocation inside a C extension: onnxruntime's
# RuntimeException/RuntimeError ("allocate" / "bad allocation"), CPython's own
# `RuntimeError: can't start new thread` when pthread_create fails under the
# same address-space ceiling, and (round 3, seen live on the VPS at a very
# low cap) `SystemError: error return without exception set` — CPython's own
# symptom when a C-level allocation (e.g. inside re/json/pypdfium2) fails at a
# point that does not properly raise MemoryError itself.
# Round 5 (MAJOR-B): the previous bare `allocat` matched ordinary business
# text unrelated to memory — `ValueError("could not convert string to float:
# 'Total Amount allocated'")` and `KeyError('allocation_sums_and_qib_floor')`
# (from `extract_filing.py`'s `check_allocation`, over an anchor document
# containing the phrase "Total Amount allocated") both matched and were
# misclassified as memory exhaustion, sending a HEALTHY document straight to
# the 24h hard-failure floor. Every alternative below requires the word
# "allocate"/"allocation" to sit next to a memory/allocation-failure verb —
# never bare "allocat" — so ordinary field/business text no longer matches.
_MEMORY_EXHAUSTION_MESSAGE_RE = re.compile(
    r"bad_alloc|bad allocation|allocate memory|memory allocation|cannot allocate"
    r"|out of memory|can't start new thread"
    r"|error return without exception set|failed to map segment from shared object",
    re.IGNORECASE,
)

# Round 3: how close to the configured ceiling counts as "close enough that
# ANY exception right here is presumptively the ceiling, not a real bug".
# Round 5 (MAJOR-A): raised from 0.85 to 0.97. VmSize (current virtual size)
# on an ORDINARY OCR run sits at RSS + ~1.5 GB of mapped-but-untouched
# library address space (onnxruntime/opencv — see the module docstring), so
# a normal run with RSS 1.26 GB against the DEFAULT_MAX_RSS_MB=3072 ceiling
# already reads ~90% of the cap via VmSize alone, with zero actual pressure.
# 0.97 leaves room only for a run genuinely about to hit RLIMIT_AS.
NEAR_CEILING_THRESHOLD = 0.97


def _current_vm_size_mb():
    """Best-effort CURRENT virtual memory size (VmSize) in MB for THIS
    process — round 5 (MAJOR-A): switched from `VmPeak` (a STICKY high-water
    mark that never falls back down even after the spike that caused it has
    long since been freed) to `VmSize` (the process's CURRENT address-space
    size), so a document that once spiked close to the ceiling and recovered
    does not keep every SUBSEQUENT unrelated exception misclassified for the
    rest of the process's life.

    Tries `/proc/self/status` first (exact, Linux-only), falls back to
    `resource.getrusage` (`ru_maxrss` — peak RSS, not current VSZ, but the
    best portable proxy available without `/proc`). Returns `None` when
    neither is available (Windows, or a sandboxed /proc) — callers must treat
    `None` as "cannot tell", never as 0.
    """
    try:
        with open("/proc/self/status") as fh:
            for line in fh:
                if line.startswith("VmSize:"):
                    return int(line.split()[1]) / 1024.0
    except (OSError, ValueError, IndexError):
        pass
    try:
        import resource
        import sys as _sys
        ru_maxrss_kb_or_bytes = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # Linux reports ru_maxrss in KB; macOS reports it in bytes.
        return (ru_maxrss_kb_or_bytes / (1024.0 * 1024.0) if _sys.platform == "darwin"
                else ru_maxrss_kb_or_bytes / 1024.0)
    except Exception:
        return None


def is_near_memory_ceiling(limit_mb=None, threshold=NEAR_CEILING_THRESHOLD):
    """True only when the RLIMIT_AS guard is actually ACTIVE for this process
    (`install_memory_ceiling()` succeeded and recorded the limit it applied
    in `_installed_ceiling_mb`) AND this process's CURRENT virtual size
    (`VmSize`, not the sticky `VmPeak`) is at/near that ceiling.

    Round 5 (MAJOR-A): the guard is disabled entirely — always returns False
    — when `_installed_ceiling_mb` is `None` (guard never installed, e.g. the
    platform has no `resource` module, or `install_memory_ceiling()` was
    never called/failed). Without this gate, VmSize's ~1.5 GB of harmless
    mapped-but-untouched library headroom (see `NEAR_CEILING_THRESHOLD`) can
    read as "near" a ceiling that was never enforced at all, misclassifying
    an ordinary exception in an ordinary run.
    """
    if _installed_ceiling_mb is None:
        return False
    limit_mb = _installed_ceiling_mb if limit_mb is None else limit_mb
    if limit_mb <= 0:
        return False
    try:
        size_mb = _current_vm_size_mb()
    except MemoryError:
        # The probe could not even read /proc: the process is at its ceiling (CI 2026-10-04, #1518).
        return True
    if size_mb is None:
        return False
    return size_mb >= threshold * limit_mb


def _exception_chain(exc, limit=8):
    """`exc`, then what it was EXPLICITLY raised from (`raise X from e`, i.e.
    `__cause__`), bounded and cycle-safe.

    `__context__` is deliberately not followed: it is set on ANY exception
    raised while another is being handled, so a KeyError thrown inside an
    `except SystemError:` block would inherit the SystemError and be
    misclassified as the memory ceiling (PR #1195 review). RapidOCR's wrapper
    uses `raise ... from e`, which is all #1046 needs."""
    seen = []
    while exc is not None and len(seen) < limit and all(exc is not s for s in seen):
        seen.append(exc)
        exc = exc.__cause__
    return seen


def is_memory_exhaustion(exc):
    """True when `exc` is the RLIMIT_AS ceiling manifesting as something OTHER
    than a plain `MemoryError` (which every caller already catches directly).

    Under `RLIMIT_AS`, only pure-Python allocations reliably raise
    `MemoryError`. C extensions (pdfplumber's C deps, onnxruntime, opencv —
    the OCR backend) instead raise `OSError` with `errno` ENOMEM/EAGAIN, an
    onnxruntime `RuntimeException`/`RuntimeError` mentioning "allocate" or
    "bad allocation", `RuntimeError: can't start new thread` when the ceiling
    blocks a new native thread, or (round 3) a bare `SystemError` with no
    informative message at all. Each of those escaped the round-1/2 guard as
    an ordinary (soft) failure, retried hourly instead of getting the
    hard-failure 24h backoff — this closes that gap.

    Round 3 last-resort: when NONE of the above match but the process is
    already within `NEAR_CEILING_THRESHOLD` of the configured cap, treat ANY
    exception here as the ceiling too — at a very low cap the failure can
    surface as almost any exception type/message CPython happens to produce
    at the exact allocation that failed, and a document that reliably kills
    the process at its actual memory need must not be misclassified as an
    ordinary bug just because THIS particular exception shape was not
    anticipated.
    """
    # #1046: walk the cause chain. RapidOCR wraps every onnxruntime failure in
    # `ONNXRuntimeError('ONNXRuntime inferece failed.') from e`, so the words
    # that say "memory" ("... Status Message: bad allocation") live only on
    # `__cause__`. Reading the outer exception alone sent four staging offer
    # documents to exit 1 (an ordinary crash) instead of the ceiling's exit 3.
    for link in _exception_chain(exc):
        if isinstance(link, MemoryError):
            return True
        if isinstance(link, OSError) and link.errno in _MEMORY_EXHAUSTION_ERRNOS:
            return True
        message = str(link)
        if message and _MEMORY_EXHAUSTION_MESSAGE_RE.search(message):
            return True
        if isinstance(link, SystemError):
            return True
    if is_near_memory_ceiling():
        return True
    return False
