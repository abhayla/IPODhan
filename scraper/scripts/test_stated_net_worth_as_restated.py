"""E-doc-eps-followups: a net worth row labelled "Net worth(3), as restated (C)" is the document's own figure.

The pages are the real pdfplumber text of Oswal Cables' RHP (source in the fixture's meta file).
"""
import json
import os

from extract_financials_pdf import extract_from_texts

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor",
                       "oswal-cables-networth-pages.json")


def pages():
    with open(FIXTURE, encoding="utf-8") as fh:
        return [(i, t.replace("\u20b9", " ")) for i, t in json.load(fh)["pages"]]


def test_the_stated_net_worth_is_read():
    r = extract_from_texts(pages())
    assert r["metrics"]["netWorth"] == {2026: 1374.49, 2025: 1085.8, 2024: 789.52}
    assert r["metricPages"]["netWorth"] == 455


def test_total_equity_alone_is_never_taken_for_net_worth():
    r = extract_from_texts([p for p in pages() if p[0] != 455])
    assert "netWorth" not in r["metrics"]
