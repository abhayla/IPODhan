"""Anchor letters that read as ZERO investors, rebuilt from their ruled cells.

Real data: `fixtures/anchor-grid/cells.json` holds the cell texts read from two
NSE anchor letters that production refused with "only 0 investor rows could be
read" (row E-doc-blocked-per-cycle); each entry carries its source URL. The PDF
beside it is the Krishna Buildspace letter itself.
"""
import json
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import anchor_grid  # noqa: E402
import anchor_report_text as anchor  # noqa: E402
import ocr_pages  # noqa: E402

FIXTURES = os.path.join(HERE, "fixtures", "anchor-grid")
with open(os.path.join(FIXTURES, "cells.json"), encoding="utf-8") as handle:
    CELLS = json.load(handle)


def rows_of(name, table=0):
    return anchor_grid.table_rows(CELLS[name]["tables"][table], anchor.repair_numeric_cell)


def test_ujin_investor_table_gives_every_printed_row():
    assert rows_of("ujin-pharma")[:4] == [
        "# 1 | VINEY GROWTH FUND | 11,70,000 | 20.36% | 153 | 17,90,10,000",
        "# 2 | LEADING LIGHT FUND VCC-THE VINTAGE | 29,41,200 | 51.19% | 153 | 45,00,03,600",
        "# 3 | NECTA BLOOM VCC REGALFUND | 13,07,160 | 22.75% | 153 | 19,99,95,480",
        "#  | NEOMILE INDIA OPPORTUNITY FUND | 3,27,060 | 5.69% | 153 | 5,00,40,180",
    ]


def test_the_total_row_carries_no_investor_name():
    assert rows_of("krishna-buildspace")[-1].startswith("#  |  | 2,970,0")


def test_a_nil_sub_table_adds_no_row():
    assert rows_of("ujin-pharma", table=1) == []


def test_a_table_with_no_header_gives_nothing():
    body = CELLS["krishna-buildspace"]["tables"][0][1:]
    assert anchor_grid.table_rows(body, anchor.repair_numeric_cell) == []


def test_a_header_without_a_percent_column_gives_nothing():
    table = [row[:3] + row[4:] for row in CELLS["krishna-buildspace"]["tables"][0]]
    assert anchor_grid.table_rows(table, anchor.repair_numeric_cell) == []


def box(x, y, text, height=20):
    return [[[x, y], [x + 30, y], [x + 30, y + height], [x, y + height]], text, 1.0]


def test_fragments_of_one_line_read_left_to_right_despite_a_slight_tilt():
    found = [box(90, 9, "420"), box(10, 11, "57,"), box(50, 10, "45,")]
    assert [f[1] for f in anchor_grid.reading_order(found)] == ["57,", "45,", "420"]


def test_a_second_printed_line_follows_the_first():
    found = [box(10, 40, "FUND"), box(10, 10, "GROWTH")]
    assert [f[1] for f in anchor_grid.reading_order(found)] == ["GROWTH", "FUND"]


def test_rows_with_no_percentage_count_as_unreadable():
    assert not anchor.has_readable_row(["# 1 | FUND | 1,000 | | 539.00", "100% of the portion"])
    assert anchor.has_readable_row(["# 1 | FUND | 1,000 | 2.42% | 539.00"])


@pytest.mark.skipif(not ocr_pages.backend_available(), reason="no OCR backend")
def test_real_scanned_letter_is_read_end_to_end():
    pages = anchor.extract(os.path.join(FIXTURES, "krishna-buildspace-anchor.pdf"))
    rows = [line for page in pages for line in page.split("\n") if line.startswith("# ")]
    # Names exactly as the letter prints them, not just figures.
    assert [r.split(" | ")[1:4] for r in rows[:4]] == [
        ["VIKASA INDIA EIF I FUND- SHARE CLASS P", "1,102,860", "37.13%"],
        ["INNOVATIVE VISION FUND", "367,730", "12.38%"],
        ["ZEAL GLOBAL OPPORTUNITIES FUND", "1,102,860", "37.13%"],
        ["NECTA BLOOM VCC - NECTA BLOOM ONE", "396,550", "13.35%"],
    ]


def test_spaces_come_from_the_second_read_letters_from_the_first():
    assert anchor_grid.respace("VIKASAINDIA EIFI", "VIKASA INDIA EIF I") == "VIKASA INDIA EIF I"


def test_two_reads_that_differ_in_a_letter_confirm_nothing():
    assert anchor_grid.respace("VIKASAINDIAEIFI", "VIKASA INDIA EIF ") is None


def test_an_unconfirmed_name_refuses_the_table():
    table = CELLS["krishna-buildspace"]["tables"][0]
    assert anchor_grid.table_rows(table, anchor.repair_numeric_cell, lambda *_: None) is None


def test_a_row_with_an_unread_share_cell_is_kept_for_the_parser():
    table = [list(row) for row in CELLS["krishna-buildspace"]["tables"][0]]
    table[2][2] = ""
    lines = anchor_grid.table_rows(table, anchor.repair_numeric_cell)
    assert lines[1].split(" | ")[2:4] == ["", "12.38%"]

@pytest.mark.skipif(not ocr_pages.backend_available(), reason="no OCR backend")
def test_the_second_real_letter_prints_these_four_names():
    pages = anchor.extract(os.path.join(FIXTURES, "ujin-pharma-anchor.pdf"))
    rows = [line for page in pages for line in page.split("\n") if line.startswith("# ")]
    assert [r.split(" | ")[1] for r in rows[:4]] == [
        "VINEY GROWTH FUND",
        "LEADING LIGHT FUND VCC-THE VINTAGE",
        "NECTA BLOOM VCC - REGAL FUND",
        "NEOMILE INDIA OPPORTUNITY FUND",
    ]


def test_a_cell_border_does_not_join_two_printed_lines():
    pytest.importorskip("numpy")
    from PIL import Image, ImageDraw

    crop = Image.new("L", (300, 100), 255)
    draw = ImageDraw.Draw(crop)
    draw.line([(4, 0), (4, 99)], fill=0, width=2)
    draw.rectangle([40, 20, 200, 40], fill=0)
    draw.rectangle([40, 60, 250, 80], fill=0)
    assert len(anchor_grid.text_lines(crop)) == 2
