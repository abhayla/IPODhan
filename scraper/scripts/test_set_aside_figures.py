"""E-stored-standalone-figures-stay: the figures the reader refused to read are reported, so a stored copy of
one can be proven not to be the group's.

Pages are the real pdfplumber text of two filings (source in each fixture).
"""
import json
import os

from extract_financials_pdf import extract_from_texts, _statement_bases
from set_aside_figures import set_aside_figures

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")


def pages(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as fh:
        return [(i, t) for i, t in json.load(fh)["pages"]]


def figures(name):
    texts = pages(name)
    return set_aside_figures(texts, extract_from_texts(texts).get("metricPages"))


def test_the_standalone_statement_s_figures_are_set_aside_and_the_consolidated_ones_are_not():
    got = figures("complete-sports-statement-pages.json")
    assert 11356.02 in got["revenue"]
    assert 1795.32 in got["pat"]
    assert 11.96 in got["epsBasic"]
    assert 11709.34 not in got["revenue"]
    assert 1818.35 not in got.get("pat", [])


def test_a_subsidiary_s_table_is_set_aside():
    got = figures("augmont-statement-pages.json")
    assert 236.02 in got["pat"]
    assert 2.83 in got["epsBasic"]
    assert 2271.88 not in got["pat"]


def test_a_document_with_only_standalone_statements_sets_nothing_aside():
    texts = [p for p in pages("complete-sports-statement-pages.json") if p[0] == 80]
    assert set_aside_figures(texts, extract_from_texts(texts).get("metricPages")) == {}


def test_a_wrapped_prose_line_is_not_a_statement_title():
    # Review W5: prose wrapped so that its line starts "standalone financial ...".
    assert _statement_bases("standalone financial statements of our Company for the year") == set()
    assert _statement_bases("RESTATED STANDALONE STATEMENT OF PROFIT AND LOSS") == {"standalone"}
    assert _statement_bases("Restated Consolidated Statement of Profit and Loss") == {"consolidated"}
