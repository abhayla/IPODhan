"""
E-doc-ebitda-peer-table: a figure is never taken from a peer comparison table.

The fixture is the verbatim text of five pages of the Transline Technologies DRHP. Page 121 is the
company's own KPI table (with a "Units" column); page 182 compares Transline FY2025 with NEC
Corporation India FY2024 and SNR eDatas FY2024, one column per COMPANY, and the reader took its
EBITDA row as Transline's FY2025, FY2024 and FY2023.

Run:  cd scraper && python -m pytest scripts/test_financials_peer_table.py -q
"""
import importlib.util
import json
import os

import pytest

HERE = os.path.dirname(__file__)
spec = importlib.util.spec_from_file_location("efp", os.path.join(HERE, "extract_financials_pdf.py"))
efp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(efp)

FIXTURE = os.path.join(HERE, "..", "tests", "fixtures", "transline-drhp-ebitda-pages.json")
OWN_EBITDA = {2025: 793.68, 2024: 522.68, 2023: 157.26}


def pages(*indexes):
    with open(FIXTURE, encoding="utf-8") as f:
        return [(int(i), t) for i, t in json.load(f) if not indexes or int(i) in indexes]


def test_ebitda_comes_from_the_companys_own_table():
    out = efp.extract_from_texts(pages())
    assert out["metrics"]["ebitda"] == OWN_EBITDA
    assert out["metricPages"]["ebitda"] == 120


def test_ebitda_is_blank_when_only_the_peer_table_prints_it():
    out = efp.extract_from_texts(pages(24, 181, 182, 259))
    assert "ebitda" not in out["metrics"]


def test_no_series_is_read_off_the_peer_table():
    out = efp.extract_from_texts(pages())
    for key, page in out["metricPages"].items():
        if key in out["metrics"]:
            assert page not in (181, 182), key


def _peer_page(without):
    """The real page 182 with one of its two tells removed, so the other is proven alone."""
    text = dict(pages(181))[181]
    kept = [ln for ln in text.split("\n") if not without(ln)]
    return [(i, t) for i, t in pages(24, 259)] + [(181, "\n".join(kept))]


def test_the_revenue_row_alone_marks_the_table_as_another_companys():
    out = efp.extract_from_texts(_peer_page(
        lambda ln: ln.startswith("(FY ") or "Peer" in ln or "peer" in ln))
    assert "ebitda" not in out["metrics"]


def test_the_year_under_each_column_alone_marks_the_table_as_a_comparison():
    out = efp.extract_from_texts(_peer_page(
        lambda ln: "Revenue from Operations" in ln or "Total Income" in ln
        or "Peer" in ln or "peer" in ln))
    assert "ebitda" not in out["metrics"]


def test_the_peer_heading_alone_marks_the_table_as_a_comparison():
    out = efp.extract_from_texts(_peer_page(
        lambda ln: ln.startswith("(FY ") or "Revenue from Operations" in ln or "Total Income" in ln))
    assert "ebitda" not in out["metrics"]


def test_a_ratio_row_does_not_make_the_companys_own_table_another_companys():
    """Hy-Tech p282 prints "EBITDA to Total Income 0.22 0.21 0.16" under its own EBITDA."""
    path = os.path.join(HERE, "..", "tests", "fixtures", "hytech-prospectus-ebitda-pages.json")
    with open(path, encoding="utf-8") as f:
        out = efp.extract_from_texts([(int(i), t) for i, t in json.load(f)])
    assert out["metrics"]["ebitda"] == {2026: 416.86, 2025: 357.88, 2024: 225.51}


def test_a_day_count_footnote_is_not_the_revenue_series():
    """Kanohar prospectus p255 footnotes "revenue from operations * 365 days (366 days for Fiscal 2024)".
    It was read as revenue {365, 366, 2024}, so the company's own KPI table on p159 "disagreed" with the
    statement and was refused. Pages 74, 159 and 255 of the filing, verbatim."""
    path = os.path.join(HERE, "..", "tests", "fixtures", "kanohar-prospectus-day-footnote-pages.json")
    with open(path, encoding="utf-8") as f:
        out = efp.extract_from_texts([(int(i), t) for i, t in json.load(f)])
    assert out["metrics"]["revenue"] == {2026: 6538.39, 2025: 4506.12, 2024: 2766.9}
    assert out["metrics"]["profit"] == {2026: 1297.33, 2025: 651.18, 2024: 177.55}
    assert out["metrics"]["ebitda"] == {2026: 1804.16, 2025: 933.92, 2024: 310.72}


def test_a_peer_table_carried_onto_the_next_page_is_still_a_peer_table():
    """AppL Containers DRHP p145-146, verbatim: the comparison with listed peers runs over the page break,
    and the second page has no year line, heading or revenue row above its EPS row."""
    path = os.path.join(HERE, "..", "tests", "fixtures", "appl-drhp-continued-peer-pages.json")
    with open(path, encoding="utf-8") as f:
        first, second = [t.split("\n") for _i, t in json.load(f)]
    row = next(i for i, ln in enumerate(second) if ln.startswith("Basic (15)"))
    assert not efp._in_comparison_table(second, row)
    assert efp._continues_peer_table(first, second, row)
    assert not efp._continues_peer_table([], second, row)


def test_a_new_year_header_on_the_next_page_ends_the_carried_peer_table():
    path = os.path.join(HERE, "..", "tests", "fixtures", "appl-drhp-continued-peer-pages.json")
    with open(path, encoding="utf-8") as f:
        first, _second = [t.split("\n") for _i, t in json.load(f)]
    own = ["Particulars March 31, 2025 March 31, 2024", "Net Worth 5,483.54 2,199.12"]
    assert not efp._continues_peer_table(first, own, 1)


def test_a_repeated_year_above_the_tables_own_header_does_not_refuse_it():
    """Composed lines, not a filing: the comparison table's own lines above a company table."""
    lines = dict(pages(181))[181].split("\n")
    peer = [ln for ln in lines if ln.startswith("(FY 2025) (FY 2024)")][:1]
    own = peer + ["Particulars March 31, 2025 March 31, 2024 March 31, 2023", "EBITDA 793.68 522.68 157.26"]
    assert efp._in_comparison_table(peer + ["EBITDA 793.68 1,232.40 131.13"], 1)
    assert not efp._in_comparison_table(own, 2)


@pytest.mark.parametrize("header", [
    ["Particulars 31-Mar-25 31-Mar-24 31-Mar-23"],
    ["As at March 31, 2025", "As at March 31, 2024"],
])
def test_the_pages_own_year_header_ends_the_carried_peer_table(header):
    """Composed header lines under the real AppL comparison page."""
    path = os.path.join(HERE, "..", "tests", "fixtures", "appl-drhp-continued-peer-pages.json")
    with open(path, encoding="utf-8") as f:
        first, _second = [t.split("\n") for _i, t in json.load(f)]
    own = header + ["Net Worth 5,483.54 2,199.12 457.92"]
    assert not efp._continues_peer_table(first, own, len(header))


def test_the_reader_takes_no_ebitda_from_a_carried_peer_table():
    """Transline's real peer page, split at its EBITDA row so that the row lands on a second page with no
    header of its own (a composed page break), after the company's real statement pages."""
    peer = dict(pages(181))[181].split("\n")
    at = next(i for i, ln in enumerate(peer) if ln.startswith("EBITDA(4)"))
    split = pages(24, 259) + [(300, "\n".join(peer[:at])), (301, peer[at])]
    assert "ebitda" not in efp.extract_from_texts(split)["metrics"]
