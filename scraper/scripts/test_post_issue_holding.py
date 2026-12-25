"""Promoter and group holding after the issue (row E-post-issue-holding).

Every figure and quoted line is copied from the named filing (NSE, BSE and SEBI documents listed
on ipodhan.com, read 24 Dec 2026).
"""
import pytest

import post_issue_holding as pih


def holding(pre_shares, pre_pct, post_shares=None, post_pct=None, page=0):
    return {"page": page, "rows": [{"holderClass": "Promoter and promoter group", "sharesPre": pre_shares,
                                    "pctPre": pre_pct, "sharesPost": post_shares, "pctPost": post_pct}]}


def facts(pre=None, post=None, total=None, fresh=None, ofs=None, sellers=None):
    return {"shares_pre_issue": pre, "shares_post_issue": post,
            "offer": {"total": total, "fresh": fresh, "ofs": ofs}, "sellers": sellers}


def seller(kind, shares):
    return {"holderType": kind, "sharesOffered": shares}


# Augmont Enterprises prospectus: cover sellers, issue table, holding table page 126.
AUGMONT = dict(pre=83505486, post=91373505, total=10469540, fresh=7868019, ofs=2601521,
               sellers=[seller("PROMOTER", 880710), seller("PROMOTER", 880710), seller("PROMOTER", 840101)])


def test_a_prospectus_without_the_figure_is_worked_out():
    a = pih.decide("PROSPECTUS", [], holding(77448478, 92.75), facts(**AUGMONT))
    assert (a["state"], a["post"]) == ("VALUE", 81.91)


def test_only_promoter_and_group_sellers_are_taken_off():
    # Gaja prospectus: five "other" sellers; page 58 prints 54.23% for 76,470,184 shares.
    sellers = [seller("PROMOTER", 1834375), seller("PROMOTER", 1250000), seller("PROMOTER_GROUP", 625000),
               seller("OTHER", 1171875), seller("OTHER", 587500), seller("OTHER", 312500),
               seller("OTHER", 312500), seller("OTHER", 156250)]
    a = pih.decide("PROSPECTUS", [], holding(80179559, 71.03),
                   facts(112885230, 141010230, 34375000, 28125000, 6250000, sellers))
    assert (a["state"], a["post"]) == ("VALUE", 54.23)


def test_a_seller_list_that_does_not_add_up_gives_nothing():
    partial = dict(AUGMONT, sellers=AUGMONT["sellers"][:2])
    a = pih.decide("PROSPECTUS", [], holding(77448478, 92.75), facts(**partial))
    assert (a["state"], a["post"]) == ("MISSED", None)


def test_a_fresh_issue_only_needs_no_seller_list():
    # Shree Balajee Tapes prospectus prints 72.30%.
    a = pih.decide("PROSPECTUS", [], holding(3957000, 98.37), facts(4022500, 5473300, 1450800, 1450800))
    assert a["post"] == 72.3


def test_an_offer_document_without_the_count_after_the_issue_is_never_worked_out():
    a = pih.decide("RHP", [], holding(77448478, 92.75), facts(**dict(AUGMONT, post=None)))
    assert (a["state"], a["post"]) == ("MISSED", None)


def test_an_offer_document_with_printed_counts_is_worked_out():
    # A J Packaging RHP prints both counts; its own sentence says 66.07%.
    sellers = [seller("PROMOTER", 250000)]
    a = pih.decide("RHP", [], holding(7190395, 92.72), facts(7755245, 10505245, 3000000, 2750000, 250000, sellers))
    assert (a["state"], a["post"]) == ("VALUE", 66.07)
    assert a["detail"].startswith("worked out")


def test_the_printed_figure_comes_first():
    # Dhoot prints 82.77 (its two rows added); the counts give 82.78.
    a = pih.decide("PROSPECTUS", [], holding(188456112, 100.0, 169318510, 82.77),
                   facts(188467612, 204548057, 35218047, 16080445, 19137602))
    assert (a["state"], a["post"]) == ("VALUE", 82.77)


def test_a_printed_percentage_that_contradicts_its_own_counts_is_refused():
    # Airpro prospectus pages 80 and 85: 84,22,720 shares "68.12 % of the Post-Offer" capital of 1,25,01,970.
    a = pih.decide("PROSPECTUS", [], holding(9102720, 95.0, 8422720, 68.12),
                   facts(9581970, 12501970, 3600000, 2920000, 680000))
    assert a["state"] == "REFUSED"


# Meta Tech Ventures prospectus, pages 62 and 115.
META = [(61, "Post completion of the Issue, our Promoters will continue to hold approximately 65.45% of our post-Issue Equity Share"),
        (114, "Promoter Group (B)\n     Total Promoters & Promoters Group (A+B) *               56,24,985         89.68%         52,05,785       65.45%\n"
              "approximately 65.45% of the post-IPO issued")]
# Matangi Rubber prospectus: the promoter group table's combined row.
MATANGI = [(90, "Promoter Group (B)\n Total (A+B)                                     1,85,37,594             81.11               1,71,72,444             60.01")]


def test_the_combined_row_the_table_reader_missed_is_read():
    a = pih.decide("PROSPECTUS", MATANGI, None, facts(22855450, 28617281))
    assert (a["state"], a["pre"], a["post"]) == ("VALUE", 81.11, 60.01)


def test_the_combined_row_stands_on_a_sentence_when_the_totals_are_unread():
    a = pih.decide("PROSPECTUS", META, None, facts())
    assert a["post"] == 65.45


def test_a_combined_row_that_disagrees_with_the_share_counts_is_not_read():
    a = pih.decide("PROSPECTUS", MATANGI, None, facts(22855450, 26000000))
    assert a["post"] is None


# Dasra Healthcare RHP (fixed price): the only statement of the figure is a sentence.
DASRA = [(44, "Following the completion of the Issue, our Promoters and members of our Promoter\n"
              "Group will continue to hold approximately 67.19 % of our post-Issue Equity Share Capital.")]


def test_a_sentence_figure_inside_the_share_counts_is_read():
    a = pih.decide("RHP", DASRA, holding(7678800, 100.0), facts(7678800, 11428800, 3750000, 3750000))
    assert (a["state"], a["post"]) == ("VALUE", 67.19)


def test_a_sentence_figure_the_share_counts_cannot_give_is_not_read():
    # Shreyas Fabtech's RHP says "upto 72.97%"; its own counts give 71.97%.
    pages = [(60, "After completion of the Issue, our Promoters and Promoter Group will collectively own upto 72.97% of the post Issue")]
    a = pih.decide("RHP", pages, holding(14837553, 99.96), facts(14842953, 20614953, 5772000, 5772000))
    # The ceiling is not taken; the printed counts give the figure.
    assert (a["post"], a["detail"].startswith("worked out")) == (71.97, True)


# An unpriced mainboard RHP: the cover's price and the post-issue cells are placeholders.
UNPRICED = [(0, "INITIAL PUBLIC OFFER OF EQUITY SHARES FOR CASH AT A PRICE OF \u20b9[\u25cf] PER EQUITY SHARE"),
            (99, "Shareholding of our Promoters and Promoter Group\nPre-Offer   Post-Offer shareholding\n"
                 "Total (A+B)   4,641.89   73.22   [\u25cf]   [\u25cf]")]


def test_a_ceiling_is_not_a_printed_figure():
    # An "upto" sentence states a ceiling; with an offer for sale it can pass the share-count bounds.
    page = [(3, "our Promoters and Promoter Group will collectively hold upto 84.00% of the post Issue capital")]
    a = pih.decide("PROSPECTUS", page, holding(77448478, 92.75), facts(**AUGMONT))
    assert (a["state"], a["post"]) == ("VALUE", 81.91)


def test_the_pre_issue_figure_keeps_its_own_page():
    page = [(3, "our Promoters and Promoter Group will collectively hold 81.91% of the post Issue capital")]
    a = pih.decide("RHP", page, holding(77448478, 92.75, page=7), facts(**AUGMONT))
    assert (a["page"], a["pre_page"]) == (3, 7)


def test_an_unpriced_offer_document_says_the_figure_awaits_the_price():
    a = pih.decide("RHP", UNPRICED, holding(46418900, 73.22), facts())
    assert (a["state"], a["detail"]) == ("AWAITS", pih.AWAITS_PRICE)


def test_a_priced_document_with_a_blank_cell_is_only_a_miss():
    a = pih.decide("RHP", UNPRICED[1:], holding(46418900, 73.22), facts())
    assert a["state"] == "MISSED"


def test_the_extractor_emits_the_figure():
    import extract_filing

    out = extract_filing.run([(n, t) for n, t in META], "PROSPECTUS", "meta.pdf",
                             tables_for_page=lambda _i: [])
    assert out["fields"]["promoter_group_holding_post_pct"]["value"] == 65.45


# A J Packaging RHP page 85: the columns after the issue are still to be decided.
def test_the_total_row_gives_the_holding_before_the_issue():
    pages = [(84, "Promoter Group\nTotal Promoter & Promoter Group 71,90,395 92.72 [\u25cf] [\u25cf]\nShareholding")]
    a = pih.decide("RHP", pages, None, facts(pre=7755245))
    assert (a["pre"], a["pre_page"]) == (92.72, 84)


# Shreyas Fabtech RHP page 102.
def test_an_a_plus_b_total_row_is_proven_by_the_share_count():
    pages = [(101, "B) Promoter Group\nTotal (A+B) 1,48,37,553 99.96 1,48,37,553 [\u25cf]")]
    assert pih.decide("RHP", pages, None, facts(pre=14842953))["pre"] == 99.96
    assert pih.decide("RHP", pages, None, facts(pre=20000000))["pre"] is None


# Apar Advertisers RHP page 40.
def test_an_expected_to_hold_sentence_after_completion_is_read():
    pages = [(39, "Following the completion of the Issue, our Promoters and Promoter Group are expected to collectively"
                  " hold approximately\n73.72 % of our outstanding Equity Shares.")]
    a = pih.decide("RHP", pages, holding(1000000, 100.0), facts(1000000, 1356400, 356400, 356400))
    assert (a["state"], a["post"]) == ("VALUE", 73.72)


# Airpro prospectus page 80: A plus B there is promoters plus the top ten PUBLIC holders.
def test_an_a_plus_b_total_of_something_else_is_not_the_holding():
    pages = [(79, "Promoter Group\nTotal (A) 91,02,720 95.00\nB) Additional Top 10 Public Shareholders\n"
                  "Total (B) 4,79,250 5.00\nTotal (A+B) 95,81,970 100.00")]
    assert pih.decide("RHP", pages, None, facts(pre=9581970))["pre"] is None


def test_a_share_of_the_voting_rights_on_a_diluted_basis_is_not_the_holding():
    pages = [(9, "Upon completion of the Issue, our Promoters and Promoter Group will collectively hold 55.00% of the"
                 " voting rights on a fully diluted basis.")]
    assert pih.decide("RHP", pages, holding(600000, 60.0), facts(1000000, 1200000, 200000, 200000))["detail"] != "printed in a sentence"


# The same Airpro table with its after-issue percentage printed to match its own counts.
def test_the_pre_and_post_total_of_something_else_is_not_the_holding():
    pages = [(79, "Promoter Group\nTotal (A) 91,02,720 95.00 84,22,720 67.37\nB) Additional Top 10 Public Shareholders\n"
                  "Total (B) 4,79,250 5.00 4,79,250 3.83\nTotal (A+B) 95,81,970 100.00 89,01,970 71.20")]
    a = pih.decide("PROSPECTUS", pages, holding(9102720, 95.0), facts(pre=9581970, post=12501970))
    assert (a["pre"], a["post"]) == (95.0, None)


# Most filings head the public block "Additional Top 10 Shareholders", with a "Promoter Group" sub-heading in part A.
def test_a_promoter_group_sub_heading_inside_part_a_does_not_make_part_b_the_group():
    pages = [(9, "Promoters\nPromoter Group\n2. Y 1,02,720 1.07 1,02,720 0.82\nTotal (A) 91,02,720 95.00 84,22,720 67.37\n"
                 "Additional Top 10 Shareholders\nTotal (B) 4,79,250 5.00 4,79,250 3.83\n"
                 "Total (A+B) 95,81,970 100.00 89,01,970 71.20")]
    a = pih.decide("PROSPECTUS", pages, None, facts(pre=9581970, post=12501970))
    assert (a["pre"], a["post"]) == (None, None)


# Transline Technologies RHP p117: each part has its own total, and the top ten holders follow.
TRANSLINE = ("Promoters\nSub Total (A) 60,447,460 67.41% [●] [●] [●] [●]\nMembers of the Promoter Group^^\n"
             "Ram Kumar Goel 375,000 0.42% [●] [●] [●] [●]\nRikhi Ram Gupta 20,000 0.02% [●] [●] [●] [●]\n"
             "Arun Gupta HUF 2,658,700 2.96% [●] [●] [●] [●]\nSub Total (B) 3,053,700 3.40% [●] [●] [●] [●]\n"
             "Additional Top 10 Shareholders (other than our Promoters and members of the Promoter Group)\n"
             "Sub Total (C) 14,966,464 16.69% [●] [●] [●] [●]")


def test_the_two_part_totals_give_the_holding_before_the_issue():
    a = pih.decide("RHP", [(116, TRANSLINE)], None, facts(pre=89675000))
    assert (a["pre"], a["pre_page"], a["post"]) == (70.81, 116, None)


def test_part_totals_need_the_share_count_and_a_promoter_group_part_b():
    assert pih.decide("RHP", [(116, TRANSLINE)], None, facts())["pre"] is None
    public = TRANSLINE.replace("Members of the Promoter Group^^", "Public shareholders")
    assert pih.decide("RHP", [(116, public)], None, facts(pre=89675000))["pre"] is None


# Each table adds up, so only the guard named beside it refuses it. A alone is 40% of 1,00,00,000 shares.
_A = "Total (A) 40,00,000 40.00%\n"
_B = "(B) Promoter Group\nY 5,00,000 5.00%\nTotal (B) 5,00,000 5.00%\n"
_PUBLIC = "Additional Top 10 Shareholders\n"


@pytest.mark.parametrize("text", [
    # A running total printed as part (B), Mahamaya's print style with a group that holds shares.
    _A + "(B) Promoter Group\nY 5,00,000 5.00%\nTotal (B) 45,00,000 45.00%\n" + _PUBLIC,
    _A + "(B) Non-\n" + _B[4:] + _PUBLIC,
    _A + _B + "(C) Other Members of the Promoter Group\nX 20,00,000 20.00%\n" + _PUBLIC,
    _A + _B,
])
def test_part_totals_that_are_not_the_whole_group_are_refused(text):
    assert pih.decide("RHP", [(25, text)], None, facts(pre=10000000))["pre"] is None


def test_part_totals_whose_rows_add_up_are_read():
    assert pih.decide("RHP", [(25, _A + _B + _PUBLIC)], None, facts(pre=10000000))["pre"] == 45.0
