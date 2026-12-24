"""E-split-digit-figures: padding spaces on top of a figure's digits split it in two, and the reader
took the second half as the figure (Ujin total assets "1 0,259.61" read as 259.61).

The character boxes are those pdfplumber returns for that filing (page 378).
"""
from pdf_text import _padding_spaces


def char(text, x0, x1, top=100.0):
    return {"text": text, "x0": x0, "x1": x1, "top": top}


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
