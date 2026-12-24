"""Shareholding before and after the issue, from real offer-document pages."""

import json
import os

import pytest

from other_company_tables import another_company_s_pattern
from shareholding_tables import extract_shareholding

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "shareholding")


def load(name):
    with open(os.path.join(FIXTURES, name + ".json"), encoding="utf-8") as fh:
        return json.load(fh)["pages"]


def read(pages):
    texts = [(int(n) - 1, page["text"]) for n, page in pages.items()]
    return extract_shareholding(texts, lambda i: pages.get(str(i + 1), {}).get("tables", []))


def split(rows):
    return [(r["pctPre"], r["pctPost"], r["sharesPre"]) for r in rows]


def test_a_price_band_advert_gives_both_holder_classes():
    result, reason = read(load("vectras-ad"))
    assert reason is None
    assert split(result["rows"]) == [(100.0, 73.49, 15000000.0), (0.0, 26.51, 0.0)]


def test_before_and_after_come_from_different_pages():
    result, _ = read(load("gujarat"))
    assert split(result["rows"]) == [(99.94, 74.93, 67408400.0), (0.06, 25.07, 39100.0)]
    assert result["post_page"] != result["page"]


def test_the_two_classes_add_to_a_hundred():
    for name in ("vectras-ad", "gujarat", "lumino"):
        rows = read(load(name))[0]["rows"]
        for key in ("pctPre", "pctPost"):
            assert sum(r[key] for r in rows) == pytest.approx(100, abs=0.05), name


def test_a_table_that_does_not_add_up_is_left_blank():
    pages = load("lumino")
    for page in pages.values():
        page["text"] = page["text"].replace("243,578,096", "143,578,096")
        page["tables"] = [
            [[(c or "").replace("243,578,096", "143,578,096") for c in row] for row in table]
            for table in page["tables"]
        ]
    result, reason = read(pages)
    assert result is None
    assert reason.startswith("shareholding_table")


def test_a_document_with_no_shareholding_table_says_so():
    assert read({"1": {"text": "Our promoters and the public.", "tables": []}}) == (
        None,
        "shareholding_table_not_in_document",
    )


@pytest.mark.parametrize("heading", [
    "Shareholding pattern of our Subsidiary, Beta Trading Private Limited",
    "The shareholding pattern of our Group Company is as under:",
    "Shareholding Pattern as on date of\nBeta Trading Private Limited",
])
def test_another_companys_shareholding_pattern_is_not_the_issuers(heading):
    pages = load("vectras-ad")
    result, reason = read({n: dict(p, text=heading + "\n" + p["text"]) for n, p in pages.items()})
    assert result is None and reason


@pytest.mark.parametrize("heading", [
    "SHAREHOLDING PATTERN OF BETA PRIVATE LIMITED",
    "Shareholding pattern of M/s Beta Private Limited",
    "Shareholding pattern of M/s. Beta Private Limited",
    "Beta Private Limited\nShareholding Pattern",
    "3. M/s Beta Private Limited\nShareholding pattern as on date",
])
def test_another_companys_pattern_in_other_print_styles_is_not_the_issuers(heading):
    assert another_company_s_pattern(heading + "\nPromoter 100 100.00", {("acme foods", "limited")})


@pytest.mark.parametrize("heading", [
    "Acme Speciality\nFoods Limited\nShareholding Pattern",
    "Acme Speciality Foods\nPrivate Limited\nShareholding Pattern",
    "Acme\nSpeciality\nFoods Limited\nShareholding Pattern",
])
def test_the_issuers_own_name_wrapped_over_lines_does_not_drop_the_page(heading):
    own = {("acme speciality foods", "private limited" if "Private" in heading else "limited")}
    assert not another_company_s_pattern(heading + "\nPromoter 100 100.00", own)


def test_another_company_ending_like_the_issuer_is_still_another():
    own = {("acme foods", "limited")}
    assert another_company_s_pattern("Our Subsidiary\nBeta Foods Limited\nShareholding Pattern", own)
    assert another_company_s_pattern("as on date\nFoods Limited\nShareholding Pattern", own)


@pytest.mark.parametrize("text", [
    "For the shareholding pattern of our Subsidiary, see Our Subsidiaries on page 200.\nShareholding pattern of our Company",
    "Please refer to the shareholding pattern of Beta Private Limited on page 12.\nShareholding pattern of our Company",
    "ACME FOODS LIMITED\nShareholding Pattern",
    "The shares are held in Beta Private Limited\nShareholding pattern of our Company",
])
def test_a_cross_reference_or_the_issuers_own_name_does_not_drop_the_page(text):
    assert not another_company_s_pattern(text, {("acme foods", "limited")})


@pytest.mark.parametrize("heading", [
    "Shareholding pattern of our Company",
    "Shareholding pattern of Acme Foods Limited",
])
def test_the_issuers_own_shareholding_heading_is_still_read(heading):
    pages = load("vectras-ad")
    texts = [(0, "ACME FOODS LIMITED")] + [(int(n) - 1, heading + "\n" + p["text"]) for n, p in pages.items()]
    result, reason = extract_shareholding(texts, lambda i: pages.get(str(i + 1), {}).get("tables", []))
    assert reason is None and result is not None
