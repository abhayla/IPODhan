"""E-aequs-ofs-wrong-after-reread: the offer sentence wraps, so the total was skipped and one seller's
"100,000 EQUITY SHARES" leg was read as the whole offer for sale (RATIOS_AEQUS.zip, cover page)."""
from extract_filing import _prose_ofs_shares_line

AEQUS = [
    "AGGREGATING UP TO 6,700.00 MILLION (THE FRESH ISSUE) AND AN OFFER FOR SALE OF UP TO 20,307,393 EQUITY",
    "SHARES BEARING FACE VALUE OF 10 EACH, COMPRISING AN OFFER FOR SALE OF UP TO 100,000 EQUITY SHARES BEARING",
]


def test_total_that_wraps_is_read_not_the_first_seller_leg():
    assert _prose_ofs_shares_line(AEQUS) == (20307393.0, 0)


def test_a_seller_leg_alone_is_never_the_offer_for_sale():
    assert _prose_ofs_shares_line(
        ["MILLION, COMPRISING AN OFFER FOR SALE OF UP TO 100,000 EQUITY SHARES BEARING"]) == (None, -1)


def test_a_leg_whose_comprising_ends_the_previous_line_is_skipped():
    assert _prose_ofs_shares_line(
        ["AGGREGATING TO [.] MILLION, COMPRISING AN", "OFFER FOR SALE OF UP TO 100,000 EQUITY SHARES"]) == (None, -1)


def test_a_second_seller_leg_is_not_taken_when_the_total_is_unreadable():
    assert _prose_ofs_shares_line(
        ["MILLION, COMPRISING AN OFFER FOR SALE OF UP TO 100,000 EQUITY SHARES BY A,",
         "AN OFFER FOR SALE OF UP TO 200,000 EQUITY SHARES BY B"]) == (None, -1)


def test_a_sentence_on_one_line_still_reads():
    assert _prose_ofs_shares_line(["AND AN OFFER FOR SALE OF UP TO 11,848,340 EQUITY SHARES"]) == (11848340.0, 0)
