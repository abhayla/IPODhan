"""E-doc-eps-followups: where a document prints consolidated statements, its standalone ones are never read.

The pages are the real pdfplumber text of IC Electricals' RHP (source in the fixture's meta file): the standalone
profit row is recognised and the consolidated one is not, so the richer standalone page won every figure.
"""
import json
import os

from extract_financials_pdf import extract_from_texts

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor",
                       "ic-electricals-statement-pages.json")


def pages():
    with open(FIXTURE, encoding="utf-8") as fh:
        return [(i, t) for i, t in json.load(fh)["pages"]]


def test_revenue_is_the_consolidated_statement_s_and_no_standalone_figure_is_read():
    r = extract_from_texts(pages())
    assert r["metrics"]["revenue"] == {2026: 14304.15, 2025: 12188.59, 2024: 9924.92}
    assert r["pnlPage"] == 86
    assert set(r["metricPages"].values()) == {86}
    # The consolidated profit row is not recognised: blank, never the standalone 1,402.45.
    assert "profit" not in r["metrics"]
    # Page 336 is the standalone ratio note: its net worth 6,573.85 is not the group's.
    assert "netWorth" not in r["metrics"]


def test_a_document_with_only_standalone_statements_still_reads_them():
    r = extract_from_texts([p for p in pages() if p[0] != 86])
    assert r["metrics"]["profit"] == {2026: 1402.45, 2025: 928.26, 2024: 461.92}
