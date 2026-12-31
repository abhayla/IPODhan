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


# A grid read that ran out of time proved nothing either way: it must not look like figures that do not add up.


def test_a_grid_read_out_of_time_on_the_figures_is_reported_as_timed_out(monkeypatch):
    import anchor_grid
    monkeypatch.setattr(anchor_grid, "read_tables", lambda *a, **k: None)
    with pytest.raises(TimeoutError):
        anchor_grid.rebuild([(0, None, 1)], None, None, None, 0.0, 0.0)


def test_a_finished_grid_read_that_does_not_add_up_is_not_a_time_out(monkeypatch):
    import anchor_grid
    monkeypatch.setattr(anchor_grid, "read_tables", lambda *a, **k: [])
    assert anchor_grid.rebuild([(0, None, 1)], None, None, None, float("inf"), float("inf")) is None


@pytest.mark.parametrize("deadline,timed_out", [(0.0, True), (float("inf"), False)])
def test_an_unconfirmed_name_is_a_time_out_only_after_the_deadline(monkeypatch, deadline, timed_out):
    import anchor_grid
    cells = [["x"]]
    monkeypatch.setattr(anchor_grid, "read_tables", lambda *a, **k: [([0, 1], [0, 1], cells)])
    monkeypatch.setattr(anchor_grid, "header_of", lambda *a, **k: (0, {}))
    monkeypatch.setattr(anchor_grid, "mismatch", lambda *a, **k: None)
    monkeypatch.setattr(anchor_grid, "cell_boxes", lambda *a, **k: [[(0, 0, 1, 1)]])
    calls = []

    def table_rows(_cells, _repair, name_of=None, carried=None):
        if name_of is None:
            return ["# 1 | A"]
        calls.append(name_of)
        return None if len(calls) > 1 else ["# 1 | A"]

    monkeypatch.setattr(anchor_grid, "table_rows", table_rows)
    image = type("Image", (), {"load": lambda self: None})()
    run = lambda: anchor_grid.rebuild([(0, image, 1)], None, None, lambda _i: (image, 1), float("inf"), deadline)
    if timed_out:
        with pytest.raises(TimeoutError):
            run()
    else:
        assert run() is None


def test_a_timed_out_read_prints_timed_out_and_no_pages(monkeypatch, capsys):
    def slow(*_a, **_k):
        raise TimeoutError("ruled tables: out of time")

    monkeypatch.setattr(reader, "extract", slow)
    monkeypatch.setattr(reader.box_lock, "acquire", lambda *_a: True)
    monkeypatch.setattr(sys, "argv", ["anchor_report_text.py", "letter.pdf"])
    import memory_guard
    monkeypatch.setattr(memory_guard, "install_memory_ceiling", lambda: None)
    reader.main()
    out = json.loads(capsys.readouterr().out.strip().split("\n")[-1])
    assert out == {"timed_out": True, "cause": "ruled tables: out of time"}


# The start (or end) of a name printed outside its own cell: the cell no longer holds the whole name.


def _word(x, top, text):
    return {"x0": x, "x1": x + 20, "top": top, "bottom": top + 8, "text": text}


# Columns: serial 10-40, name 40-200, shares 200-260. One investor in the cell 40..70; a loose line at 20..40 or 70..90.
NAME_CELL = (40, 40, 200, 70)


def unmarked(extra_words, extra_cells=(), **marks):
    words = [_word(12, 50, "3."), _word(60, 50, "PTE"), _word(210, 50, "100")] + list(extra_words)
    rows = dict({"whole_names": [True], "name_cells": [NAME_CELL]}, **marks)
    cells = [[NAME_CELL] + list(extra_cells)]
    return reader.unmark_incomplete_names([rows], [words], cells)[0]["whole_names"]


def test_a_name_wholly_in_its_cell_stays_whole():
    header = [_word(60, 25, "Name"), _word(210, 25, "Shares")]
    assert unmarked(header, [(40, 20, 200, 40)]) == [True]


@pytest.mark.parametrize("word, cell", [
    (_word(60, 25, "STANLEY"), (40, 20, 200, 40)),
    (_word(60, 75, "FUND"), (40, 70, 200, 90)),
], ids=["first line ruled off above", "last line ruled off below"])
def test_a_line_ruled_off_from_its_name_withdraws_whole(word, cell):
    assert unmarked([word], [cell]) == [False]


def test_a_first_line_in_the_serial_column_withdraws_whole():
    assert unmarked([_word(14, 42, "MORGAN")]) == [False]


def test_a_serial_number_beside_the_name_is_not_part_of_it():
    assert unmarked([_word(14, 42, "(ii)"), _word(14, 60, "12.")]) == [True]


def test_a_line_already_joined_across_a_page_break_does_not_withdraw_whole():
    assert unmarked([_word(60, 25, "STANLEY")], [(40, 20, 200, 40)], joined_above=(0,)) == [True]
    assert unmarked([_word(60, 75, "FUND")], [(40, 70, 200, 90)], joined_below=(0,)) == [True]
