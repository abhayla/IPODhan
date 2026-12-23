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
