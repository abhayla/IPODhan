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
