"""The indicative timetable, cover contacts and SME price and lot of REAL offer documents.

Fixtures under scraper/tests/fixtures/offer-timetable/ are pdfplumber page text of real filings
(URL in the sibling .json.meta.json). Every expected value was read off that text by hand.
"""

import json
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import offer_timetable  # noqa: E402
from extract_filing import Emitter, check_timeline, extract_offering_headline, run  # noqa: E402
import cover_block  # noqa: E402

FIX = os.path.join(HERE, "..", "tests", "fixtures", "offer-timetable")


def load(name):
    with open(os.path.join(FIX, name + ".json"), encoding="utf-8") as fh:
        return [(int(i), t) for i, t in json.load(fh)["pages"]]


def dates(basis, refund, listing):
    return {"basis_of_allotment_date": basis, "refund_date": refund, "credit_date": refund,
            "listing_date": listing}


LATE = dates("2026-12-31", "2027-01-01", "2027-01-04")
EARLY = dates("2026-12-28", "2026-12-29", "2026-12-30")


@pytest.mark.parametrize("name,doc_type,expected", [
    ("oswal-cables-rhp", "RHP", LATE),
    ("conceptia-rhp", "RHP", LATE),  # "Initiation of Allotment / Refunds"
    ("krishna-buildspace-rhp", "RHP", EARLY),  # the year falls after the next row's label text
    ("sagar-defence-rhp", "RHP", EARLY),
    ("maharaja-polyfab-prospectus", "PROSPECTUS", EARLY),
])
def test_timetable_rows_are_read(name, doc_type, expected):
    fields = run(load(name), doc_type, name)["fields"]
    assert {k: fields[k]["value"] for k in expected} == expected


def test_timetable_page_is_the_table_page():
    fields = run(load("oswal-cables-rhp"), "RHP", "x")["fields"]
    assert fields["refund_date"]["page"] == 467


TABLE = ("Finalisation of Basis of Allotment On or about Thursday, December 31, 2026\n"
         "Initiation of refunds On or about Friday, January 1, 2027\n"
         "Credit of Equity Shares to demat accounts On or about Friday, January 1, 2027\n"
         "Commencement of trading of the Equity Shares On or about Monday, January 4, 2027\n")


def read(*texts, doc_type="RHP"):
    return offer_timetable.read(list(enumerate(texts)), doc_type, check_timeline)[0]


def test_weekday_that_does_not_match_the_date_is_not_read():
    assert "refund_date" not in read(TABLE.replace("refunds On or about Friday", "refunds On or about Monday"))


def test_two_tables_that_disagree_give_no_value_for_that_row():
    other = TABLE.replace("Monday, January 4", "Tuesday, January 5")
    got = read(TABLE, other)
    assert "listing_date" not in got and got["refund_date"] == "2027-01-01"


def test_a_sentence_naming_one_step_is_not_a_timetable():
    assert read("The Finalisation of Basis of Allotment was held on December 31, 2026.\n") == {}


def test_placeholders_and_drafts_give_nothing():
    assert read(TABLE, doc_type="DRHP") == {}
    assert read("Finalisation of Basis of Allotment [●]\nInitiation of refunds [●]\n"
                "Credit of Equity Shares to demat accounts [●]\n") == {}


def cover(name):
    emit = Emitter(name)
    cover_block.read_cover_block(load(name), emit)
    return {k: emit.fields[k]["value"] for k in ("lead_managers", "registrar_name")}


def test_details_of_the_lead_manager_heading():
    assert cover("transline-rhp")["lead_managers"] == ["Motilal Oswal Investment Advisors Limited"]


def test_lead_manager_to_the_offer_heading():
    assert cover("maharaja-polyfab-prospectus") == {
        "lead_managers": ["Smart Horizon Capital Advisors Private Limited"],
        "registrar_name": "Purva Sharegistry (India) Private Limited"}


def test_registrar_name_wrapped_over_two_lines():
    assert cover("conceptia-rhp")["registrar_name"] == "Integrated Registry Management Services Private Limited"


def test_definitions_row_whose_second_term_starts_with_a_split_suffix():
    assert cover("sagar-defence-rhp")["lead_managers"] == [
        "JM Financial Limited", "IIFL Capital Services Limited",
        "Kotak Mahindra Capital Company Limited", "UBS Securities India Private Limited"]


def headline(pages, segment="SME"):
    emit = Emitter("x")
    extract_offering_headline(pages, emit, segment, None, doc_type="PROSPECTUS")
    return {k: emit.fields[k]["value"] for k in ("price_band_floor", "price_band_cap", "lot_size")}


def test_fixed_price_sme_price_and_lot():
    assert headline(load("maharaja-polyfab-prospectus")) == {
        "price_band_floor": 84, "price_band_cap": 84, "lot_size": 1600}


def test_lot_is_not_read_when_the_two_statements_differ():
    pages = [(i, t.replace("contract size of 1,600", "contract size of 3,200"))
             for i, t in load("maharaja-polyfab-prospectus")]
    assert headline(pages)["lot_size"] is None


def test_lot_is_not_read_from_the_body_of_a_mainboard_document():
    assert headline(load("maharaja-polyfab-prospectus"), "MAINBOARD")["lot_size"] is None


@pytest.mark.parametrize("person", ["Murali Krishna", "K Sreepriya"])
def test_a_contact_persons_name_is_never_glued_to_a_company_suffix(person):
    lines = ["KFin Technologies", person, "Limited"]
    assert cover_block._join_wrapped_names(lines) == lines


def test_a_wrapped_firm_name_is_still_joined():
    assert cover_block._join_wrapped_names(["Integrated Registry Management Services", "Private Limited"]) == [
        "Integrated Registry Management Services Private Limited"]
