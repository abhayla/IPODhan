"""The company's own equity ISIN, on REAL offer-document pages (row E-link-check-refuses-good-pages).

Each fixture under scraper/tests/fixtures/company-isin/ is pdfplumber text of real pages (URL in the
sibling .meta.json). Every expected value was read off that text by hand; pages are 0-based.
"""

import json
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import answer_states  # noqa: E402
import company_isin  # noqa: E402
from extract_filing import run  # noqa: E402

FIXTURES = os.path.join(HERE, "..", "tests", "fixtures", "company-isin")


def pages(slug):
    with open(os.path.join(FIXTURES, "%s.json" % slug), encoding="utf-8") as handle:
        return [(i, t) for i, t in json.load(handle)["pages"]]


@pytest.mark.parametrize("slug,isin,page", [
    ("oswal-cables", "INE2HP101027", 442),
    ("shriram-food-industry", "INE0QY301015", 5),
    ("harit-industries", "INE1OFO01027", 6),
    ("apar-advertisers", "INE24BT01017", 5),
    # Prints a preference-share ISIN (INE1C2104016) beside the equity one.
    ("sillverton-industries", "INE1C2101020", 13),
    # Listed IPOs whose stored ISIN is the answer: quoted value, "(“ISIN”) is", a definitions row
    # that follows the "Group Companies" row.
    ("a-j-packaging-ltd", "INE0HTK01014", None),
    ("meta-tech-ventures", "INE2IXS01013", None),
    ("dasra-healthcare-ltd", "INE0XR701016", None),
])
def test_reads_the_company_equity_isin(slug, isin, page):
    answer = company_isin.read_company_isin(pages(slug))
    assert answer["isin"] == isin
    assert page is None or answer["page"] == page
    assert isin in answer["quote"]


def test_reads_the_definitions_row_that_names_our_company():
    # Krishna Buildspace DRHP, ISIN definitions row (pdftotext, one line).
    row = "ISIN International Securities Identification Number of our Company being INE1L6W01015."
    assert company_isin.read_company_isin([(5, row)])["isin"] == "INE1L6W01015"


def test_a_debenture_isin_alone_yields_nothing():
    # Svatantra Microfin's RHP prints only its listed debenture's ISIN (type 08).
    assert company_isin.read_company_isin(pages("svatantra-microfin"))["isin"] is None


def test_two_different_equity_isins_yield_nothing():
    both = pages("oswal-cables") + pages("shriram-food-industry")
    answer = company_isin.read_company_isin(both)
    assert answer["isin"] is None
    assert answer["reason"].startswith("two_different_equity_isins")


def test_a_wrong_check_digit_yields_nothing():
    broken = [(i, t.replace("INE2HP101027", "INE2HP101028")) for i, t in pages("oswal-cables")]
    assert company_isin.read_company_isin(broken)["isin"] is None


@pytest.mark.parametrize("sentence", [
    # A real, valid ISIN stated for someone else, not for the company's shares.
    "Peer company: Polycab India Limited (ISIN INE455K01017).",
    "Our Group Company, Manak Metals Limited. The Company's ISIN is INE455K01017.",
    "INE455K01017 listed on BSE Limited.",
    "Our Promoter, Polycab India Limited, is a listed company. The Company's ISIN is INE455K01017.",
    "Our Holding Company is Polycab India Limited. The ISIN of the Company is INE455K01017.",
])
def test_an_isin_not_stated_for_the_company_yields_nothing(sentence):
    assert company_isin.read_company_isin([(3, sentence)])["isin"] is None


@pytest.mark.parametrize("doc_type", ["RHP", "DRHP", "PROSPECTUS"])
def test_an_offer_document_run_emits_the_isin_with_page_and_quote(doc_type):
    field = run(pages("oswal-cables"), doc_type, "oswal.pdf")["fields"]["isin"]
    assert (field["value"], field["page"], field["state"]) == ("INE2HP101027", 442, answer_states.VALUE)
    assert "ISIN is INE2HP101027" in field["check"]["detail"]


def test_no_isin_printed_is_a_miss_that_fails_no_document():
    field = run([(0, "RED HERRING PROSPECTUS of a company with no number yet")], "RHP", "x.pdf")["fields"]["isin"]
    assert (field["value"], field["state"]) == (None, answer_states.MISSED)
