"""PR 1b: a field read from a document is right, on real page captures."""
import json
import os

import pytest

import cover_block
import extract_filing
import issuer_address

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures")
# Row E-DOC-pr1b: extract_filing.py is edited after PR 1a merges. strict: the mark must go with the fix.

def pages(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as f:
        return [tuple(p) for p in json.load(f)["page_texts"]]


def test_first_lead_manager_is_kept_when_the_definitions_term_wraps_into_it():
    # "... namely, Motilal Oswal Investment Advisors / Running Lead Managers" Limited, IIFL ..."
    names, _page = cover_block._definition_rows(pages("travelstack-rhp-definitions-page.json"))["brlm"]
    assert names == [
        "Motilal Oswal Investment Advisors Limited",
        "IIFL Capital Services Limited",
        "Nuvama Wealth Management Limited",
    ]


def test_a_company_promoter_with_and_in_its_name_is_not_cut():
    names, _page = extract_filing.read_cover_promoters(pages("matangi-rhp-cover-page.json"))
    assert names == ["Mohit Gupta", "Manju Gupta", "Radhika Gupta", "Vandana Rubber And Chemicals Private Limited"]


def test_two_people_joined_by_and_stay_two_promoters():
    assert extract_filing.promoter_names_from_statement("VAIBHAV AGGARWAL AND ADARSSH MNPURIA") == [
        "Vaibhav Aggarwal", "Adarssh Mnpuria"]
    assert extract_filing.promoter_names_from_statement("RAM KUMAR, SITA DEVI AND ABC HOLDINGS PRIVATE LIMITED") == [
        "Ram Kumar", "Sita Devi", "Abc Holdings Private Limited"]


def test_a_country_is_not_the_company_city():
    emit = extract_filing.Emitter("advert.pdf")
    issuer_address.read_issuer_address(pages("paptech-advert-page-ocr.json"), emit)
    assert emit.fields["company_city"].get("value") != "India"


def test_the_tail_of_a_wrapped_name_is_not_a_registrar():
    # Two columns: "CAMEO CORPORATE ... / SERVICES LIMITED ..." - the second line alone is not a firm.
    emit = extract_filing.Emitter("rhp.pdf")
    cover_block.read_cover_block(pages("alps-rhp-cover-page.json"), emit)
    assert emit.fields["registrar_name"].get("value") is None
    # "INDCAP ADVISORS PRIVATE ... / LIMITED" is cut the same way: one of two managers is not the list.
    assert emit.fields["lead_managers"].get("value") is None


def advert(name):
    emit = extract_filing.Emitter("advert.pdf")
    extract_filing.extract_price_band_ad(pages(name), emit, segment="SME")
    return emit.fields


@pytest.mark.parametrize("name", [
    "paptech-advert-page-ocr.json",  # "FACE VALUE OF 1 0/-" read as 1; the RHP says 10
    "monomark-advert-page-ocr.json",  # the rupee sign read as 7: "710/-"; the RHP says 10
])
def test_a_misread_face_value_is_blank(name):
    assert advert(name)["face_value"].get("value") is None


def test_a_risk_factor_is_not_the_company_description():
    value = advert("oravel-advert-page-ocr.json")["business_description"].get("value")
    assert value is None or "legal proceedings" not in value


def test_three_promoters_joined_only_by_and_are_not_merged():
    assert extract_filing.promoter_names_from_statement("RAM KUMAR AND SITA DEVI AND ABC HOLDINGS PRIVATE LIMITED") == [
        "Ram Kumar", "Sita Devi", "Abc Holdings Private Limited"]


def test_an_and_after_a_company_suffix_always_separates_two_promoters():
    assert extract_filing.promoter_names_from_statement(
        "RAM KUMAR, SITA DEVI AND ABC HOLDINGS PRIVATE LIMITED AND XYZ TRADERS PRIVATE LIMITED") == [
        "Ram Kumar", "Sita Devi", "Abc Holdings Private Limited", "Xyz Traders Private Limited"]


def test_a_closing_and_that_cannot_be_told_apart_leaves_the_promoters_blank():
    # Either "Gita Devi" plus a company, or one company "Gita Devi And Abc Holdings": blank, never a merged name.
    statement = "RAM KUMAR, SITA DEVI AND GITA DEVI AND ABC HOLDINGS PRIVATE LIMITED"
    assert extract_filing.promoter_names_from_statement(statement) == []
    assert extract_filing.read_cover_promoters([(0, "OUR PROMOTERS: " + statement)])[0] == []
