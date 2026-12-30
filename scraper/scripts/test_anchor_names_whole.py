"""A name in a ruled anchor table is read from its own cell, whole (E-anchor-names-cut).

The fixtures hold the words and ruled cell boxes of real NSE anchor letters. The `.pages.json` files beside them
are what the reader prints for those letters, and the TypeScript save path is tested on the same files.
"""

import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import anchor_report_text as reader

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures", "anchor", "ruled")
LETTERS = ["carlsberg-india", "social-worth", "milestone-gears", "swara-baby", "travelstack", "atomberg",
           "kanohar", "tempsens", "rentomojo"]


def load(name, suffix=".json"):
    with open(os.path.join(FIXTURES, name + suffix), encoding="utf-8") as handle:
        return json.load(handle)


class Page:
    """Just what the reader asks a pdfplumber page for."""

    width, height, edges = 595.0, 842.0, []

    def __init__(self, stored, images=()):
        self.words = [dict(zip(("x0", "top", "x1", "bottom", "text"), w)) for w in stored["words"]]
        self.cells = [tuple(c) for c in stored["cells"]]
        self.images = list(images)

    def extract_words(self, **_):
        return self.words

    def find_tables(self, _settings=None):
        return [type("Table", (), {"cells": self.cells})()]

    def close(self):
        pass


def extract(monkeypatch, name, images=()):
    pages = [Page(p, images) for p in load(name)["pages"]]
    pdf = type("Pdf", (), {"pages": pages, "__enter__": lambda s: s, "__exit__": lambda *a: False})()
    monkeypatch.setattr(reader.pdfplumber, "open", lambda _path: pdf)
    monkeypatch.setattr(reader, "without_padding_spaces", lambda page: page)
    return reader.extract("letter.pdf", ocr=False)


def names_by_serial(texts):
    rows = [line[2:].split(" | ") for text in texts for line in text.split("\n") if line.startswith("# ")]
    out = {}
    for fields in rows:
        if fields[0].rstrip("=").strip().isdigit() and fields[0].endswith("="):
            out.setdefault(int(fields[0].rstrip("=")), fields[1])
    return out


@pytest.mark.parametrize("name", LETTERS)
def test_the_reader_prints_the_committed_page_texts(monkeypatch, name):
    assert extract(monkeypatch, name) == load(name, ".pages.json")


@pytest.mark.parametrize("name, serial, whole", [
    ("carlsberg-india", 38, "SCHRODER INTERNATIONAL SELECTION FUND GLOBAL EMERGING MARKETS SMALLER COMPANIES"),
    ("carlsberg-india", 23,
     "TEMPLETON GLOBAL INVESTMENT TRUST - TEMPLETONEMERGING MARKETS SMALL CAP FUND"),
    ("social-worth", 2, "WHITEOAK CAPITAL BANKING & FINANCIAL SERVICES FUND"),
    ("social-worth", 3, "WHITEOAK CAPITAL MID CAP FUND"),
    ("social-worth", 31, "SANSHI FUND-I"),
    ("milestone-gears", 4, "AXIS MAX LIFE INSURANCE LIMITED"),
    ("milestone-gears", 8,
     "AXIS MAX LIFE INSURANCE LIMITED A/C - ULIF00525/11/05PENSGROWTH104 - PENSION GROWTH FUND"),
    ("swara-baby", 5, "BAJAJ FINSERV LARGE & MID CAP FUND"),
    ("swara-baby", 10, "THE WEALTH COMPANY MUTUAL FUND - THE WEALTH COMPANY SMALLCAP FUND"),
    ("kanohar", 26, "AXIS MAX LIFE INSURANCE LIMITED A/C UMFPH - HIGH GROWTH PENSION FUND"),
])
def test_a_wrapped_name_is_whole(monkeypatch, name, serial, whole):
    assert names_by_serial(extract(monkeypatch, name))[serial] == whole


def test_a_scanned_page_gives_no_name_as_whole(monkeypatch):
    scan = [{"width": 595.0, "height": 842.0}]
    assert names_by_serial(extract(monkeypatch, "social-worth", images=scan)) == {}


def test_a_cell_that_holds_two_rows_proves_neither_name():
    words = [{"x0": x, "x1": x + 20, "top": top, "bottom": top + 8, "text": t}
             for x, top, t in [(10, 10, "1"), (60, 10, "ALPHA"), (10, 30, "2"), (60, 30, "BETA")]]
    rows = {"name_band": (40, 200), "centres": [14, 34], "serials": ["1", "2"], "names": ["ALPHA", "BETA"]}
    out = reader.apply_cell_names(rows, words, [(40, 0, 200, 60)])
    assert out["whole_names"] == [False, False]


@pytest.mark.parametrize("name, investors", [("tempsens", 29), ("rentomojo", 40)])
def test_a_serial_printed_off_the_row_centre_still_reads_the_cell(monkeypatch, name, investors):
    rows = [line[2:].split(" | ") for text in extract(monkeypatch, name) for line in text.split("\n")
            if line.startswith("# ") and "%" in line]
    whole = [r for r in rows if r[0].endswith("=")]
    assert len(whole) >= investors
    assert [r[1] for r in rows if not r[0].endswith("=") and r[1].isupper()] == []


def test_added_lines_only_supply_a_cell_where_none_is_drawn():
    drawn, inside_it, open_row = (40, 100, 200, 160), (40, 100, 200, 130), (40, 60, 200, 100)

    class Ruled(Page):
        edges = [{"orientation": "v", "top": 60, "height": 100}]

        def find_tables(self, settings=None):
            cells = [drawn] if settings is None else [inside_it, open_row]
            return [type("Table", (), {"cells": cells})()]

    assert reader.ruled_cells(Ruled({"words": [], "cells": []})) == [drawn, open_row]


def test_a_box_far_wider_than_the_name_column_is_not_a_name_cell():
    words = [dict(zip(("x0", "top", "x1", "bottom", "text"), w))
             for w in [(45, 20, 80, 28, "ALPHA"), (400, 40, 440, 48, "FOOTER")]]
    rows = {"name_band": (40, 200), "centres": [24], "serials": ["1"], "names": ["ALPHA"]}
    out = reader.apply_cell_names(rows, words, [(26, 0, 586, 200)])
    assert out["whole_names"] == [False]



def test_each_grid_row_serial_ends_in_the_grid_mark_and_other_lines_stay():
    text = "Total allocation\n# 1 | Alpha Fund | 10\n#  |  | 10"
    assert reader.mark_grid_rows(text) == "Total allocation\n# 1+ | Alpha Fund | 10\n# + |  | 10"
