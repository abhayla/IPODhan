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
