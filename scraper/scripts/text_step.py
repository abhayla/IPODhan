"""The text step of a filing read: page text, OCR and word positions, before any field is read.

Its result is saved per document (OD-32: the extracted text is what a later re-read reads), stamped with
a fingerprint of everything that decides it. A change to this module, to the modules it reads through, to
the libraries or to the OCR model files changes the fingerprint, so a saved result is never reused after
such a change. Keep every step that turns a PDF into text or words in the files named in TEXT_STEP_FILES.
"""
import gzip
import hashlib
import importlib.metadata
import importlib.util
import inspect
import json
import os
import sys

import kpi_table_layout  # only page_words and the patterns it filters by (fingerprinted by source)
from pdf_text import without_padding_spaces

HERE = os.path.dirname(os.path.abspath(__file__))
TEXT_STEP_FILES = ("text_step.py", "pdf_text.py", "ocr_pages.py", "memory_guard.py")
WORD_FILTER_PATTERNS = ("_YEAR", "_SHORT_YEAR", "_WORTH_READING")
TEXT_STEP_LIBRARIES = (
    "pdfplumber", "pdfminer.six", "pypdfium2", "pillow", "rapidocr-onnxruntime", "onnxruntime",
    "numpy", "opencv-python", "opencv-python-headless", "pyclipper", "shapely", "pytesseract",
)


class CeilingReached(Exception):
    """Raised by the SIGTERM handler the document job installs, so a blocking
    OCR pass can unwind and still emit its envelope."""


_CEILING_INTERRUPTS = (CeilingReached, TimeoutError, KeyboardInterrupt)


def _stop_reason_for(exc):
    """The cause, not just the fact — it decides what a later pass does.

    A ceiling trip is worth retrying from the retained PDF (OD-32's seven-day
    retention exists for that); a malformed page is not, and re-queuing it
    would burn the same minutes every night forever.
    """
    if isinstance(exc, CeilingReached):
        return "ceiling_reached"
    if isinstance(exc, TimeoutError):
        return "ceiling_reached"
    if isinstance(exc, KeyboardInterrupt):
        return "process_terminated"
    return "stopped:%s" % type(exc).__name__


def library_versions():
    versions = {"python": "%d.%d" % sys.version_info[:2]}
    for name in TEXT_STEP_LIBRARIES:
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            versions[name] = "absent"
    return versions


def ocr_model_files():
    """The model and configuration files of the installed OCR engine."""
    spec = importlib.util.find_spec("rapidocr_onnxruntime")
    if spec is None or not spec.origin:
        return []
    found = []
    for root, _dirs, names in os.walk(os.path.dirname(spec.origin)):
        found += [os.path.join(root, n) for n in names if n.endswith((".onnx", ".yaml", ".txt"))]
    return sorted(found)


def _file_hash(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def word_filter_source():
    parts = [inspect.getsource(kpi_table_layout.page_words)]
    for name in WORD_FILTER_PATTERNS:
        pattern = getattr(kpi_table_layout, name)
        parts.append("%s=%r/%d" % (name, pattern.pattern, pattern.flags))
    return "\n".join(parts)


def fingerprint(doc_type, ocr_dpi=None, ocr_backend=None, source_dir=HERE):
    import ocr_pages
    parts = {
        "files": {name: _file_hash(os.path.join(source_dir, name)) for name in TEXT_STEP_FILES},
        "word_filter": word_filter_source(),
        "libraries": library_versions(),
        "models": {os.path.basename(p): _file_hash(p) for p in ocr_model_files()},
        # An advert is read differently (table cells kept whole, no word positions).
        "advert": doc_type == "PRICE_BAND_AD",
        "dpi": ocr_dpi or ocr_pages.DEFAULT_DPI,
        "backend": ocr_backend or ocr_pages.DEFAULT_BACKEND,
    }
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode("utf-8")).hexdigest()


def pack(step):
    """The text step's result as compressed bytes."""
    data = {
        "page_texts": [[i, t] for i, t in step["page_texts"]],
        "words_by_page": [[i, w] for i, w in sorted(step["words_by_page"].items())],
        "ocr_confidence": [[i, float(c)] for i, c in sorted(step["ocr_confidence"].items())],
        "ocr_render": [[i, list(r)] for i, r in sorted(step["ocr_render"].items())],
        "unread_pages": [list(p) for p in step["unread_pages"]],
    }
    return gzip.compress(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), mtime=0)


def unpack(packed):
    data = json.loads(gzip.decompress(packed).decode("utf-8"))
    return {
        "page_texts": [(i, t) for i, t in data["page_texts"]],
        "words_by_page": {i: [tuple(w) for w in words] for i, words in data["words_by_page"]},
        "ocr_confidence": {i: c for i, c in data["ocr_confidence"]},
        "ocr_render": {i: tuple(r) for i, r in data["ocr_render"]},
        "unread_pages": [tuple(p) for p in data["unread_pages"]],
    }


def read(pdf_ctx, pdf_path, doc_type, ocr=True, ocr_dpi=None, ocr_backend=None):
    """Read every page of an opened filing: its text layer, then OCR where that cannot be trusted."""
    page_texts = []
    words_by_page = {}
    stamped = set()
    with pdf_ctx as pdf:
        # W-137: pdfplumber caches every page's chars/objects for the life of
        # `pdf.pages` — for a 400-page prospectus that pins gigabytes. Extract
        # one page's text, keep only the string, then release that page's
        # cache immediately (`close()` also clears the shared textmap cache).
        for i, p in enumerate(pdf.pages):
            page = without_padding_spaces(p)
            text = page.extract_text() or ""
            page_texts.append((i, text))
            if doc_type == "PRICE_BAND_AD":
                import ocr_pages
                if ocr_pages.text_layer_is_stamp(p):
                    stamped.add(i)
            if doc_type != "PRICE_BAND_AD":
                words_by_page[i] = kpi_table_layout.page_words(page, text)
            p.close()

    ocr_confidence = {}
    # #1046: page -> (long edge its text was read at, the page's full render
    # long edge). A page read smaller than its full render is lower-accuracy
    # OCR, and the envelope says so per page (OD-55: accuracy first).
    ocr_render = {}
    unread_pages = []
    if ocr:
        import ocr_pages
        scanned = [i for i, t in page_texts if i in stamped or ocr_pages.needs_ocr(t)]
        # A price band advert keeps a table cell's number whole and its wide headline lines upright.
        advert_read = {"advert": True} if doc_type == "PRICE_BAND_AD" else {}
        if scanned:
            backend = ocr_backend or ocr_pages.DEFAULT_BACKEND
            if not ocr_pages.backend_available(backend):
                cause = ocr_pages.backend_unavailable_cause(backend)
                sys.stderr.write("ocr backend %s unavailable (%s); pages %s left as-is\n"
                                 % (backend, cause or "cause not recorded", scanned))
                # OD-55: an unavailable backend is not a silent no-op. These
                # pages needed OCR, did not get it, and the document is
                # therefore NOT fully read — say so by page number, with the
                # cause, instead of returning a status that claims a clean read.
                reason = "ocr_backend_unavailable:%s" % backend
                if cause:
                    reason += " [%s]" % cause
                unread_pages = [(i, reason) for i in scanned]
            else:
                # OD-55: OCR one page at a time and keep the recovered text as
                # we go, so that a ceiling kill (SIGTERM from the external
                # supervisor, or the spawn timeout) loses only the page in
                # flight — and so the pages never reached are NAMED.
                #
                # `ocr_pdf_pages` returns only after the whole list is done, so
                # an interrupted run through it yielded nothing at all and
                # could not say what it had missed. Consuming the generator
                # directly is what makes partial progress reportable.
                by_page = dict(page_texts)
                done = set()
                # #1046: pages OCR could not read at any size, with the cause.
                # Named in the envelope (OD-55) instead of failing the document.
                page_failures = {}
                stop_reason = "ceiling_reached"
                dpi = ocr_dpi or ocr_pages.DEFAULT_DPI
                try:
                    for idx, image, scale in ocr_pages.render_pages_scaled(
                        pdf_path, scanned, dpi, ocr_pages.MAX_EDGE_PX
                    ):
                        full_edge = ocr_pages._long_edge(image)
                        # The list hands the render to the helper and drops
                        # this frame's reference, so a failed full-size render
                        # is freed before a smaller one is drawn.
                        ref, image = [image], None
                        try:
                            (text, conf), _used, edge = ocr_pages.read_page_with_fallback(
                                pdf_path, idx, ref, scale,
                                lambda im: ocr_pages.ocr_image(im, backend, **advert_read), dpi)
                        except ocr_pages.OcrPageUnreadable as unreadable:
                            page_failures[idx] = unreadable.reason
                            sys.stderr.write("%s; page named in the envelope\n"
                                             % unreadable)
                            continue
                        by_page[idx] = text
                        ocr_confidence[idx] = conf
                        ocr_render[idx] = (edge, full_edge)
                        done.add(idx)
                except _CEILING_INTERRUPTS as exc:
                    # OD-55: the interrupt is SWALLOWED, not propagated, and
                    # this is the heart of the slice. A 555-page RHP whose OCR
                    # pass is stopped on its 58th page has already spent ~45
                    # minutes recovering 57 pages of real content; re-raising
                    # would throw all of it away and report a failed document,
                    # which is precisely the "partial read discarded" outcome
                    # the owner's decision forbids. So the pages that finished
                    # are kept, the pages that did not are NAMED below, and the
                    # caller gets a readable envelope instead of a traceback.
                    #
                    # Narrow on purpose (`_CEILING_INTERRUPTS`): a MemoryError
                    # must still reach main()'s handler, which has its own
                    # contract (JSON + exit 75) that the node caller reads to
                    # distinguish a memory kill from a slow document.
                    stop_reason = _stop_reason_for(exc)
                    sys.stderr.write(
                        "ocr pass stopped after %d of %d pages (%s); unread pages "
                        "are named in the envelope\n"
                        % (len(done), len(scanned), stop_reason)
                    )
                finally:
                    # Runs on the normal path AND on an interrupt, so the
                    # envelope is shaped from what actually finished rather
                    # than from what was planned.
                    unread_pages = [
                        (i, page_failures.get(i, stop_reason))
                        for i in scanned if i not in done
                    ]
                    page_texts = sorted(by_page.items())

    return {
        "page_texts": page_texts,
        "words_by_page": words_by_page,
        "ocr_confidence": ocr_confidence,
        "ocr_render": ocr_render,
        "unread_pages": unread_pages,
    }
