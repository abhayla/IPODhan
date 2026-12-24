"""E-split-digit-figures: padding spaces on top of a figure's digits split it in two, and the reader
took the second half as the figure (Ujin total assets "1 0,259.61" read as 259.61).

The character boxes are those pdfplumber returns for that filing (page 378).
"""
import json
from pathlib import Path

from pdf_text import _padding_spaces


def char(text, x0, x1, top=100.0, font="Calibri"):
    return {"text": text, "x0": x0, "x1": x1, "top": top, "fontname": font, "size": 8.0}


def figure(text, x0, width=3.7):
    return [char(t, x0 + i * width, x0 + (i + 1) * width) for i, t in enumerate(text)]


def test_a_space_on_top_of_a_digit_that_touches_the_next_is_padding():
    chars = figure("1", 334.1) + [char(" ", 334.8, 336.6)] + figure("0,259.61", 337.9)
    assert _padding_spaces(chars) == {(334.8, 100.0)}


def test_a_space_between_two_columns_stays():
    chars = figure("12", 330.0) + [char(" ", 345.0, 346.8)] + figure("34", 380.0)
    assert _padding_spaces(chars) == set()


def test_a_space_on_the_last_digit_of_a_column_stays_when_the_next_column_is_apart():
    chars = figure("12", 330.0) + [char(" ", 334.5, 336.3)] + figure("34", 339.4)
    assert _padding_spaces(chars) == set()


def test_two_columns_one_point_apart_stay_apart():
    # Social Worth page 150: 64 shareholders, then 321,914,... shares. The space lies on the "3".
    chars = figure("64", 125.9, 4.5) + [char(" ", 134.9, 137.2)] + figure("321,914", 136.0, 4.5)
    assert _padding_spaces(chars) == set()


def test_a_glyph_on_another_line_does_not_count():
    chars = figure("1", 334.1) + figure("0", 337.9) + [char(" ", 334.8, 336.6, top=112.0)]
    assert _padding_spaces(chars) == set()


def test_a_space_where_one_text_is_printed_over_another_stays():
    # Studds page 165: a chart label "5,85,072" (Calibri, top 119.2) lies over the axis label
    # "6,00,000" (Tahoma, top 120.1). Touching glyphs of two printings are not one figure.
    def at(text, x0, x1, top, font):
        return char(text, x0, x1, top=top, font=font)

    chars = [at("7", 475.6, 479.4, 119.2, "Calibri"), at("2", 479.4, 483.3, 119.2, "Calibri"),
             at("6", 481.1, 485.4, 120.1, "Tahoma"), at(" ", 483.3, 485.0, 119.2, "Calibri"),
             at(",", 485.4, 487.8, 120.1, "Tahoma"), at("0", 487.8, 492.2, 120.1, "Tahoma")]
    assert _padding_spaces(chars) == set()


def test_a_space_between_a_list_number_and_its_words_stays():
    # Monomark risk factors: without the space "34. Our Company" stopped being item 34, and the
    # list of 84 risks came out as 33. Only a figure is mended; words are never joined.
    chars = figure("34.", 70.0) + [char(" ", 80.0, 83.0)] + figure("Our", 81.3)
    assert _padding_spaces(chars) == set()


def test_the_ujin_total_assets_line_reads_whole():
    # The filing's own character boxes: without the fix the line reads "1 0,259.61".
    fixture = Path(__file__).resolve().parents[1] / "tests/fixtures/extractor"
    chars = json.loads((fixture / "ujin-pharma-split-total-assets-chars.json").read_text())
    padding = _padding_spaces(chars)
    kept = [c for c in chars if not (c["text"] == " " and (c["x0"], c["top"]) in padding)]
    line = "".join(c["text"] for c in sorted(kept, key=lambda c: c["x0"]) if c["text"] != " ")
    assert padding and line.startswith("Totalassets10,259.61")
    spaces = [c["x0"] for c in kept if c["text"] == " "]
    one, zero = [c for c in kept if c["text"] in "10" and c["x0"] > 300][:2]
    assert not [x for x in spaces if one["x0"] < x <= zero["x0"]]


def test_a_date_and_a_price_in_two_columns_stay_apart():
    # Sillverton page 443: "October 5, 2026" and "142.00" are 0.45 points apart, with a bold
    # space between them. Genuine splits in the filings are 0.30 points at most.
    chars = figure("2026", 100.0, 4.5) + [char(" ", 118.0, 120.8)] + figure("142.00", 118.45, 4.5)
    assert _padding_spaces(chars) == set()
