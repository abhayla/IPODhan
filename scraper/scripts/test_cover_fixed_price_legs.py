"""Fresh issue and offer for sale rupees on a fixed price fresh + offer for sale cover (row E-read-advert-open-27dec)."""
import pytest

import cover_share_split
import extract_filing as E

# Layouts as pdfplumber gives them: Maharaja Polyfab prospectus p.1 and Meta Tech Ventures prospectus p.1.
MAHARAJA = """100% Fixed Price Offer
INITIAL PUBLIC OFFER OF 56,51,200 EQUITY SHARES OF FACE VALUE OF 10/- EACH OF MAHARAJA POLYFAB LIMITED FOR CASH AT A PRICE OF 84/- PER EQUITY SHARE AGGREGATING TO 4,747.01 LAKHS COMPRISING A FRESH ISSUE OF 45,31,200 EQUITY SHARES AND AN OFFER FOR SALE OF 11,20,000 EQUITY SHARES
Fresh Offer & 45,31,200 Equity Shares 11,20,000 Equity Shares 56,51,200 Equity Shares The Offer is being made in terms of Regulation 229 (2) and 253
Offer for Sale aggregating to aggregating to 940.80 Lakhs. aggregating to 4,747.01 (3) of the SEBI ICDR Regulations 2018
3,806.21Lakhs Lakhs Company s post offer face value capital exceeds 10.00 Crores
"""
META = """Fixed Price Issue
INITIAL PUBLIC OFFER UP TO 21,00,800 EQUITY SHARES OF FACE VALUE OF 10/- EACH OF META TECH VENTURES LIMITED FOR CASH AT A PRICE OF 77/- PER EQUITY SHARE, AGGREGATING TO 1,617.62 LAKHS, COMPRISING OF A FRESH ISSUE OF UP TO 16,81,600 EQUITY SHARES AGGREGATING TO 1,294.83 LAKHS AND AN OFFER FOR SALE OF UP TO 4,19,200 EQUITY SHARES BY THE PROMOTER SELLING SHAREHOLDER AGGREGATING TO 322.78 LAKHS
"""


def headline(text):
    emit = E.Emitter("x")
    E.extract_offering_headline([(0, text)], emit, "SME", "lakhs", doc_type="PROSPECTUS")
    return {name: field.get("value") for name, field in emit.fields.items()}


@pytest.mark.parametrize("text,fresh,ofs,total,fresh_shares", [
    (MAHARAJA, 3806.21, 940.80, 4747.01, 4531200),
    (META, 1294.83, 322.78, 1617.62, 1681600),
])
def test_a_fixed_price_mixed_cover_gives_both_legs(text, fresh, ofs, total, fresh_shares):
    got = headline(text)
    assert (got["fresh_issue_amount"], got["ofs_amount"], got["total_offer_amount_at_cap"]) == (fresh, ofs, total)
    assert got["ofs_amount_at_cap"] == ofs
    assert got["shares_at_cap"] == fresh_shares
    assert got["issue_structure"] == "FRESH_AND_OFS"


@pytest.mark.parametrize("old,new", [
    ("1,294.83", "1,294.38"),  # not shares x price
    ("322.78", "[.]"),  # one leg not printed
    ("1,617.62", "[.]"),  # total not printed
    ("Fixed Price Issue", "Book Built Issue"),
    ("1,294.83 LAKHS", "1,294.83"),  # a leg with no unit
])
def test_the_legs_stay_blank_without_proof(old, new):
    got = headline(META.replace(old, new))
    assert got.get("fresh_issue_amount") is None
    assert got.get("ofs_amount") is None


def test_a_leg_printed_in_another_unit_is_refused():
    split = {"fresh": 1000000, "ofs": 500000}
    read = cover_share_split.read_fixed_price_amounts("10.00 LAKHS 5.00 LAKHS 15.00", split, 1.0)
    assert read == ({"fresh": 10.0, "ofs": 5.0, "total": 15.0}, "lakh")
    assert cover_share_split.read_fixed_price_amounts("10.00 LAKHS 5.00 CRORES 15.00 LAKHS", split, 1.0) is None


def test_a_draft_cover_with_no_amounts_says_the_price_is_not_determined():
    text = META.replace("77/-", "[.]").replace("1,617.62", "[.]").replace("1,294.83", "[.]").replace("322.78", "[.]")
    emit = E.Emitter("x")
    fresh_only = text.split(", COMPRISING")[0] + ". THE ENTIRE ISSUE IS A FRESH ISSUE. OFFER FOR SALE: NIL"
    E.extract_offering_headline([(0, fresh_only)], emit, "SME", "lakhs", doc_type="RHP")
    field = emit.fields["fresh_issue_amount"]
    assert field.get("value") is None
    assert "unit_unknown" not in str(field)


def test_a_total_that_is_not_shares_x_price_is_reported_as_refused_not_as_unprinted():
    fresh_only = META.split(", COMPRISING")[0].replace("1,617.62", "1,161.76") \
        + ". THE ENTIRE ISSUE IS A FRESH ISSUE. OFFER FOR SALE: NIL"
    emit = E.Emitter("x")
    E.extract_offering_headline([(0, fresh_only)], emit, "SME", "lakhs", doc_type="PROSPECTUS")
    field = emit.fields["fresh_issue_amount"]
    assert field.get("value") is None
    assert "aggregate withheld" in str(field) and "no aggregate amount printed" not in str(field)
