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


def test_spaces_come_from_the_printed_gaps_and_a_lone_letter_keeps_its_place():
    words = ["VIKASA", "INDIA", "EIF", "", "FUND"]
    assert anchor_grid.spaced_as_printed("VIKASAINDIAEIFIFUND", words) == "VIKASA INDIA EIF I FUND"


def test_a_misread_word_keeps_the_spaces_both_reads_agree_on():
    assert anchor_grid.spaced_as_printed("FUND II", ["FUND", "H"]) == "FUND II"
    assert anchor_grid.spaced_as_printed("FUNDII", ["FUND", "H"]) is None


def test_a_gap_too_narrow_to_cut_counts_when_both_reads_leave_a_space():
    words = ["ALTIVA", "LONG-SHORT FUND"]
    assert anchor_grid.spaced_as_printed("ALTIVA LONG-SHORT FUND", words) == "ALTIVA LONG-SHORT FUND"


@pytest.mark.parametrize("thin,words", [(True, 1), (False, 2)])
def test_the_margin_beside_a_thin_letter_is_not_a_space(thin, words):
    pytest.importorskip("numpy")
    from PIL import Image, ImageDraw

    line = Image.new("L", (200, 60), 255)
    draw = ImageDraw.Draw(line)
    first = 4 if thin else 20
    draw.rectangle([20, 10, 20 + first - 1, 49], fill=0)     # 40 px tall
    draw.rectangle([20 + first + 15, 10, 20 + first + 34, 49], fill=0)  # 15 px gap
    assert len(anchor_grid.printed_words(line)) == words


@pytest.mark.parametrize("part", ["VINEY GROWTH FUN", "INEY GROWTH FUND"])
def test_a_read_that_lost_a_letter_confirms_nothing(part):
    assert not anchor_grid.confirms_part(part, "VINEY GROWTH FUND")


def test_whole_words_of_the_cell_read_confirm_one_line():
    assert anchor_grid.confirms_part("GROWTHFUND", "VINEY GROWTH FUND")


def test_a_name_left_on_a_row_without_figures_refuses_the_letter():
    table = [list(row) for row in CELLS["krishna-buildspace"]["tables"][0]]
    table.append(["", "OPPORTUNITIES FUND", "", "", "", ""][:len(table[0])])
    assert anchor_grid.table_rows(table, anchor.repair_numeric_cell) is None


@pytest.mark.parametrize("ink,found", [(None, False), (225, True)])
def test_rows_are_cut_only_where_the_page_draws_a_line(ink, found):
    pytest.importorskip("cv2")
    from PIL import Image, ImageDraw

    page = Image.new("L", (400, 200), 250)
    if ink:
        ImageDraw.Draw(page).line([(0, 100), (399, 100)], fill=ink, width=2)
    cut = anchor_grid.pale_rule(page, [0, 400], 90, 110, 1)
    assert (cut is not None and abs(cut - 100) <= 2) is found


@pytest.mark.parametrize("label,cut", [("TOTAL", 30.0), ("OPPORTUNITIES FUND", None)])
def test_only_the_printed_total_is_cut_off_without_a_line(monkeypatch, label, cut):
    from PIL import Image

    monkeypatch.setattr(anchor_grid, "read_value", lambda *_: label)
    page = Image.new("L", (100, 60), 255)
    assert anchor_grid.total_line_cut(page, (50, 0, 90, 60), 28, 32, None, 0, 1) == cut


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


with open(os.path.join(FIXTURES, "lines.json"), encoding="utf-8") as handle:
    LINES = json.load(handle)


@pytest.mark.parametrize("letter", sorted(LINES))
def test_a_real_letter_adds_up_to_its_own_total(letter):
    assert anchor_grid.mismatch(LINES[letter]["lines"]) is None


@pytest.mark.parametrize("letter,investors,shares", [
    ("appl-containers", 8, "11,23,500"),
    ("anjali-labtech", 35, "61,22,447"),
    ("sagar-defence", 70, "15,39,05,452"),
])
def test_real_letters_give_every_investor(letter, investors, shares):
    rows = [line[2:].split(" | ") for line in LINES[letter]["lines"]]
    total = next(i for i, r in enumerate(rows) if not r[0].strip() and not r[1].strip())
    assert total == investors and rows[total][2] == shares


def changed(index, column, value):
    lines = list(LINES["appl-containers"]["lines"])
    fields = lines[index][2:].split(" | ")
    fields[column] = value
    lines[index] = "# " + " | ".join(fields)
    return lines


@pytest.mark.parametrize("lines", [
    LINES["appl-containers"]["lines"][1:],                  # first investor lost
    LINES["appl-containers"]["lines"][:3] + LINES["appl-containers"]["lines"][4:],
    LINES["appl-containers"]["lines"][:-1],                 # no total row
    changed(1, 2, "1,83,169"),                              # one share misread
    changed(1, 3, "16.80%"),                                # one percentage misread
    changed(1, 5, "15,00,14,000"),                          # one amount misread
    changed(1, 1, ""),                                      # one name missing
])
def test_anything_that_does_not_add_up_is_refused(lines):
    assert not anchor_grid.verified(lines)


def test_a_total_unlike_the_stated_allocation_is_refused():
    lines = LINES["appl-containers"]["lines"]
    assert anchor_grid.verified(lines, "allocation of 11,23,500 Equity Shares")
    assert not anchor_grid.verified(lines, "allocation of 12,23,500 Equity Shares")


def test_no_name_is_read_after_the_deadline():
    pytest.importorskip("numpy")
    from PIL import Image, ImageDraw

    crop = Image.new("L", (300, 60), 255)
    ImageDraw.Draw(crop).rectangle([20, 20, 200, 40], fill=0)
    assert anchor_grid.read_name(crop, None, "FUND", deadline=0) is None


def test_the_amount_header_that_also_says_price_is_the_amount_column():
    header = [["S. No.", "Name of the Anchor Investor", "No. of Equity Shares allocated",
               "No. of Equity Shares Allocated as a % of Anchor Investor Portion",
               "Bid Price / Anchor Investor Allocation Price",
               "Total Amount Allocated at the Anchor Investor Allocation Price"]]
    assert anchor_grid.column_roles(header) == {
        "name": 1, "shares": 2, "percent": 3, "price": 4, "amount": 5}


@pytest.mark.parametrize("text,two", [
    ("37,098 61,22,447", True),
    ("No. of Equity Shares Allocated 92,765", True),
    ("92,765", False),
    ("ICICI PRUDENTIAL LIFE CYCLE FUND 2036", False),
])
def test_a_cell_holding_two_rows_is_noticed(text, two):
    assert anchor_grid.holds_two_rows(text) is two


def test_a_mark_down_a_name_column_is_not_a_column_rule():
    pytest.importorskip("numpy")
    from PIL import Image, ImageDraw

    page = Image.new("L", (400, 200), 255)
    draw = ImageDraw.Draw(page)
    for top in (20, 70, 120, 170):
        for x in range(40, 300, 16):
            draw.rectangle([x, top, x + 9, top + 20], fill=0)
    assert anchor_grid.cuts_column(page, [0, 50, 100, 150, 200], 0, 100, 400, 1)
    assert not anchor_grid.cuts_column(page, [0, 50, 100, 150, 200], 0, 320, 400, 1)


@pytest.mark.skipif(not ocr_pages.backend_available(), reason="no OCR backend")
@pytest.mark.parametrize("letter", ["anjali-labtech", "appl-containers"])
def test_a_scanned_letter_keeps_every_name_whole(letter):
    pages = anchor.extract(os.path.join(FIXTURES, letter + "-anchor.pdf"))
    rows = [line for page in pages for line in page.split("\n") if line.startswith("# ")]
    want = [line.split(" | ")[1:4] for line in LINES[letter]["lines"]]
    assert [r.split(" | ")[1:4] for r in rows] == want


@pytest.mark.parametrize("exact,words,printed", [
    # Line reads and word reads taken from the Sagar Defence and Anjali Labtech letters.
    ("SUBHKAM VENTURES (I) PRIVATE", ["SUBHKAM", "VENTURES", "()", "PRIVATE"],
     "SUBHKAM VENTURES (I) PRIVATE"),
    ("INVESTMENTS L.L.C.- (WANDA)", ["INVESTMENTS", "L.L.C.", "", "(WANDA)"],
     "INVESTMENTS L.L.C. - (WANDA)"),
    ("(SINGAPORE) PTE-ODI)", ["(SINGAPORE)", "PTE-ODI", ""], "(SINGAPORE) PTE-ODI)"),
    # The letter does print this full stop apart, so it stays apart.
    ("OPPORTUNITIES.", ["OPPORTUNITIES", ""], "OPPORTUNITIES ."),
])
def test_a_printed_gap_never_lands_inside_a_bracket(exact, words, printed):
    assert anchor_grid.spaced_as_printed(exact, words) == printed


# Real crops and the real letter of two NSE anchor reports that read as no
# investors on 26 Dec (row E-anchor-scanned-reports). Sources:
# https://nsearchives.nseindia.com/content/ipo/ANCHOR_TRANSLINE.zip and
# https://nsearchives.nseindia.com/content/ipo/ANCHOR_OSWALCABLE.zip
def fixture_image(name):
    from PIL import Image

    return Image.open(os.path.join(FIXTURES, name))


def test_a_leftover_of_a_tilted_cell_border_does_not_merge_the_crop_into_one_line():
    pytest.importorskip("cv2")
    header = fixture_image("transline-name-header.png")
    spans = anchor_grid.line_spans(header)
    assert len(spans) == 1
    assert spans[0][1] - spans[0][0] < header.height / 3


def test_a_gap_before_a_dash_letter_stays_before_the_dash():
    words = ["TIGER", "STRATEGIES", "FUND", "-I"]
    assert anchor_grid.spaced_as_printed("TIGER STRATEGIES FUND -I", words) == "TIGER STRATEGIES FUND -I"


@pytest.mark.skipif(not ocr_pages.backend_available(), reason="no OCR backend")
def test_a_name_both_renders_read_alike_is_kept_when_one_word_reads_wrong():
    engine = ocr_pages._rapidocr_engine()
    import anchor_cell_reader

    name = anchor_grid.agreed_name(fixture_image("oswal-name-row7-400dpi.png"),
                                   fixture_image("oswal-name-row7-300dpi.png"),
                                   anchor_cell_reader.cell_reader(engine))
    assert name == "Nuvama Crossover Opportunities Fund Series IIIB Collection Account"


@pytest.mark.skipif(not ocr_pages.backend_available(), reason="no OCR backend")
def test_a_scanned_letter_on_a_shaded_header_gives_every_investor():
    pages = anchor.extract(os.path.join(FIXTURES, "oswal-cables-anchor.pdf"))
    rows = [line.split(" | ") for line in pages[0].split("\n") if line.startswith("# ")]
    assert [r[1] for r in rows[:8]] == [
        "Aditya Birla Sun Life Mutual Fund-Aditya Birla Sun Life Small Cap Fund",
        "Bandhan Large & Mid Cap Fund",
        "Carnelian Private Growth and Innovation Fund 2 Investment Account",
        "Carnelian Private Growth and Innovation Fund Investment Account",
        "VQ Fastercap Fund II",
        "Malabar Midcap Fund",
        "Nuvama Crossover Opportunities Fund Series IIIB Collection Account",
        "Gagandeep Credit Capital Private Limited",
    ]
    assert rows[8][2] == "1,23,11,365"


def crop_with_a_letter_at_the_edge():
    """A printed line whose first letter, a thin "I", touches the crop's left side."""
    from PIL import Image, ImageDraw

    crop = Image.new("L", (300, 90), 255)
    draw = ImageDraw.Draw(crop)
    draw.rectangle([0, 30, 3, 60], fill=0)
    for x in range(10, 280, 30):
        draw.rectangle([x, 30, x + 18, 60], fill=0)
    return crop


def test_a_thin_letter_at_the_crop_edge_is_never_erased():
    pytest.importorskip("cv2")
    (line,) = anchor_grid.text_lines(crop_with_a_letter_at_the_edge())
    assert line.getpixel((1, line.height // 2)) == 0


# A dark bar over a name's first line is painted out as if it were a ruling: the rest must not read as the name.


def _cell_image(bar_top, bar_bottom):
    np = pytest.importorskip("numpy")
    from PIL import Image

    pixels = np.full((200, 300), 255, dtype=np.uint8)
    pixels[bar_top:bar_bottom] = 40
    return Image.fromarray(pixels)


def test_a_thick_dark_band_covers_a_cell_and_a_ruling_does_not():
    assert anchor_grid.covered(_cell_image(50, 90), 4.0)
    assert not anchor_grid.covered(_cell_image(50, 58), 4.0)


@pytest.mark.parametrize("above, hidden", [(["", ""], True), (["2.", "ALPHA"], False)],
                         ids=["a bar read as rulings", "a shaded row that holds text"])
def test_an_empty_dark_row_over_a_name_hides_part_of_it(above, hidden):
    boxes = [[(0, 0, 150, 100), (150, 0, 300, 100)], [(0, 110, 150, 200), (150, 110, 300, 200)]]
    cells = [above, ["3.", "BETA"]]
    assert anchor_grid.under_cover(_cell_image(60, 100), boxes, cells, 1, 1, 4.0) is hidden
