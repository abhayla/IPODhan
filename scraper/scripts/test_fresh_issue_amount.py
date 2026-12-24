"""Run: python3 -m pytest scraper/scripts/test_fresh_issue_amount.py"""
import extract_filing as ef
import fresh_issue_amount as f

# Travelstack Tech RHP, pages 13 and 73.
DEFINITION = ("Fresh Issue The fresh issue of up to [●] Equity Shares of face value ₹ 1 each by our Company aggregating\n"
              "up to ₹ 2,000.00 million, to be issued by our Company as part of the Offer")
THE_OFFER = ("THE OFFER\nThe following table summarizes the Offer:\nOffer of Equity Shares aggregating up to ₹ [●] million which comprises\n"
             "Fresh Issue (1) [●] Equity Shares of face value ₹ 1 each aggregating up to ₹ 2,000.00 million\n"
             "Offer for Sale(2) Up to 26,437,236 Equity Shares of face value ₹ 1 each aggregating up to ₹ [●] million")
PAGES = [(12, DEFINITION), (72, THE_OFFER)]


def test_an_amount_stated_in_definitions_and_the_offer_is_read():
    assert f.read(PAGES) == {"value": 2000.0, "unit": "million", "page": 12}


def test_one_statement_or_two_different_ones_give_nothing():
    assert f.read(PAGES[:1])["reason"] == "fresh_issue_amount_stated_once"
    assert f.read(PAGES + [(90, DEFINITION.replace("2,000.00", "2,500.00"))])["reason"] == "fresh_issue_amounts_differ_between_pages"


def test_the_total_the_offer_for_sale_and_a_placement_are_not_the_fresh_issue():
    for line in ("Fresh Issue and Offer for Sale of Equity Shares aggregating up to ₹ 9,000.00 million",
                 "Fresh Issue [●] Equity Shares. Pre-IPO Placement of Equity Shares aggregating up to ₹ 400.00 million",
                 "Fresh Issue of [●] Equity Shares and an Offer for Sale aggregating up to ₹ 700.00 million"):
        assert f.read([(1, line), (2, "THE OFFER\n" + line)])["reason"] == "fresh_issue_amount_not_stated_in_body", line


def test_an_amount_a_placement_may_still_reduce_is_left_blank():
    note = "If the Pre-IPO Placement is undertaken, the size of the Fresh Issue will be reduced to that extent."
    assert f.read(PAGES + [(80, note)])["reason"] == "fresh_issue_reducible_by_pre_ipo_placement"
    done_not = note + " Our Company is not contemplating a pre-IPO placement."
    assert f.read(PAGES + [(80, done_not)])["value"] == 2000.0


def test_only_a_final_document_without_a_cover_amount_is_filled():
    emit = ef.Emitter("t")
    ef._fresh_issue_from_body(PAGES, emit, "RHP", "millions")
    assert emit.fields["fresh_issue_amount"]["value"] == 2000.0
    ef._fresh_issue_from_body(PAGES, emit, "RHP", "lakhs")  # already read: never replaced
    assert emit.fields["fresh_issue_amount"]["value"] == 2000.0
    for doc_type, unit in (("DRHP", "millions"), ("RHP", None)):
        emit = ef.Emitter("t")
        ef._fresh_issue_from_body(PAGES, emit, doc_type, unit)
        assert "fresh_issue_amount" not in emit.fields


def test_a_shareholders_limit_is_not_the_fresh_issue():
    blank = "Fresh Issue of up to 40,00,000 Equity Shares aggregating up to ₹ [●] lakhs"
    limit = "Our shareholders authorised the Fresh Issue of Equity Shares aggregating up to ₹ 5,000.00 lakhs."
    assert "value" not in f.read([(1, blank), (2, "THE ISSUE\n" + blank + "\n" + limit), (9, limit)])
    assert "value" not in f.read([(2, "THE ISSUE\n" + limit), (9, limit)])


def test_an_amount_reduced_from_the_fresh_issue_by_a_placement_is_left_blank():
    note = "The amount raised pursuant to the Pre-IPO Placement will be reduced from the Fresh Issue."
    assert f.read(PAGES + [(80, note)])["reason"] == "fresh_issue_reducible_by_pre_ipo_placement"


def test_wider_wordings_of_a_limit_and_of_a_reduction_leave_it_blank():
    blank = "Fresh Issue of up to 40,00,000 Equity Shares aggregating to [●] lakhs"
    limit = "The Fresh Issue of Equity Shares aggregating up to ₹ 5,000.00 lakhs has been authorised by a resolution of our Board."
    assert "value" not in f.read([(1, limit), (2, "THE ISSUE\n" + limit)])
    assert "value" not in f.read([(1, blank), (2, "THE ISSUE\n" + limit), (9, limit)])
    for note in ("We may consider a Pre-IPO Placement of up to ₹ 400.00 million. If undertaken, the amount raised will be reduced from the Fresh Issue.",
                 "The amount will be deducted from the Fresh Issue.",
                 "It will be reduced from the amount of the Fresh Issue."):
        pages = PAGES + [(70, "Our Company may consider a Pre-IPO Placement."), (80, note)]
        assert f.read(pages)["reason"] == "fresh_issue_reducible_by_pre_ipo_placement", note
