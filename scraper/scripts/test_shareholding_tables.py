"""Shareholding before and after the issue, from real offer-document pages."""

import json
import os

import pytest

from shareholding_tables import extract_shareholding

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "shareholding")


def load(name):
    with open(os.path.join(FIXTURES, name + ".json"), encoding="utf-8") as fh:
        return json.load(fh)["pages"]


def read(pages):
    texts = [(int(n) - 1, page["text"]) for n, page in pages.items()]
    return extract_shareholding(texts, lambda i: pages.get(str(i + 1), {}).get("tables", []))


def split(rows):
    return [(r["pctPre"], r["pctPost"], r["sharesPre"]) for r in rows]


def test_a_price_band_advert_gives_both_holder_classes():
    result, reason = read(load("vectras-ad"))
    assert reason is None
    assert split(result["rows"]) == [(100.0, 73.49, 15000000.0), (0.0, 26.51, 0.0)]


def test_before_and_after_come_from_different_pages():
    result, _ = read(load("gujarat"))
    assert split(result["rows"]) == [(99.94, 74.93, 67408400.0), (0.06, 25.07, 39100.0)]
    assert result["post_page"] != result["page"]


def test_the_two_classes_add_to_a_hundred():
    for name in ("vectras-ad", "gujarat", "lumino"):
        rows = read(load(name))[0]["rows"]
        for key in ("pctPre", "pctPost"):
            assert sum(r[key] for r in rows) == pytest.approx(100, abs=0.05), name


def test_a_table_that_does_not_add_up_is_left_blank():
    pages = load("lumino")
    for page in pages.values():
        page["text"] = page["text"].replace("243,578,096", "143,578,096")
        page["tables"] = [
            [[(c or "").replace("243,578,096", "143,578,096") for c in row] for row in table]
            for table in page["tables"]
        ]
    result, reason = read(pages)
    assert result is None
    assert reason.startswith("shareholding_table")


def test_a_document_with_no_shareholding_table_says_so():
    assert read({"1": {"text": "Our promoters and the public.", "tables": []}}) == (
        None,
        "shareholding_table_not_in_document",
    )
