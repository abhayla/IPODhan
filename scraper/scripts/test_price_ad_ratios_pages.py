"""Adverts reached through NSE's ratios zip: other-language pages and corrigenda, and two read faults."""
import pytest

import extract_filing
from test_price_ad_share_facts import fields

ADVERT = [
    "A J PACKAGING LIMITED",
    "CORPORATE IDENTIFICATION NUMBER: U74999TG1995 PLC020965",
    "PRICE BAND: \u20b9175 TO \u20b9180 PER EQUITY SHARE OF FACE VALUE OF \u20b910 EACH",
    "THE WEIGHTED AVERAGE RETURN ON NET WORTH FOR THE LAST THREE FISCALS IS 36.99.",
]


def value(out, name):
    return out.get(name)


def test_issuer_number_is_read_when_ocr_splits_it_and_a_return_may_end_a_sentence():
    out = fields(ADVERT)
    assert value(out, "cin") == "U74999TG1995PLC020965"
    assert value(out, "weighted_average_ronw") == 36.99
    assert value(out, "price_band_cap") == 180


def test_another_companys_number_far_down_the_page_is_not_the_issuers():
    out = fields([ADVERT[0], ADVERT[2]] + ["filler"] * 60 + ["CIN: L51226MH1983PLC165499"])
    assert value(out, "cin") is None


@pytest.mark.parametrize("notice", [
    "CORRIGENDUM TO PROSPECTUS DATED NOVEMBER 30, 2026",
    "corrigendum dated November 20, 2026 to the Red Herring Prospectus is available on the website.",
])
def test_an_advert_with_a_corrigendum_notice_further_down_is_read(notice):
    out = fields(ADVERT + ["BIDS CAN BE MADE FOR A MINIMUM OF 800 EQUITY SHARES"] + ["filler"] * 20 + [notice])
    assert value(out, "price_band_cap") == 180


def test_a_corrigendum_gives_nothing():
    out = fields(ADVERT[:1] + ["CORRIGENDUM TO THE RED HERRING PROSPECTUS AND THE PRICE BAND ADVERTISEMENT"] + ADVERT)
    assert value(out, "price_band_cap") is None and value(out, "cin") is None


def test_a_page_in_another_language_gives_nothing():
    hindi = "\u092a\u094d\u0930\u093e\u0907\u0938 \u092c\u0948\u0902\u0921 \u0938\u0947 " * 20
    out = fields([hindi] + ADVERT)
    assert value(out, "price_band_cap") is None and value(out, "cin") is None


def test_no_later_reader_takes_contacts_from_a_refused_page():
    page = [(0, "CORRIGENDUM TO THE RED HERRING PROSPECTUS\nCompany Secretary and Compliance Officer: Pearl Dsouza\nE-mail: info@example.com")]
    out = extract_filing.run(page, "PRICE_BAND_AD", "ad", segment="SME")["fields"]
    assert out.get("compliance_officer", {}).get("value") is None
    assert out.get("company_email", {}).get("value") is None


def test_a_return_whose_last_decimal_ocr_split_off_is_read_whole():
    out = fields(ADVERT[:3] + ["Weighted Average Return on Net worth for Fiscals 2026, 2025 and 2024 is 46.1 7%."])
    assert value(out, "weighted_average_ronw") == 46.17


@pytest.mark.parametrize("prose, floor_cell, cap_cell, expected", [
    (78000.0, 8000.0, 800.0, 8000.0),   # Milestone Gears: rupee sign read as 7
    (7500.0, 500.0, 500.0, 7500.0),     # both cells lost a leading 7: not decided here
    (7500.0, 500.0, 7500.0, 7500.0),
    (78000.0, 8000.0, None, 78000.0),
    (4000.0, 8000.0, 800.0, 4000.0),
])
def test_a_rupee_sign_read_as_seven(prose, floor_cell, cap_cell, expected):
    assert extract_filing._rupee_sign_read_as_seven(prose, floor_cell, cap_cell) == expected
