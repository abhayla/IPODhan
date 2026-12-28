"""Shareholding before and after the issue, from real offer-document pages."""

import json
import os

import pytest

from other_company_tables import another_company_s_pattern
from shareholding_tables import extract_shareholding, parse_pattern_text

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


# Ujin Pharma RHP page 162: the table's rows are only in the page text.
UJIN = """Category of shareholder Shareholding pattern Promoter Public
(A) Promoter 8 5,41,75,000 - - 5,41,75,000 83.72 5,41,75,000 - 5,41,75,000 83.72 - 5,41,75,000 83.72 - - 5,41,75,000
(B) Public 2 10,530,883 - - 10,530,883 16.28 10,530,883 - 10,530,883 16.28 - 10,530,883 16.28 - - 10,530,883
(C) Non - - - - - - - - - -
Total 10 64,705,883 - - 64,705,883 100.00 64,705,883 - 64,705,883 100.00 - 64,705,883 100.00 - - 64,705,883
"""

# Encube Ethicals RHP page 125: the first count lost its last digit in the print.
ENCUBE = """Category of shareholder Shareholding pattern
(A) Promoter and 10 245,867,40 - - 245,867,400 80.63 245,867,40 245,867,40 80.63 - 245,867,400 80.63
Promoter Group 0 0 0
(B) Public 130 59,058,840 - - 59,058,840 19.37 59,058,840 59,058,840 19.37
Total 140 304,926,24 - - 304,926,240 100% 304,926,24 304,926,24 100%
"""


@pytest.mark.parametrize("text, pct, shares, stated", [
    (UJIN, 83.72, 54175000, "6,47,05,883"), (ENCUBE, 80.63, 245867400, "304,926,240")])
def test_the_pattern_is_read_from_the_text_when_the_table_loses_it(text, pct, shares, stated):
    pages = [(0, text), (1, "The issued capital is %s equity shares." % stated)]
    result, reason = extract_shareholding(pages, lambda _i: [])
    assert reason is None
    assert (result["rows"][0]["pctPre"], result["rows"][0]["sharesPre"]) == (pct, shares)


def test_a_count_no_other_page_states_is_not_kept():
    # Gujarat Victory page 105 cuts every column's last digit: the figures still add up.
    result, _reason = extract_shareholding([(0, UJIN), (1, "The issued capital is 64,70,58,830 equity shares.")],
                                           lambda _i: [])
    assert (result["rows"][0]["pctPre"], result["rows"][0]["sharesPre"]) == (83.72, None)


def test_a_text_pattern_that_does_not_add_up_is_refused():
    result, _reason = extract_shareholding([(0, UJIN.replace("10,530,883", "10,530,000"))], lambda _i: [])
    assert result is None


def test_a_row_lettered_b_promoter_group_is_not_the_public():
    text = """Shareholding pattern of public and promoter group
A Promoters 50,00,000 50.00
B Promoter Group 30,00,000 30.00
C Public 20,00,000 20.00
Total 1,00,00,000 100.00
"""
    result, _reason = extract_shareholding([(0, text)], lambda _i: [])
    assert result is None


# Real lines: Shriram Food RHP p106, Swara Baby RHP p131, Oravel RHP p301 (row E-holding-from-filing).
@pytest.mark.parametrize("text,pct", [
    ("(A) Promoters and 8 8,40,00,070 - - 8,40,00,070 100% Equity - 8,40,00,070 100% - 100% - - - - 8,40,00,070\n"
     "(B) Public - - - - - - - - - - - - - - - - -\n(C) Non-Promoter - - - - - - - - - - - - - - - -\n"
     "Total 8 8,40,00,070 - - 8,40,00,070 100% Equity - 8,40,00,070 100.00 - - - - - - 8,40,00,070", 100.0),
    ("(A) Promoters 8 244,284,747 - - 244,284,747 100% 244,284,747 - 244,284,747 100%\n"
     "(B) Public - - - - - - - - - - - -\n(C) Non- - - - - - - - - - - - -\n"
     "Total 8 244,284,747 - - 244,284,747 100% 244,284,747 - 244,284,747 100%", 100.0),
    ("(A) Promoter 6 11,172,164,1 0 0 11,172,164,167 74.07 11,172,164,1 - 11,172,164,167 74.07\n"
     "(B) Public 89,773 3,829,109,47 0 0 3,829,109,473 25.39 3,829,109,47 - 3,829,109,473 25.39\n(C) Non-\n"
     "(C1) Shares - - - - - - - - - - - -\n(C2) Shares 1 81,001,423 0 0 81,001,423 0.54 81,001,423 - 81,001,423 0.54\n"
     "Total 89,780 15,082,275,0 0 0 15,082,275,063 100.00 15,082,275,0 - 15,082,275,063 100.00", 74.07),
])
def test_dashed_and_split_public_classes_still_reconcile(text, pct):
    assert parse_pattern_text(text)["promoter"][1] == pct


def test_a_public_row_that_only_lost_its_figures_is_not_nil():
    text = ("(A) Promoters 8 70,00,000 - - 70,00,000 70.00\n(B) Public 12 - - -\n"
            "Total 20 1,00,00,000 - - 1,00,00,000 100.00")
    assert parse_pattern_text(text) is None


def test_a_text_pattern_without_counts_does_not_replace_a_table_that_states_them():
    # Lumino prospectus: the pattern's total is printed nowhere else, the pre and post table states the counts.
    pages = [(0, UJIN), (1, "Pre-issue and post-issue shareholding of our Promoters and Promoter Group")]
    table = [["Shareholder", "Pre-Issue", "Pre-Issue", "Post-Issue", "Post-Issue"],
             ["Total (A)", "5,00,00,000", "77.27", "5,00,00,000", "55.00"], ["Promoter Group", "", "", "", ""],
             ["Total (B)", "41,75,000", "6.45", "41,75,000", "4.59"]]
    result, _reason = extract_shareholding(pages, lambda i: [table] if i == 1 else [])
    assert result["rows"][0]["sharesPre"] == 54175000
