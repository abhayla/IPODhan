"""Position-based period figures (prototype, row E-DOC-pr4a3). Pages are word lists (x0, x1, top, bottom, text)."""
import extract_filing
import kpi_table as K
import kpi_table_layout as L


def words(line, x, top):
    out = []
    for part in line.split(" "):
        out.append((x, x + 5 * len(part), top, top + 10, part))
        x += 5 * len(part) + 3
    return out


def row(top, label, cells=(), at=(250, 340, 430)):
    out = words(label, 20, top) if label else []
    for x, cell in zip(at, cells):
        out += words(cell, x, top)
    return out


def page(i, *rows):
    ws = [w for r in rows for w in r]
    return {"i": i, "words": ws, "text": "\n".join(r.text for r in L.build_rows(ws))}


def kpi_page(i, *body):
    head = [row(20, "Key performance indicators"),
            row(40, "Particulars", ("March 31,", "March 31,", "March 31,")),
            row(52, "", ("2026", "2025", "2024"))]
    return page(i, *head, *body)


ROCE = [row(70, "Return on Capital", ("48.37%", "56.09%", "79.27%")), row(81, "Employed")]


def test_a_wrapped_label_is_joined_and_columns_take_the_header_above():
    reads = list(L.position_rows([kpi_page(0, *ROCE)]))
    assert [(k, p, v) for k, p, v, *_ in reads] == [
        ("roce", (2026, 3, 31), 48.37), ("roce", (2025, 3, 31), 56.09), ("roce", (2024, 3, 31), 79.27)]


def test_a_period_row_below_its_measure_column_is_read():
    p = page(0, row(20, "Return on Net Worth"), row(40, "Particulars", ("RoNW (%)", "Weight")),
             row(60, "For the financial year ended March 31, 2026", ("51.39", "3")))
    assert [(k, d, v) for k, d, v, *_ in L.position_rows([p])][0] == ("ronw", (2026, 3, 31), 51.39)


def test_two_places_that_agree_are_stored():
    rows, _ = L.period_rows([kpi_page(0, *ROCE), kpi_page(1, *ROCE)])
    assert [r["roce"] for r in rows] == [48.37, 56.09, 79.27]


def test_one_row_seen_by_both_readers_is_still_one_place():
    one = row(70, "Return on Equity (%)", ("48.37%", "56.09%", "79.27%"))
    rows, refused = L.period_rows([kpi_page(0, one)])
    assert rows == [] and {r[3] for r in refused} == {"printed_once"}


def test_places_that_differ_are_refused():
    other = [row(70, "Return on Capital", ("48.37%", "56.09%", "70.00%")), row(81, "Employed")]
    rows, refused = L.period_rows([kpi_page(0, *ROCE), kpi_page(1, *other)])
    assert [r["periodEnd"] for r in rows] == ["2026-03-31", "2025-03-31"]
    assert ("roce", (2024, 3, 31), None, "printed_values_differ") in refused


def test_another_company_between_heading_and_row_is_refused():
    body = [row(64, "Acme Holdings Limited"), row(78, "Return on Equity (%)", ("10.11%", "12.12%", "13.13%"))]
    assert list(L.position_rows([kpi_page(0, *body)])) == []


def test_an_insurance_cover_total_is_not_a_balance_sheet_total():
    p = page(0, row(20, "Insurance coverage against total assets, restated financial statements (Rs in lakhs)"),
             row(40, "Particulars", ("March 31,", "March 31,", "March 31,")), row(52, "", ("2026", "2025", "2024")),
             row(70, "Total Assets", ("565.21", "114.37", "5.33")))
    assert all(r[-1] for r in L.position_rows([p]))  # confirm-only


def test_money_outside_a_statement_confirms_but_never_decides():
    def table(i, title, value):
        return page(i, row(20, title + " (Rs in lakhs)"), row(40, "Particulars", ("March 31,", "March 31,", "March 31,")),
                    row(52, "", ("2026", "2025", "2024")), row(70, "Total Borrowings", (value, "114.37", "105.33")))

    ratio_page = table(1, "Ratio working", "565.21")
    assert L.period_rows([ratio_page, table(2, "Ratio working again", "565.21")])[0] == []
    rows, _ = L.period_rows([table(0, "Restated balance sheet", "565.21"), ratio_page])
    assert rows[0]["totalBorrowing"] == 5.65


def test_a_confirm_only_read_does_not_move_a_figure_to_its_basis():
    reads = [("totalAssets", (2026, 3, 31), 90.0, None, 1, 5, "a", True, False),
             ("totalAssets", (2026, 3, 31), 90.0, None, 2, 5, "a", True, False),
             ("totalAssets", (2026, 3, 31), 5.0, "standalone", 3, 5, "b", True, True),
             ("roe", (2026, 3, 31), 10.0, "consolidated", 4, 5, "c", False, False),
             ("roe", (2026, 3, 31), 10.0, "consolidated", 5, 5, "c", False, False),
             ("roe", (2025, 3, 31), 10.0, "standalone", 6, 5, "c", False, False)]
    rows, _ = K.period_rows([], reads=reads)
    assert rows[0]["totalAssets"] == 90.0 and rows[0]["roe"] == 10.0


class FakePage:
    def __init__(self, ws):
        self.ws = ws

    def extract_words(self):
        return [{"x0": a, "x1": b, "top": c, "bottom": d, "text": t} for a, b, c, d, t in self.ws]


def test_word_positions_are_kept_only_where_a_figure_can_be():
    p = kpi_page(0, *ROCE)
    assert L.page_words(FakePage(p["words"]), p["text"]) == p["words"]
    assert L.page_words(FakePage(p["words"]), "Our registered office since 2024") == []


def test_the_extractor_stores_what_the_position_reader_proves():
    pages = [kpi_page(0, *ROCE), kpi_page(1, *ROCE)]
    out = extract_filing.run([(p["i"], p["text"]) for p in pages], "RHP", "x.pdf",
                             words_by_page={p["i"]: p["words"] for p in pages})
    assert [r["roce"] for r in out["fields"]["period_figures"]["value"]] == [48.37, 56.09, 79.27]


def test_a_failing_position_reader_leaves_the_current_answer(monkeypatch, capsys):
    def broken(pages, text_reader=True):
        raise ValueError("bad geometry")

    monkeypatch.setattr(L, "period_rows", broken)
    assert L.figures([(0, "nothing")], {}) == ([], [])
    assert "bad geometry" in capsys.readouterr().err


def test_no_current_cell_is_lost_and_a_disagreement_is_blank_and_logged(capsys):
    current = [{"periodEnd": "2026-03-31", "isConsolidated": None,
                "cells": {"totalAssets": {}, "roe": {}}, "totalAssets": 10.0, "roe": 12.0}]
    pooled = [{"periodEnd": "2026-03-31", "isConsolidated": True,
               "cells": {"totalBorrowing": {}, "nav": {}}, "totalBorrowing": 99.0, "nav": 5.0}]
    out = L.merge(current, pooled, [])
    assert (out[0]["totalAssets"], out[0]["roe"], out[0]["nav"]) == (10.0, 12.0, 5.0)
    assert "totalBorrowing" not in out[0]["cells"]  # bigger than the assets the current reader has
    out = L.merge(current, pooled, [("roe", (2026, 3, 31), "consolidated", "printed_values_differ")])
    assert "roe" not in out[0] and out[0]["totalAssets"] == 10.0
    assert "roe 2026-03-31" in capsys.readouterr().err


def test_a_two_digit_year_after_a_month_heads_its_column():
    p = page(0, row(20, "Accounting ratios"),
             row(40, "Particulars", ("31st March, '26", "31st March, '25", "31st March, '24")),
             row(60, "Return on Net Worth (%)", ("26.65%", "40.63%", "25.91%")))
    assert [(k, d, v) for k, d, v, *_ in L.position_rows([p])] == [
        ("ronw", (2026, 3, 31), 26.65), ("ronw", (2025, 3, 31), 40.63), ("ronw", (2024, 3, 31), 25.91)]


def test_a_ratio_far_below_the_column_heading_still_takes_its_year():
    workings = [row(70 + 12 * i, "Working line number", ("1,000.00", "1,100.00", "1,200.00")) for i in range(36)]
    p = page(0, row(20, "Accounting ratios"), row(40, "Particulars", ("March 31,", "March 31,", "March 31,")),
             row(52, "", ("2026", "2025", "2024")), *workings,
             row(520, "Return on Net Worth (%)", ("26.65%", "40.63%", "25.91%")))
    assert [(d, v) for _k, d, v, *_ in L.position_rows([p])] == [
        ((2026, 3, 31), 26.65), ((2025, 3, 31), 40.63), ((2024, 3, 31), 25.91)]


def test_words_between_a_ratio_label_and_its_figures_do_not_hide_them():
    body = [row(70, "Debt to Equity in number", ("0.53", "0.51", "0.49"))]
    assert [v for *_k, v, _b, _i, _p, _t, _m, _s in L.position_rows([kpi_page(0, *body)])] == [0.53, 0.51, 0.49]


def test_a_change_row_is_still_no_ratio():
    body = [row(70, "Debt to Equity change over year", ("0.53", "0.51", "0.49"))]
    assert list(L.position_rows([kpi_page(0, *body)])) == []


def test_a_page_without_a_unit_confirms_in_the_documents_unit_but_never_decides():
    head = [row(40, "Particulars", ("March 31,", "March 31,", "March 31,")), row(52, "", ("2026", "2025", "2024"))]
    total = row(70, "Total Borrowings", ("565.21", "114.37", "105.33"))
    own = page(0, row(20, "Restated statement of assets and liabilities (Rs in lakhs)"), *head, total)
    bare = page(1, row(20, "Key performance indicators"), *head, total)
    rows, _ = L.period_rows([own, bare])
    assert [r["totalBorrowing"] for r in rows] == [5.65, 1.14, 1.05]
    assert L.period_rows([bare, dict(bare, i=2)])[0] == []


# E-ratio-reserves-read: column headings beside a June or September column.

def reads_of(p, metric="roce"):
    return {d: v for k, d, v, *_ in L.position_rows([p]) if k == metric}


def test_part_year_columns_grouped_before_the_full_years_are_read():
    at = (250, 340, 430, 520)
    p = page(0, row(20, "Key performance indicators"),
             row(40, "Particulars", ("June 30,", "June 30,", "March 31,", "March 31,"), at),
             row(52, "", ("2025", "2024", "2025", "2024"), at),
             row(70, "Return on Capital Employed (%)", ("8.90%", "6.10%", "32.70%", "20.70%"), at))
    assert reads_of(p) == {(2025, 6, 30): 8.9, (2024, 6, 30): 6.1, (2025, 3, 31): 32.7, (2024, 3, 31): 20.7}


def test_a_repeated_period_is_refused():
    p = page(0, row(20, "Key performance indicators"),
             row(40, "Particulars", ("March 31,", "June 30,", "March 31,")),
             row(52, "", ("2025", "2025", "2025")),
             row(70, "Return on Capital Employed (%)", ("8.90%", "6.10%", "32.70%")))
    assert reads_of(p) == {}


# Word positions of Hotel Polo Towers' RHP, page 240: the June quarter (6.05) stands before FY2026 (15.00).
HOTEL_POLO = [
    (77.7, 120.7, 73.8, 82.8, "Particulars"), (242.0, 252.0, 73.8, 82.8, "As"),
    (254.2, 261.8, 73.8, 82.8, "at"), (264.0, 278.5, 73.8, 82.8, "and"), (280.8, 292.4, 73.8, 82.8, "for"),
    (294.6, 306.5, 73.8, 82.8, "the"), (342.8, 352.8, 73.8, 82.8, "As"), (355.0, 362.6, 73.8, 82.8, "at"),
    (364.8, 379.3, 73.8, 82.8, "and"), (381.6, 393.2, 73.8, 82.8, "for"), (395.4, 407.3, 73.8, 82.8, "the"),
    (409.5, 426.6, 73.8, 82.8, "year"), (428.8, 451.7, 73.8, 82.8, "ended"),
    (454.0, 479.9, 73.8, 82.8, "March"), (482.2, 493.4, 73.8, 82.8, "31,"),
    (236.2, 256.2, 84.2, 93.2, "three"), (258.4, 287.1, 84.2, 93.2, "months"),
    (289.3, 312.2, 84.2, 93.2, "ended"), (335.9, 354.0, 87.8, 96.8, "2026"),
    (406.9, 424.9, 87.8, 96.8, "2025"), (480.1, 498.1, 87.8, 96.8, "2024"),
    (248.1, 266.7, 94.6, 103.6, "June"), (268.8, 280.2, 94.6, 103.6, "30,"),
    (282.4, 300.3, 94.6, 103.6, "2026"), (237.9, 242.4, 105.4, 114.4, "₹"),
    (244.7, 252.2, 105.4, 114.4, "in"), (254.4, 283.7, 105.4, 114.4, "million,"),
    (285.9, 310.4, 105.4, 114.4, "except"), (322.0, 326.5, 105.4, 114.4, "₹"),
    (328.9, 336.4, 105.4, 114.4, "in"), (338.6, 367.8, 105.4, 114.4, "million,"),
    (392.9, 397.4, 105.4, 114.4, "₹"), (399.8, 407.3, 105.4, 114.4, "in"),
    (409.5, 438.7, 105.4, 114.4, "million,"), (466.2, 470.7, 105.4, 114.4, "₹"),
    (473.0, 480.5, 105.4, 114.4, "in"), (482.7, 511.9, 105.4, 114.4, "million,"),
    (77.7, 102.2, 158.7, 167.7, "Return"), (104.4, 113.5, 158.7, 167.7, "on"),
    (115.8, 141.7, 158.7, 167.7, "Capital"), (144.0, 180.8, 158.7, 167.7, "Employed"),
    (183.3, 197.8, 158.0, 167.7, "(11)*"), (200.0, 213.4, 158.7, 167.7, "(%)"),
    (296.8, 312.6, 158.7, 167.7, "6.05"), (356.1, 376.4, 158.7, 167.7, "15.00"),
    (429.2, 449.5, 158.7, 167.7, "15.90"), (497.6, 517.9, 158.7, 167.7, "11.13"),
]


def test_bare_years_beside_a_stub_are_march_year_ends_and_the_quarter_stays_a_quarter():
    ws = HOTEL_POLO
    p = {"i": 0, "words": ws, "text": "\n".join(r.text for r in L.build_rows(ws))}
    assert reads_of(p) == {(2026, 6, 30): 6.05, (2026, 3, 31): 15.0, (2025, 3, 31): 15.9, (2024, 3, 31): 11.13}


def test_a_bare_year_under_a_six_month_heading_is_not_called_a_full_year():
    at = (250, 340, 430, 520)
    p = page(0, row(20, "Key performance indicators"),
             row(40, "Particulars", ("September 30,", "period ended", "March 31,", "March 31,"), at),
             row(52, "", ("2026", "2025", "2026", "2025"), at),
             row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%", "8.29%"), at))
    assert reads_of(p) == {(2026, 9, 30): 9.54, (2025, 9, 30): 7.11, (2026, 3, 31): 13.23, (2025, 3, 31): 8.29}


def test_a_heading_set_left_of_a_narrow_first_cell_still_dates_it():
    at = (400, 442, 487)
    p = page(0, row(20, "Key performance indicators"),
             row(40, "Particulars", ("Fiscal", "Fiscal"), (442, 487)),
             words("June 30, 2026", 355, 52) + words("2026", 442, 52) + words("2025", 487, 52),
             row(80, "Return on Capital Employed (%)", ("8.10%", "75.21%", "89.19%"), at))
    assert reads_of(p) == {(2026, 6, 30): 8.1, (2026, 3, 31): 75.21, (2025, 3, 31): 89.19}


def test_a_particulars_row_inside_the_heading_does_not_cut_it():
    at = (284, 362, 443)
    p = page(0, row(20, "Key performance indicators"),
             row(40, "", ("As at six month", "Fiscal", "Fiscal"), at),
             row(52, "Particulars Units"),
             row(64, "", ("September 30,", "2026", "2025"), at),
             row(76, "", ("2026",), (300,)),
             row(90, "Return on Capital Employed (%)", ("12.33%", "18.92%", "23.86%"), at))
    assert reads_of(p) == {(2026, 9, 30): 12.33, (2026, 3, 31): 18.92, (2025, 3, 31): 23.86}


# A heading over two quarter columns, narrower than both, dates only one of them (Opus review).

def test_a_bare_year_beside_a_narrow_quarter_heading_is_not_a_full_year():
    p = page(0, row(20, "Key performance indicators"),
             words("September 30,", 310, 40) + words("Fiscal", 485, 40),
             row(52, "Particulars", ("2025", "2024", "2025"), (290, 390, 490)),
             row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%"), (290, 390, 490)))
    assert reads_of(p) == {}


def test_two_quarter_columns_with_fiscal_printed_past_them_are_not_full_years():
    p = page(0, row(20, "Key performance indicators"),
             words("Three months ended", 200, 40) + words("Fiscal", 520, 40),
             words("June 30,", 230, 52),
             row(64, "Particulars", ("2025", "2024"), (250, 340)),
             row(80, "Return on Capital Employed (%)", ("9.54%", "7.11%"), (250, 340)))
    assert reads_of(p) == {}


def test_a_fiscal_year_ending_in_december_is_not_dated_march():
    p = page(0, row(20, "Key performance indicators"),
             words("Fiscal year ended", 285, 40), words("December 31,", 295, 52),
             row(64, "Particulars", ("2024", "2023"), (300, 400)),
             row(80, "Return on Capital Employed (%)", ("9.54%", "7.11%"), (300, 400)))
    assert reads_of(p) == {}


def test_the_same_year_beside_the_latest_quarter_is_the_full_year():
    at = (350, 404, 464, 519)
    p = page(0, row(20, "Key performance indicators"),
             row(40, "Particulars", ("Fiscal",), (445,)),
             words("Three months ended", 287, 52),
             words("June 30, 2026", 318, 64) + words("2026", 389, 64) + words("2025", 445, 64)
             + words("2024", 503, 64),
             row(80, "Return on Capital Employed (%)", ("14.29%", "46.23%", "58.04%", "80.93%"), at))
    assert reads_of(p) == {(2026, 6, 30): 14.29, (2026, 3, 31): 46.23, (2025, 3, 31): 58.04,
                           (2024, 3, 31): 80.93}


def test_a_short_month_name_is_still_a_quarter_heading():
    for month in ("Sep 30,", "Sept. 30,", "Jun 30,", "Dec 31,", "30 Sep", "As at Sep 30,"):
        for full in ("Fiscal", "As at March 31,"):
            p = page(0, row(20, "Key performance indicators"),
                     words(month, 320, 40) + words(full, 485, 40),
                     row(52, "Particulars", ("2025", "2024", "2025"), (290, 390, 490)),
                     row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%"), (290, 390, 490)))
            assert (2024, 3, 31) not in reads_of(p), (month, full)


def test_a_wide_march_heading_does_not_claim_last_years_quarter():
    for quarter, full in (("June 30,", "Fiscal year ended March 31,"), ("Sep 30,", "As at March 31,")):
        p = page(0, row(20, "Key performance indicators"),
                 words(quarter, 290, 40) + words(full, 430, 40),
                 row(52, "Particulars", ("2025", "2024", "2025"), (290, 390, 490)),
                 row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%"), (290, 390, 490)))
        assert reads_of(p) == {}, (quarter, full)
        near = page(0, row(20, "Key performance indicators"),
                    words(quarter, 290, 40) + words("Fiscal year ended March 31,", 380, 40),
                    row(52, "Particulars", ("2025", "2024", "2025"), (290, 350, 410)),
                    row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%"), (290, 350, 410)))
        assert (2024, 3, 31) not in reads_of(near), quarter


def test_an_earlier_full_year_beside_the_latest_quarter_is_refused_whatever_the_march_wording():
    for full in ("For the period ended March 31,", "For the twelve months ended March 31,", "As at March 31,"):
        for at in ((300, 360, 420), (290, 390, 490)):
            p = page(0, row(20, "Key performance indicators"),
                     words("June 30,", at[0] - 15, 40) + words(full, at[2] - 40, 40),
                     row(52, "Particulars", ("2025", "2024", "2025"), at),
                     row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%"), at))
            assert (2024, 3, 31) not in reads_of(p), (full, at)


def test_a_serial_number_stub_does_not_cut_the_heading():
    p = page(0, row(20, "Restated statement of assets and liabilities"),
             words("As at March", 345, 40) + words("As at March", 416, 40) + words("As at March", 490, 40),
             words("Particulars", 150, 54) + words("31, 2026", 345, 54) + words("31, 2025", 416, 54),
             words("No.", 54, 68), words("2024", 490, 82),
             row(104, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%"), (345, 416, 490)))
    assert reads_of(p) == {(2026, 3, 31): 9.54, (2025, 3, 31): 7.11, (2024, 3, 31): 13.23}


def test_bare_years_under_as_at_march_beside_a_june_column_are_balance_dates():
    p = page(0, row(20, "Key performance indicators"),
             words("As at June 30", 279, 40) + words("As at March 31", 435, 40),
             row(52, "Particulars", ("2025", "2025", "2024", "2023"), (298, 381, 456, 532)),
             row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%", "13.23%"), (298, 381, 456, 532)))
    assert reads_of(p) == {(2025, 6, 30): 1.0, (2025, 3, 31): 9.54, (2024, 3, 31): 7.11, (2023, 3, 31): 13.23}


def test_the_issuers_former_name_line_is_not_another_company():
    cover = page(0, row(20, "ALPS DIGITAL DEVICES LIMITED"))
    for name, read in (("ALPS DIGITAL DEVICES LIMITED", 9.54), ("Acme Exports LLP", None)):
        p = page(1, row(20, "Restated statement of assets and liabilities"), row(30, name),
                 row(41, "(Formerly known as Alps Distributors Private Limited)"),
                 row(52, "Particulars", ("March 31,", "March 31,", "March 31,")), row(64, "", ("2026", "2025", "2024")),
                 row(80, "Return on Capital Employed (%)", ("9.54%", "7.11%", "13.23%")))
        got = {d: v for _k, d, v, *_ in L.position_rows([cover, p])}
        assert got.get((2026, 3, 31)) == read, name


def test_the_comparative_quarter_takes_the_month_written_once():
    p = page(0, row(20, "Key performance indicators"),
             words("Quarter ended", 248, 40) + words("Fiscal", 419, 40),
             words("June 30,", 250, 52),
             row(64, "Particulars", ("2025", "2024", "2025", "2024", "2023"), (236, 298, 360, 422, 483)),
             row(80, "Return on Capital Employed (%)", ("1.00%", "2.00%", "9.54%", "7.11%", "13.23%"),
                 (236, 298, 360, 422, 483)))
    assert reads_of(p) == {(2025, 6, 30): 1.0, (2024, 6, 30): 2.0, (2025, 3, 31): 9.54,
                           (2024, 3, 31): 7.11, (2023, 3, 31): 13.23}


def test_a_year_left_of_a_narrow_first_column_still_dates_it():
    p = page(0, row(20, "Key performance indicators"),
             words("ended September 30,", 240, 40) + words("March 31,", 372, 40) + words("March 31,", 452, 40),
             words("2026", 245, 52) + words("2026", 375, 52) + words("2025", 455, 52),
             row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%"), (290, 380, 460)))
    assert reads_of(p)[(2026, 9, 30)] == 1.0


def test_a_six_months_line_continues_the_heading():
    p = page(0, row(20, "Key performance indicators"),
             words("For the Fiscal ended", 387, 40),
             words("six months", 312, 51),
             words("period ended", 307, 62), words("2026", 387, 68) + words("2025", 443, 68) + words("2024", 499, 68),
             words("September 30,", 312, 74), words("2026", 320, 85),
             row(100, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%", "13.23%"), (331, 387, 443, 499)))
    assert reads_of(p).get((2026, 3, 31)) == 9.54


def _named(line):
    return [k for k, rx, _m in K._LABELS if rx.match(L.tidy_label(line))]


def test_label_forms_filings_use_are_named():
    for line, key in (("Net Asset Value per Equity 39.77 34.60", "nav"),
                      ("Net Asset Value (“NAV”) per 7.19 7.73", "nav"),
                      ("NAV (in ₹)(10) 57.44 46.35", "nav"),
                      ("Total other equity 6,017.54 1,851.64", "reserves"),
                      ("d Other Equity 25 2,030.59 1,911.33", "reserves"),
                      ("Reserves and Surplus XI 5,902.76 4,875.84", "reserves"),
                      ("Return on Net-worth (%) 7.67% 26.19%", "ronw")):
        assert key in _named(line), line


def test_a_label_that_is_not_the_measure_stays_unnamed():
    for line in ("Net Asset Value per 10,000.00 shares held by others", "Change in other equity 10.00 20.00",
                 "Total equity 6,017.54 1,851.64"):
        assert _named(line) == [], line


def test_year_rows_under_a_march_heading_are_full_years():
    for head in ("Year ended March 31, RONW (%) Weight", "Fiscal/Period Ended RoNW (%) Weight"):
        p = page(0, row(20, "Return on Net Worth"), row(40, head), row(60, "2026", ("45.81%", "2")),
                 row(72, "2025", ("41.44%", "1")))
        assert [(k, d, v) for k, d, v, *_ in L.position_rows([p])] == [
            ("ronw", (2026, 3, 31), 45.81), ("ronw", (2025, 3, 31), 41.44)], head


def test_year_rows_without_a_march_heading_are_not_dated():
    p = page(0, row(20, "Return on Net Worth"), row(40, "Year RoNW (%) Weight"), row(60, "2026", ("45.81%", "2")))
    assert list(L.position_rows([p])) == []


def test_a_wrapped_part_year_label_is_not_read_as_a_year_row():
    p = page(0, row(20, "Return on Net Worth"), row(40, "Fiscal/Period Ended RoNW (%) Weight"),
             row(60, "Period ended September 30,"), row(71, "2026*", ("8.54%", "-")),
             row(84, "Period ended September 30,"), row(95, "2025*", ("7.12%", "-")),
             row(110, "2026", ("45.81%", "3")), row(122, "2025", ("41.44%", "2")))
    assert not [r for r in L.position_rows([p]) if r[2] in (8.54, 7.12) and r[1][1] == 3]


def test_a_wrapped_pre_bonus_label_is_not_the_nav():
    for name, below in (("Net Asset Value per Equity", ("share of Rs. 10", "(pre-bonus)")),
                        ("Net Asset Value per Equity", ("share (pre-bonus) of Rs. 10",)),
                        ("Net Asset Value (NAV) per", ("Equity Share of Rs. 10", "each", "(pre-bonus)")),
                        ("NAV (in Rs.)", ("Pre-bonus",)),
                        ("Net Asset Value (NAV) per", ("Equity Share of Rs. 10", "each (before", "bonus issue)")),
                        ("Net Asset Value (NAV) per", ("Equity Share (pre-", "bonus)")),
                        ("Net Asset Value (NAV) per", ("Equity Share each (prior to", "bonus issue)"))):
        rows = [row(70, name, ("39.77", "34.60", "30.10"))]
        rows += [row(81 + 11 * n, text) for n, text in enumerate(below)]
        assert not [r for r in L.position_rows([kpi_page(0, *rows)]) if r[0] == "nav"], below


def test_a_year_row_whose_part_period_wraps_below_is_not_a_full_year():
    for below in ("(Period ended September 30, 2026)", "(upto September 30)", "September 30"):
        p = page(0, row(20, "Return on Net Worth"), row(40, "Fiscal/Period Ended RoNW (%) Weight"),
                 row(60, "2026", ("8.54%", "-")), row(71, below), row(84, "2025", ("41.44%", "2")))
        assert (2026, 3, 31) not in [r[1] for r in L.position_rows([p])], below


def test_the_comparative_half_year_under_a_six_month_period_heading():
    p = page(0, row(20, "Key performance indicators"),
             words("For the six months period", 250, 40) + words("For the years ended March 31,", 412, 40),
             words("ended September 30,", 250, 52),
             words("2026", 286, 64) + words("2025", 347, 64) + words("2026", 408, 64) + words("2025", 469, 64),
             row(80, "Return on Capital Employed (%)", ("1.00%", "2.00%", "9.54%", "7.11%"), (290, 351, 412, 473)))
    assert reads_of(p).get((2025, 9, 30)) == 2.0


def test_a_date_set_left_of_the_first_figure_dates_its_column():
    p = page(0, row(20, "Key performance indicators"),
             words("June 30, 2025", 221, 40) + words("March 31, 2025", 370, 40),
             row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%"), (282, 390)))
    assert reads_of(p).get((2025, 6, 30)) == 1.0


def test_month_names_printed_with_spaced_letters_still_date_their_columns():
    at = (250, 380, 500)
    p = page(0, row(20, "Key performance indicators"),
             words("Septembe r 30, 2026", 220, 40) + words("Marc h 3 1 , 2 026", 350, 40)
             + words("Marc h 3 1, 2025", 480, 40),
             row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%"), at))
    got = reads_of(p)
    assert got.get((2026, 9, 30)) == 1.0 and got.get((2026, 3, 31)) == 9.54 and got.get((2025, 3, 31)) == 7.11


def test_a_column_number_heading_between_month_and_year_does_not_cut_the_dates():
    for stub in ("No. No.", "Ratio Note", "Sr. No."):
        p = page(0, row(20, "Key performance indicators"),
                 words("June 30,", 255, 40) + words("March 31,", 335, 40) + words("March 31,", 420, 40),
                 row(52, stub),
                 words("2026", 262, 64) + words("2026", 345, 64) + words("2025", 430, 64),
                 row(85, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%")))
        got = reads_of(p)
        assert got.get((2026, 6, 30)) == 1.0 and got.get((2025, 3, 31)) == 7.11, stub


def test_a_year_is_not_rejoined_beside_a_split_part_year_word():
    at = (250, 380, 500)
    for head in ("Ja n 31, 2 026", "De c 31, 2 026", "Nine m onths 2 026", "3 0/0 9/ 2 026"):
        p = page(0, row(20, "Key performance indicators"),
                 words(head, 220, 40) + words("March 31, 2025", 350, 40) + words("March 31, 2024", 480, 40),
                 row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%"), at))
        assert reads_of(p).get((2026, 3, 31)) is None, head


def test_a_spaced_year_alone_under_its_month_is_joined_only_under_a_whole_month():
    for month, want in (("March 31,", 9.54), ("De c 31,", None)):
        p = page(0, row(20, "Key performance indicators"),
                 words(month, 252, 40) + words("March 31,", 342, 40) + words("March 31,", 432, 40),
                 words("2 026", 262, 52) + words("2025", 352, 52) + words("2024", 442, 52),
                 row(70, "Return on Capital Employed (%)", ("9.54%", "7.11%", "6.00%")))
        assert reads_of(p).get((2026, 3, 31)) == want, month


def test_a_part_year_column_with_a_split_word_is_not_a_bare_full_year():
    for head in ("De c 31, 2026", "Nine m onths 2026", "M ay 31, 2026", "Se pt 30, 2026"):
        p = page(0, row(20, "Key performance indicators for fiscals"),
                 words(head, 220, 40) + words("March 31, 2 025", 350, 40) + words("March 31, 2024", 480, 40),
                 row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%"), (250, 380, 500)))
        assert reads_of(p).get((2026, 3, 31)) is None, head


def test_a_rejoined_heading_is_trusted_only_where_every_column_names_its_month():
    for head in ("9M FY 2026", "Nine mon ths 2026", "H1 FY 2026", "Q1 FY 2026", "Stub period 2026", "Fiscal 2026"):
        p = page(0, row(20, "Key performance indicators for fiscals"),
                 words(head, 220, 40) + words("March 31, 2 025", 350, 40) + words("March 31, 2024", 480, 40),
                 row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%"), (250, 380, 500)))
        assert reads_of(p).get((2026, 3, 31)) is None, head


def test_a_half_year_fiscal_heading_is_not_the_full_year():
    p = page(0, row(20, "Key performance indicators"),
             words("H1 FY 2027", 220, 40) + words("March 31, 2026", 350, 40) + words("March 31, 2025", 480, 40),
             row(70, "Return on Capital Employed (%)", ("1.00%", "9.54%", "7.11%"), (250, 380, 500)))
    assert reads_of(p).get((2027, 3, 31)) is None
