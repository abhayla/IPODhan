"""An unavailable OCR backend must say WHY (signal-ownership.md R6).

2026-12-12: staging logged `ocr_backend_unavailable:rapidocr` 71 times while the
venv imported rapidocr fine in a fresh process. `backend_available()` swallowed
the exception, so the cause was unrecoverable. These tests pin that the cause is
kept, shown on one line, and carried in the per-page reason.

Run:  python -m pytest scraper/scripts/test_ocr_backend_unavailable_cause.py -q
"""
import builtins
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import ocr_pages  # noqa: E402


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _clean_cause_state():
    ocr_pages._UNAVAILABLE_CAUSE.clear()
    yield
    ocr_pages._UNAVAILABLE_CAUSE.clear()


def _block_rapidocr(monkeypatch, exc):
    real_import = builtins.__import__

    def fake(name, *a, **k):
        if name == "rapidocr_onnxruntime":
            raise exc
        return real_import(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", fake)
    monkeypatch.delitem(sys.modules, "rapidocr_onnxruntime", raising=False)


def test_failed_import_cause_is_recorded_with_its_chain(monkeypatch):
    try:
        try:
            raise OSError(12, "Cannot allocate memory")
        except OSError as inner:
            raise ImportError("libonnxruntime failed to load") from inner
    except ImportError as exc:
        err = exc
    _block_rapidocr(monkeypatch, err)

    assert ocr_pages.backend_available("rapidocr") is False
    cause = ocr_pages.backend_unavailable_cause("rapidocr")
    assert cause.startswith("ImportError: libonnxruntime failed to load")
    assert "Cannot allocate memory" in cause
    assert "\n" not in cause


def test_cause_is_capped_and_single_line():
    exc = RuntimeError("x\n" * 500)
    text = ocr_pages.describe_exception(exc)
    assert len(text) <= 240 and "\n" not in text


def test_available_backend_clears_a_stale_cause(monkeypatch):
    ocr_pages._UNAVAILABLE_CAUSE["rapidocr"] = "ImportError: old"
    import types
    monkeypatch.setitem(sys.modules, "rapidocr_onnxruntime",
                        types.SimpleNamespace(RapidOCR=object))
    assert ocr_pages.backend_available("rapidocr") is True
    assert ocr_pages.backend_unavailable_cause("rapidocr") is None
