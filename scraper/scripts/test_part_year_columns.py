"""A half-year or part-year column is never read as a full year (row E-hrs-halfyear-filed-as-full-year)."""
import kpi_table
import kpi_table_layout

# HRS Aluglaze RHP, PDF page 131 (lines as the text layer gives them).
HRS = """Particulars HY 2025-26* FY 2024-25 FY 2023-24 FY 2022-23
RoE (%) (7) 20.28 34.24 19.71 18.92
Debt To Equity Ratio(8) 1.67 1.92 2.45 2.19
RoCE (%)(9) 11.52 15.97 10.58 6.88"""


def _rows(table, after="The KPIs above are restated."):
    # The same table printed twice: the reader keeps a figure only when two places state it.
    pages = [(1, "Restated KPIs of our Company 2025\n" + table), (2, after + "\n" + table)]
    rows, _refused = kpi_table.period_rows(pages)
    return {r["periodEnd"]: r for r in rows}


def test_hrs_half_year_column_is_not_a_full_year():
    rows = _rows(HRS)
    assert "2026-03-31" not in rows
    latest = rows["2025-03-31"]
    assert (latest["roe"], latest["roce"], latest["debtToEquity"]) == (34.24, 15.97, 1.92)
    assert latest["partYear"] is False
    assert rows["2024-03-31"]["roe"] == 19.71


def test_other_part_year_headings_never_become_a_year_even_once_it_has_ended():
    for heading in ("HY FY2024 FY 2023-24 FY 2022-23", "1H FY 2023-24 FY 2022-23 FY 2021-22",
                    "H1FY24 FY2023 FY2022", "9MFY2024 FY2023 FY2022", "H1 FY 2023-24 FY 2022-23 FY 2021-22",
                    "Half year ended 2023-24 FY 2022-23 FY 2021-22", "9M FY2024 FY2023 FY2022",
                    "Q1 FY 2023-24 FY 2022-23 FY 2021-22", "Quarter ended FY2024 FY2023 FY2022"):
        rows = _rows("Particulars %s\nRoE (%%) 20.28 34.24 19.71" % heading)
        assert "2024-03-31" not in rows or rows["2024-03-31"].get("roe") != 20.28, heading


def test_a_half_year_mark_on_the_line_above_refuses_the_table():
    rows = _rows("Particulars HY FY FY\n2025-26 2024-25 2023-24\nRoE (%) 20.28 34.24 19.71")
    assert "2026-03-31" not in rows


def _row(top, cells):
    words = [(x, x + 8 * len(t), top, top + 10, t) for x, t in cells]
    return kpi_table_layout.build_rows(words)[0]


def test_position_reader_leaves_only_the_half_year_column_out():
    head = [(20, "Particulars"), (200, "HY"), (218, "2025-26*"), (320, "FY"), (340, "2024-25"), (440, "FY"), (460, "2023-24")]
    data = [(20, "RoE"), (210, "20.28"), (330, "34.24"), (450, "19.71")]
    rows = [_row(100, head), _row(115, data)]
    columns = kpi_table_layout.value_columns(kpi_table_layout.split_row(rows[1])[1], False)
    dates = kpi_table_layout.header_columns(rows, 1, columns, 30, "")
    assert dates == [kpi_table.PART_PERIOD, (2025, 3, 31), (2024, 3, 31)]


def test_a_title_that_only_mentions_a_half_year_keeps_the_full_years():
    rows, _ = kpi_table.period_rows(
        [(n, "Restated KPIs of our Company (HY and annual) 2025\nParticulars FY 2025-26 FY 2024-25 FY 2023-24\n"
             "RoE (%) 20.28 34.24 19.71") for n in (1, 2)])
    assert [r["periodEnd"] for r in rows] == ["2026-03-31", "2025-03-31", "2024-03-31"]


def test_a_title_mentioning_the_half_year_does_not_cost_hrs_its_full_years():
    rows = _rows(HRS.replace("Particulars", "The ratios for HY 2025-26 and three Fiscals are below\nParticulars"))
    assert "2026-03-31" not in rows
    assert rows["2025-03-31"]["roe"] == 34.24


def test_period_ended_before_fiscal_years_is_the_neighbour_columns_wrap_and_keeps_the_year():
    # Carlsberg, Encube, Atomberg print "period ended Fiscal 2026 Fiscal 2025": Fiscal 2026 is a whole year.
    rows = _rows("Particulars period ended Fiscal 2026 Fiscal 2025 Fiscal 2024\nRoE (%) 20.28 34.24 19.71")
    assert rows["2026-03-31"]["roe"] == 20.28


# Both readers together, as the extractor runs them: a text refusal must not be refilled by word position.
def _both(*heads, columns=("FY 2025-26", "FY 2024-25", "FY 2023-24"), values=("20.28", "34.24", "19.71"),
          below=(), pages=2, label="Particulars"):
    def words(line, x, top):
        out = []
        for part in line.split(" "):
            out.append((x, x + 5 * len(part), top, top + 10, part))
            x += 5 * len(part) + 3
        return out

    lines = [(20, "Restated KPIs 2025")] + list(heads)
    tops = [20 + 12 * n for n in range(len(lines))]
    ws = [w for (x, text), top in zip(lines, tops) for w in words(text, x, top)]
    top = tops[-1] + 12
    ws += words(label, 20, top) + [w for x, c in zip((250, 340, 430), columns) for w in words(c, x, top)]
    for x, text in below:
        top += 11
        ws += words(text, x, top)
    top += 14
    ws += words("RoE (%)", 20, top) + [w for x, v in zip((250, 340, 430), values) for w in words(v, x, top)]
    text = "\n".join(r.text for r in kpi_table_layout.build_rows(ws))
    rows, _ = kpi_table_layout.period_rows([{"i": n, "words": ws, "text": text} for n in range(1, pages + 1)])
    return {r["periodEnd"]: r.get("roe") for r in rows if r.get("roe") is not None}


FULL = {"2026-03-31": 20.28, "2025-03-31": 34.24, "2024-03-31": 19.71}


def test_both_readers_keep_full_years_under_a_sentence_that_mentions_a_half_year():
    for title in ("The KPIs for HY 2025-26 and FY 2024-25 are given below",
                  "Restated KPIs of our Company (HY and annual) 2025",
                  "The ratios for HY 2025-26 and three Fiscals are below"):
        for x in (20, 250):
            assert _both((x, title)) == FULL, (title, x)


def test_both_readers_never_refill_the_year_under_a_half_year_heading_row():
    for head in ("Particulars HY", "Ratio HY", "HY ended", "Particulars Unit HY Audited", "As at and for the HY ended"):
        rows = _both((20, head), columns=("2025-26", "2024-25", "2023-24"))
        assert "2026-03-31" not in rows, head
    assert "2026-03-31" not in _both(below=[(250, "(HY)")])
    assert "2026-03-31" not in _both((20, "Particulars HY"))


def test_both_readers_read_hrs_without_its_half_year():
    rows = _both(columns=("HY 2025-26*", "FY 2024-25", "FY 2023-24"))
    assert rows == {"2025-03-31": 34.24, "2024-03-31": 19.71}


def test_other_spellings_of_a_part_year_are_not_a_full_year():
    for mark in ("H.Y.", "Hy", "HYE", "6 months", "6-month"):
        rows = _both(columns=(mark + " FY26", "FY 2024-25", "FY 2023-24"))
        assert "2026-03-31" not in rows, mark


def test_a_label_on_the_year_row_never_hides_its_half_year_mark():
    for label in ("Profit and loss", "Ratios and KPIs", "Our KPIs"):
        head = label + " HY 2025-26 FY 2024-25 FY 2023-24"
        text = _rows("%s\nRoE (%%) 20.28 34.24 19.71" % head)
        assert "2026-03-31" not in text, label
        both = _both((250, "x"), columns=("HY 2025-26", "FY 2024-25", "FY 2023-24"), label=label)
        assert "2026-03-31" not in both and both["2025-03-31"] == 34.24, label


def test_a_row_of_figures_that_names_months_keeps_the_full_years():
    row = "Trade receivables over 6 months 12.30 11.20 10.10"
    text = _rows("Particulars FY 2025-26 FY 2024-25 FY 2023-24\n%s\nRoE (%%) 20.28 34.24 19.71" % row)
    assert text["2026-03-31"]["roe"] == 20.28
    below = [(20, "Trade receivables over 6 months"), (250, "12.30")]
    assert _both(below=[(20, row)]) == FULL
    assert _both(below=below) == FULL
    assert _both(below=[(20, "Debtors over 6 months"), (20, "and other dues")]) == FULL
