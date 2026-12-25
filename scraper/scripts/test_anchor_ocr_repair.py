"""The anchor report's OCR re-reads a number the word split cut (and a line turned upside down).

Sagar Defence Engineering's anchor report was refused because "5,10,255" read as "5, 0,255"."""
import ast
import inspect

import anchor_report_text
import ocr_pages


def test_line_boxes_pass_the_repair_on(monkeypatch):
    seen = []
    monkeypatch.setattr(ocr_pages, "_rapidocr_lines", lambda image, advert=False: seen.append(advert) or [])
    ocr_pages.ocr_image_lines(None, "rapidocr", repair=True)
    ocr_pages.ocr_image_lines(None, "rapidocr")
    assert seen == [True, False]


def test_every_anchor_ocr_call_asks_for_it():
    calls = [n for n in ast.walk(ast.parse(inspect.getsource(anchor_report_text)))
             if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "ocr_pdf_page_boxes"]
    assert len(calls) == 2
    assert all(any(k.arg == "repair" and k.value.value is True for k in c.keywords) for c in calls)
