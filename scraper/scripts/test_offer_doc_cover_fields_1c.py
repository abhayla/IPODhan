"""E-DOC-pr1c item 5: dates, cover price and allocation a final prospectus prints and the reader missed.

Real page text of three prospectuses (tests/fixtures/offer-terms/*.meta.json names each source). The
expected values are the ones in tests/doc-readers/answers/, read from the documents themselves.
"""

import json
import os

import pytest

import extract_filing as ef

_FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "offer-terms")


def _fields(short, doc_type="PROSPECTUS"):
    with open(os.path.join(_FIXTURES, "%s-prospectus-pages.json" % short), encoding="utf-8") as fh:
        pages = [(i, t) for i, t in json.load(fh)]
    return ef.run(pages, doc_type, short)["fields"]


def _value(fields, name):
    return (fields.get(name) or {}).get("value")


@pytest.mark.parametrize("short,open_date,close_date", [
    ("amagi", "2026-01-13", "2026-01-16"),
    ("hd-fire", "2026-10-13", "2026-10-15"),
    ("meta-tech", "2026-12-15", "2026-12-17"),
])
def test_bid_dates_are_read(short, open_date, close_date):
    f = _fields(short)
    assert (_value(f, "open_date"), _value(f, "close_date")) == (open_date, close_date)


@pytest.mark.parametrize("short,price,face", [
    ("amagi", 361, 5),
    ("hd-fire", 271, 5),
    ("meta-tech", 77, 10),
])
def test_cover_price_and_face_value_are_read(short, price, face):
    f = _fields(short)
    assert (_value(f, "price_band_floor"), _value(f, "price_band_cap"), _value(f, "face_value")) == (
        price, price, face)


@pytest.mark.parametrize("short,split", [("amagi", (75, 15, 10)), ("hd-fire", (50, 15, 35))])
def test_allocation_stated_in_the_past_tense_is_read(short, split):
    f = _fields(short)
    assert (_value(f, "qib_pct"), _value(f, "nii_pct"), _value(f, "retail_pct")) == split


def test_two_different_opening_dates_are_blank():
    text = ("the date on which the Designated Intermediaries started accepting Bids, being Tuesday, "
            "January 13, 2026. BID/OFFER OPENED ON Wednesday, January 14, 2026")
    f = ef.run([(0, text)], "PROSPECTUS", "x")["fields"]
    assert _value(f, "open_date") is None


def test_the_anchor_bidding_day_is_not_the_opening_date():
    text = ("Anchor Investor Bid/Offer Period one Working Day prior to the Bid/Offer Opening Date "
            "i.e., March 13, 2026, on which Bids by Anchor Investors were submitted")
    f = ef.run([(0, text)], "PROSPECTUS", "x")["fields"]
    assert _value(f, "open_date") is None


def test_unfilled_draft_dates_are_blank():
    text = ("the date on which the Designated Intermediaries shall start accepting Bids, being "
            "[\u25cf]. Bid/Offer Opening Date [\u25cf]")
    f = ef.run([(0, text)], "DRHP", "x")["fields"]
    assert _value(f, "open_date") is None


def test_a_share_count_split_by_the_scan_is_refused_not_stored_as_28():
    """Travelstack's advertisement prints 28,61,460 shares; the scan reads "28 1 .6 1 .460" and the live
    page showed "Total shares held: 28". The scan also lost this row's serial "1.", which the row
    reader needs, so the test puts it back."""
    with open(os.path.join(_FIXTURES, "travelstack-price-band-ad-pages.json"), encoding="utf-8") as fh:
        pages = [(i, t.replace("Vaibhav Aggarwal 28 1", "1. Vaibhav Aggarwal 28 1")) for i, t in json.load(fh)]
    f = ef.run(pages, "PRICE_BAND_AD", "travelstack")["fields"]
    assert _value(f, "promoter_shares_held") is None
    assert f["promoter_shares_held"]["state"] == "REFUSED"
    assert (_value(f, "promoter_holding_pre_pct"), _value(f, "promoter_holding_post_pct_at_cap")) == (None, None)


def _vidya_rows():
    with open(os.path.join(_FIXTURES, "vidya-wires-bid-table-lines.json"), encoding="utf-8") as fh:
        return ef.bid_windows(json.load(fh))[0]


def test_a_bid_row_that_is_only_the_tail_of_a_wrapped_label_is_left_out():
    activities = [r["activity"] for r in _vidya_rows()]
    assert not [a for a in activities if a.startswith(("other than", "Banking"))]
    assert "Submission of Physical Applications (Syndicate Non-Retail, Non-Individual Applications)" in activities


def test_bid_windows_are_printed_the_same_way_whatever_the_scan_did_to_the_times():
    assert {r["window"] for r in _vidya_rows()} == {
        "Only between 10.00 a.m. and 5.00 p.m. IST",
        "Only between 10.00 a.m. and up to 3.00 p.m. IST",
        "Only between 10.00 a.m. and up to 12.00 p.m. IST",
        "Only between 10.00 a.m. and up to 4.00 p.m. IST",
        "Only between 10.00 a.m. and up to 5.00 p.m. IST",
    }


def test_a_label_whose_spaces_the_scan_lost_is_left_out():
    lines = [
        "Submission of Bids (other than Bids from Anchor Investors)",
        "SubmissionofElectronicApplications(OnlineASBAthrough3-in-1accounts) Only between 10.00 a.m. and up to 5.00 p.m. IST",
        "Submission of. Electronic Applications (Syndicate Non-Retail) Only between 10.00.a.m. and up to 3.00 p m IST",
    ]
    rows, _anchor = ef.bid_windows(lines)
    assert rows == [{"activity": "Submission of Electronic Applications (Syndicate Non-Retail)",
                     "window": "Only between 10.00 a.m. and up to 3.00 p.m. IST"}]


def test_the_upi_cut_off_is_read_from_a_past_tense_prospectus_sentence():
    # Printed on the cover of the Amagi Media Labs prospectus.
    text = "**The UPI mandate end time and date was at 5:00 p.m. on the Bid/Offer Closing Date."
    fields = ef.run([(0, text)], "PROSPECTUS", "amagi")["fields"]
    assert _value(fields, "upi_cutoff_time") == "17:00"


def test_an_offer_for_sale_only_cover_is_never_read_as_a_fresh_issue():
    # HD Fire's cover table: type "Offer for Sale", fresh issue "Not applicable".
    f = _fields("hd-fire")
    assert _value(f, "issue_structure") == "OFS_ONLY"
    assert _value(f, "fresh_issue_amount") == 0
    assert _value(f, "ofs_shares") == 26284500
    # The page captures carry no "in million" statement, so the amount may be blank here.
    assert _value(f, "ofs_amount") in (None, pytest.approx(7121.32))


def test_the_dates_of_an_earlier_rights_issue_are_never_read_as_the_bid_dates():
    # Printed in the Jio Platforms RHP's table of the promoter's 2020 rights issue.
    text = ("Type of issue Rights issue Issue opening date May 20, 2020 "
            "Issue closing date June 3, 2020")
    f = ef.run([(0, text)], "RHP", "jio")["fields"]
    assert (_value(f, "open_date"), _value(f, "close_date")) == (None, None)


def _dates(text):
    f = ef.run([(0, text)], "RHP", "x")["fields"]
    return _value(f, "open_date"), _value(f, "close_date")


def test_side_by_side_date_labels_never_give_the_anchor_day_as_a_bid_date():
    # Page 2 of the A J Packaging RHP: three labels in one row, three dates in the next.
    text = ("BID / OFFER PROGRAMME\nAnchor Investor Bidding Date^: Bid / Offer Opens on*: Bid / Offer Closes on **:\n"
            "Monday, November 30, 2026 Tuesday, December 01, 2026 Thursday, December 03, 2026")
    assert _dates(text) == (None, None)


def test_the_anchor_bid_opening_is_not_the_opening_date():
    assert _dates("ANCHOR INVESTOR BID/ISSUE OPENS ON: WEDNESDAY, DECEMBER 2, 2026")[0] is None


def test_an_earlier_issue_that_opened_is_not_the_bid_date():
    assert _dates("The rights Issue opened on March 3, 2019 and was subscribed.") == (None, None)


def test_a_prospectus_programme_in_the_past_tense_is_still_read():
    assert _dates("ISSUE PROGRAMME ISSUE OPENED ON: DECEMBER 07, 2026 ISSUE CLOSED ON: DECEMBER 09, 2026") == (
        "2026-12-07", "2026-12-09")


def test_a_footnoted_offer_for_sale_count_is_not_read_as_a_fresh_issue_only():
    text = ("INITIAL PUBLIC OFFER OF UP TO 10,000,000^ EQUITY SHARES OF FACE VALUE OF \u20b910 EACH FOR CASH AT A "
            "PRICE OF \u20b9100 PER EQUITY SHARE AGGREGATING TO \u20b9 1,000.00 MILLION COMPRISING A FRESH ISSUE AND AN "
            "OFFER FOR SALE OF 6,000,000^ EQUITY SHARES. Offer for Sale Not Applicable (\u20b9 in million)")
    f = ef.run([(0, text)], "PROSPECTUS", "x")["fields"]
    assert _value(f, "issue_structure") != "FRESH_ONLY"
    assert _value(f, "ofs_amount") != 0


def test_a_past_tense_header_row_never_gives_the_anchor_day_as_the_closing_date():
    text = ("BID/OFFER PROGRAMME ANCHOR INVESTOR BIDDING DATE: BID/OFFER OPENED ON: BID/OFFER CLOSED ON: "
            "MONDAY, NOVEMBER 30, 2026 TUESDAY, DECEMBER 1, 2026 THURSDAY, DECEMBER 3, 2026")
    assert _dates(text) == (None, None)


@pytest.mark.parametrize("label", ["ANCHOR INVESTOR* ", "ANCHOR INVESTORS: ", "ANCHOR INVESTOR PORTION "])
def test_an_anchor_label_with_marks_or_more_words_is_not_the_opening_date(label):
    assert _dates(label + "BID/OFFER OPENS ON: WEDNESDAY, DECEMBER 2, 2026")[0] is None


# The cover text of two real red herring prospectuses whose offer table the reader cannot resolve:
# Tonbo wraps the type cell ("Offer for Not ... / Sale applicable"), Hexagon titles it "PUBLIC OFFER".
_UNREADABLE_TABLES = {
    "tonbo": (12174046, (
        "DETAILS OF THE OFFER TO PUBLIC \nFRESH \nOFFER FOR SALE \nTYPE ISSUE TOTAL OFFER SIZE ELIGIBILITY AND "
        "SHARE RESERVATION \nSIZE \nSIZE \nOffer for Not Up to 12,174,046 Equity Up to 12,174,046 The Offer is being made \n"
        "Sale applicable Shares of face value of 2 Equity Shares of face \n"
        "INITIAL PUBLIC OFFER OF UP TO 12,174,046 EQUITY SHARES OF FACE VALUE OF 2 EACH OF TONBO IMAGING INDIA "
        "LIMITED FOR CASH AT A PRICE OF [●] PER EQUITY SHARE AGGREGATING TO [●] MILLION THROUGH AN OFFER FOR SALE "
        "(THE OFFER) OF UP TO 1,150,000 EQUITY SHARES")),
    "hexagon": (30859704, (
        "DETAILS OF THE PUBLIC OFFER \nTYPE FRESH ISSUE OFFER FOR TOTAL OFFER ELIGIBILITY \nSIZE SALE SIZE SIZE \n"
        "Up to 30,859,704 Up to 30,859,704 \nOffer for sale Not Applicable value of 1 each face value of 1 \n"
        "INITIAL PUBLIC OFFERING OF UP TO 30,859,704 EQUITY SHARES OF FACE VALUE OF 1 EACH OF HEXAGON NUTRITION "
        "LIMITED FOR CASH AT A PRICE OF [●] PER EQUITY SHARE AGGREGATING UP TO [●] MILLION THROUGH AN OFFER FOR SALE "
        "(THE OFFER), COMPRISING UP TO 1,536,477 EQUITY SHARES")),
}


@pytest.mark.parametrize("name", sorted(_UNREADABLE_TABLES))
def test_the_offer_sentence_alone_proves_an_offer_for_sale_only(name):
    shares, cover = _UNREADABLE_TABLES[name]
    f = ef.run([(0, cover)], "RHP", name)["fields"]
    assert (_value(f, "issue_structure"), _value(f, "shares_at_cap"), _value(f, "ofs_shares")) == (
        "OFS_ONLY", 0, shares)


def test_an_offer_sentence_that_also_names_a_fresh_issue_is_not_offer_for_sale_only():
    cover = (
        "INITIAL PUBLIC OFFER OF UP TO 10,000,000 EQUITY SHARES OF FACE VALUE OF 2 EACH FOR CASH AT A PRICE OF [●] "
        "THROUGH AN OFFER FOR SALE OF UP TO 4,000,000 EQUITY SHARES AND A FRESH ISSUE OF UP TO 6,000,000 EQUITY "
        "SHARES. Offer for Sale: see below. Not applicable.")
    f = ef.run([(0, cover)], "RHP", "mixed")["fields"]
    assert (_value(f, "issue_structure"), _value(f, "shares_at_cap"), _value(f, "ofs_shares")) == (None, None, None)


@pytest.mark.parametrize("cover", [
    # The sentence is cut at "OF WHICH" before it reaches the fresh issue.
    "INITIAL PUBLIC OFFER OF UP TO 10,000,000 EQUITY SHARES OF FACE VALUE OF 2 EACH FOR CASH THROUGH AN OFFER "
    "FOR SALE OF UP TO 4,000,000 EQUITY SHARES, OF WHICH 100,000 BY X, AND A FRESH ISSUE OF UP TO 6,000,000 "
    "EQUITY SHARES.",
    # The offer table says fresh, the sentence says offer for sale: neither is taken.
    "DETAILS OF THE OFFER TO PUBLIC \nTYPE FRESH ISSUE TOTAL ELIGIBILITY \nFresh Issue Up to 10,000,000 Not applicable \n"
    "INITIAL PUBLIC OFFER OF UP TO 10,000,000 EQUITY SHARES OF FACE VALUE OF 2 EACH FOR CASH THROUGH AN OFFER "
    "FOR SALE.",
])
def test_an_offer_sentence_is_not_trusted_against_other_cover_evidence(cover):
    f = ef.run([(0, cover)], "RHP", "x")["fields"]
    assert _value(f, "issue_structure") != "OFS_ONLY"
    assert _value(f, "ofs_shares") is None
