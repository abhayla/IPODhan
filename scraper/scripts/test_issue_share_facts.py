"""Share counts of "The Issue" table (document reading PR 3a). Page texts are real pdfplumber
captures of six documents; expected values were written from the documents before the reader."""
import json
import pathlib
import unittest

from issue_share_facts import _BLANK_PART_RX, read_issue_share_facts

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "issue-share-facts"


def pages_of(doc):
    captured = json.loads((FIXTURES / (doc + ".json")).read_text(encoding="utf-8"))["pages"]
    last = max(int(p) for p in captured)
    # The extractor's own shape: (page index from 0, text).
    return [(n - 1, captured.get(str(n), "")) for n in range(1, last + 1)]


def read(doc):
    return {k: v["value"] for k, v in read_issue_share_facts(pages_of(doc)).items() if "value" in v}


class IssueShareFactsTest(unittest.TestCase):
    def test_the_printed_net_offer_is_read_where_the_category_counts_are_blank(self):
        # Shriram Food Industry RHP p79: counts per category are dots, the net offer is printed.
        page = "\n".join([
            "THE OFFER",
            "Offer of Equity Shares Offer of up to 2,64,00,000 Equity Shares",
            "Fresh Issue Up to 2,12,00,000 Equity Shares, aggregating up to [\u25cf]",
            "Offer for Sale Up to 52,00,000 Equity Shares, aggregating up to [\u25cf]",
            "Employee Reservation Portion Up to 1,00,000 Equity Shares, aggregating",
            "Net Offer Up to 2,63,00,000 Equity Shares of face value of Rs 10",
            "A) QIB Portion Not more than [\u25cf] Equity Shares",
            "Equity Shares outstanding prior to the Offer 8,40,00,070 Equity Shares",
            "Equity Shares outstanding after the Offer [\u25cf] Equity Shares",
        ])
        got = read_issue_share_facts([(0, page)])
        self.assertEqual(26300000, got["net_offer_shares"]["value"])
        # A net offer that is not the offer less the printed reservations is refused.
        other = read_issue_share_facts([(0, page.replace("2,63,00,000", "2,50,00,000"))])
        self.assertNotIn("net_offer_shares", other)

    def test_the_printed_net_offer_of_real_tables_is_the_offer_less_its_reservations(self):
        for doc, net in (("lalithaa-jewellery-mart-ltd-prospectus", 84278606), ("apar-advertisers-rhp", 2379200),
                         ("maharaja-polyfab-prospectus", 5107200), ("watrana-rentals-ltd-rhp", 4650000)):
            self.assertEqual(net, read(doc)["net_offer_shares"], doc)

    def test_a_fresh_only_issue_states_its_fresh_shares_in_words(self):
        # The cover says "Fresh Issue of upto 39,96,000 Equity Shares", the whole offer.
        self.assertEqual(3996000, read("paptech-corp-ltd-rhp")["offer_shares_fresh"])

    def test_a_blank_price_or_amount_near_the_label_is_not_a_blank_share_count(self):
        # Cloud Interiors RHP: the offer table wraps "Fresh issue" between the count and its blank price (p47),
        # and the objects table prints the rupee amount of the proceeds as a blank (p81). Both counts are printed.
        for text in ("Fresh issue\na price of [\u25cf] per share aggregating to [\u25cf] Lakhs",
                     "Offer for Sale**\na price of [\u25cf] per share aggregating to [\u25cf] Lakhs",
                     "Gross Proceeds from the Fresh Issue #\n [\u25cf]"):
            self.assertIsNone(_BLANK_PART_RX.search(text), text)
        self.assertIsNotNone(_BLANK_PART_RX.search("Fresh Issue of [\u25cf] Equity Shares"))

    def test_a_blank_total_never_lets_another_figure_stand_in_for_it(self):
        # Drafts and red herrings often print "[\u25cf]" for the offer and fresh issue, keeping the sale.
        pages = [(i, t.replace("12,500,000", "[\u25cf]").replace("7,500,000", "[\u25cf]"))
                 for i, t in pages_of("gsp-crop-science-ltd-prospectus")]
        got = read_issue_share_facts(pages)
        for name in ("offer_shares_total", "offer_shares_fresh", "offer_shares_ofs"):
            self.assertNotIn(name, got)

    def test_a_printed_fresh_count_is_not_the_whole_offer_when_there_is_also_a_sale(self):
        pages = [(i, t.replace("49,546,221", "[\u25cf]").replace("26,942,343", "[\u25cf]"))
                 for i, t in pages_of("amagi-media-labs-ltd-prospectus")]
        self.assertNotIn("offer_shares_total", read_issue_share_facts(pages))

    def test_blank_fresh_and_sale_counts_are_not_taken_from_other_rows(self):
        # Employee portion plus net offer also add to the offer.
        pages = [(i, t.replace("59,732,655", "[\u25cf]").replace("24,875,621", "[\u25cf]"))
                 for i, t in pages_of("lalithaa-jewellery-mart-ltd-prospectus")]
        got = read_issue_share_facts(pages)
        self.assertNotIn("offer_shares_fresh", got)
        self.assertNotIn("offer_shares_ofs", got)

    def test_a_blank_post_issue_count_does_not_borrow_the_row_above_for_pre_issue(self):
        pages = [(i, t.replace("95,09,200", "[\u25cf]")) for i, t in pages_of("apar-advertisers-rhp")]
        self.assertEqual(7010000, read_issue_share_facts(pages)["shares_pre_issue"]["value"])

    def test_a_starred_blank_post_issue_count_still_leaves_the_printed_pre_issue_count(self):
        got = read("harit-industries-rhp")
        self.assertEqual(14832000, got["shares_pre_issue"])
        self.assertNotIn("shares_post_issue", got)

    def test_a_pre_issue_count_printed_under_its_wrapped_label_is_read(self):
        got = read("monomark-engineering-india-ltd-rhp")
        self.assertEqual(69041200, got["shares_pre_issue"])
        self.assertNotIn("shares_post_issue", got)
    def test_a_fixed_price_issue_splits_the_net_offer_between_individual_and_other_investors(self):
        for doc, retail, nii in (("maharaja-polyfab-prospectus", 2560000, 2547200),
                                 ("meta-tech-ventures-ltd-prospectus", 998400, 996800)):
            got = read(doc)
            self.assertEqual((retail, nii), (got.get("rsv_retail"), got.get("rsv_nii")), doc)
            self.assertNotIn("rsv_qib", got)

    def test_a_fixed_price_split_whose_halves_are_not_named_is_left_blank(self):
        pages = [(i, t.replace("more than", "about").replace("other", "some")) for i, t in pages_of("maharaja-polyfab-prospectus")]
        got = read_issue_share_facts(pages)
        self.assertNotIn("rsv_retail", got)
        self.assertNotIn("rsv_nii", got)

    def test_a_category_printed_as_individual_portion_is_the_retail_one(self):
        got = read("watrana-rentals-ltd-rhp")
        self.assertEqual((2322000, 698400, 1629600), (got.get("rsv_qib"), got.get("rsv_nii"), got.get("rsv_retail")))

    def test_the_individual_category_may_be_printed_first(self):
        got = read("shree-siddhivinayak-rhp")
        self.assertEqual((66000, 3100000, 3100000), (got.get("rsv_qib"), got.get("rsv_nii"), got.get("rsv_retail")))

    def test_a_table_that_says_pre_offer_and_post_offer_is_the_issue_table(self):
        got = read("mother-agri-food-ltd-rhp")
        self.assertEqual((2979000, 918000, 2112000), (got.get("rsv_qib"), got.get("rsv_nii"), got.get("rsv_retail")))

    def test_a_second_label_that_starts_above_its_figure_blanks_the_two_way_split(self):
        # The Shree Balajee wording re-wrapped as a vertically centred label cell, which would swap the halves.
        head = ("THE ISSUE\nEquity Shares Offered 14,50,800 Equity Shares\nMarket Maker Reservation Portion 73,200 Equity Shares\n"
                "Net Issue to the Public 13,77,600 Equity Shares\nOut of which:\n")
        foot = "Pre-and Post-Issue Equity Shares\nEquity Shares outstanding prior to the Issue 37,00,000 Equity Shares\n"
        rows = ("Allocation to Individual Investors\n"
                "who applies for minimum 6,91,200 Equity Shares for cash at\n"
                "application size price of Rs. 114 /- per Equity Share\n"
                "Allocation to other Individual Investors\n"
                "who applies for more than 6,86,400 Equity Shares for cash at\n"
                "minimum application size price of Rs. 114/- per Equity Share.\n")
        got = read_issue_share_facts([(0, head + rows + foot)])
        self.assertNotIn("rsv_retail", got)
        self.assertNotIn("rsv_nii", got)

    def test_rows_listed_individual_before_non_institutional_are_never_swapped(self):
        head = ("THE ISSUE\nIssue of Equity Shares 51,96,000 Equity Shares\nMarket Maker portion 2,64,000 Equity Shares\n"
                "Net Issue to the Public 49,32,000 Equity Shares\nof which\n")
        foot = ("Pre and Post\nEquity Shares outstanding prior to the Issue 1,27,80,000 Equity Shares\n"
                "Equity Shares outstanding after the Issue 1,79,76,000 Equity Shares\n")
        tail = " Equity Shares having face value of Rs 10/- each at an\nIssue Price per Equity Share (including a share premium per\n"
        rows = ("A. QIB Portion Not more than 9,86,400", "B. Individual Investor Portion Not less than 27,60,000",
                "C. Non-Institutional Portion Not less than 11,85,600")
        for lines in (1, 2):
            kept = "\n".join(tail.split("\n")[:lines]) + "\n"
            for order in ((0, 1, 2), (1, 2, 0), (0, 2, 1)):
                got = read_issue_share_facts([(0, head + "".join(rows[i] + kept for i in order) + foot)])
                for name, value in (("rsv_qib", 986400), ("rsv_retail", 2760000), ("rsv_nii", 1185600)):
                    if name in got:
                        self.assertEqual(value, got[name]["value"], (lines, order, name))

    def test_category_counts_printed_as_dots_are_reported_as_printed_blank(self):
        # Lalbaba's RHP prints "Not more than [●] Equity Shares" for every category: a statement, not a miss.
        found = read_issue_share_facts(pages_of("lalbaba-engineering-ltd-rhp"))
        self.assertIn("counts_printed_blank", found)

    def test_a_table_with_counts_is_not_reported_as_blank(self):
        self.assertNotIn("counts_printed_blank", read_issue_share_facts(pages_of("apar-advertisers-rhp")))

    def test_the_extractor_emits_them_with_its_own_page_shape(self):
        import extract_filing
        fields = extract_filing.run(pages_of("paptech-corp-ltd-rhp"), "RHP", "paptech.pdf", "SME")["fields"]
        self.assertEqual(204000, fields["market_maker_shares"]["value"])
        self.assertIn("2,04,000", fields["market_maker_shares"]["quote"])

    def test_reports_the_page_index_the_extractor_gave_it(self):
        pages = pages_of("paptech-corp-ltd-rhp")
        got = read_issue_share_facts(pages)
        cell = got["market_maker_shares"]
        self.assertIn(cell["quote"].split()[0], dict(pages)[cell["page"]])

    def test_sme_red_herring_with_market_maker_and_no_anchor(self):
        got = read("paptech-corp-ltd-rhp")
        self.assertEqual(3996000, got["offer_shares_total"])
        self.assertEqual(204000, got["market_maker_shares"])
        self.assertEqual(379200, got["rsv_qib"])
        self.assertEqual(1706400, got["rsv_nii"])
        self.assertEqual(1137600, got["rsv_bnii"])
        self.assertEqual(568800, got["rsv_snii"])
        self.assertEqual(1706400, got["rsv_retail"])
        self.assertEqual(10099899, got["shares_pre_issue"])
        self.assertEqual(14095899, got["shares_post_issue"])
        self.assertNotIn("rsv_anchor", got)

    def test_sme_fresh_and_offer_for_sale(self):
        got = read("vectras-enprocon-ltd-rhp")
        self.assertEqual(4056000, got["offer_shares_fresh"])
        self.assertEqual(996000, got["offer_shares_ofs"])
        self.assertEqual(253200, got["market_maker_shares"])
        self.assertEqual(2398800, got["rsv_qib"])
        self.assertEqual(1438800, got["rsv_anchor"])
        self.assertEqual(960000, got["rsv_net_qib"])
        self.assertEqual(15000000, got["shares_pre_issue"])
        self.assertEqual(19056000, got["shares_post_issue"])

    def test_mainboard_employee_reservation_and_cover_discount(self):
        got = read("hd-fire-protect-ltd-prospectus")
        self.assertEqual(71138, got["rsv_employee"])
        self.assertEqual(26284500, got["offer_shares_ofs"])
        self.assertEqual(25, got["employee_discount"])
        self.assertEqual(13106680, got["rsv_qib"])
        self.assertEqual(9174677, got["rsv_retail"])
        self.assertEqual(175230000, got["shares_post_issue"])

    def test_mainboard_indian_digit_grouping(self):
        got = read("lalithaa-jewellery-mart-ltd-prospectus")
        self.assertEqual(329670, got["rsv_employee"])
        self.assertEqual(19, got["employee_discount"])
        self.assertEqual(42139302, got["rsv_qib"])
        self.assertEqual(12641791, got["rsv_nii"])
        self.assertEqual(29497513, got["rsv_retail"])
        self.assertEqual(559709811, got["shares_post_issue"])

    def test_no_employee_portion_and_no_discount_is_blank(self):
        got = read("annu-projects-ltd-prospectus")
        self.assertEqual(1768300, got["rsv_qib"])
        self.assertEqual(8841500, got["rsv_retail"])
        self.assertNotIn("rsv_employee", got)
        self.assertNotIn("employee_discount", got)

    def test_draft_with_blank_portions_keeps_only_printed_counts(self):
        got = read("western-overseas-study-abroad-ltd-drhp")
        self.assertEqual(4214000, got["shares_pre_issue"])
        for name in ("market_maker_shares", "rsv_qib", "rsv_retail", "shares_post_issue"):
            self.assertNotIn(name, got)

    def test_a_category_row_that_breaks_the_sum_blanks_the_categories(self):
        pages = [(i, t.replace("17,06,400", "17,06,000")) for i, t in pages_of("paptech-corp-ltd-rhp")]
        got = {k: v["value"] for k, v in read_issue_share_facts(pages).items()}
        for name in ("rsv_qib", "rsv_nii", "rsv_retail"):
            self.assertNotIn(name, got)

    def test_no_issue_table_reads_nothing(self):
        self.assertEqual({}, read_issue_share_facts([(0, "a cover page"), (1, "risk factors")]))



class BlankAndNilRows(unittest.TestCase):
    TABLE = ("THE ISSUE\nFresh Issue of Equity Shares 50,00,000 Equity Shares\nReserved for Market Maker 2,50,000 Equity Shares\n"
             "Net Issue 47,50,000 Equity Shares\nOffer for Sale %s\n"
             "Equity Shares outstanding prior to the Issue 1,00,00,000 Equity Shares\n"
             "Equity Shares outstanding after the Issue 1,50,00,000 Equity Shares\n")

    def test_nil_offer_for_sale_row_is_never_read_as_a_second_part(self):
        for row in ("Nil", "Not Applicable"):
            got = read_issue_share_facts([(0, self.TABLE % row)])
            self.assertNotIn("offer_shares_ofs", got, row)

    def test_a_count_printed_as_a_bare_dot_gives_no_pair(self):
        for row in ("[.] Equity Shares", "\u25cf Equity Shares", ". Equity Shares", "[\u25cf]* Equity Shares", "[\u25cf]# Equity Shares",
                    "[\u25cf](1) Equity Shares", "[ . ] Equity Shares", "[*] Equity Shares", "of up to [\u25cf] fully paid-up Equity Shares"):
            got = read_issue_share_facts([(0, self.TABLE % row)])
            self.assertNotIn("offer_shares_ofs", got, row)

if __name__ == "__main__":
    unittest.main()


class MarkedLabelBlankRows(unittest.TestCase):
    """R-5 B6: Supreet Chemicals prints "Fresh Issue (1)(6) Up to [●]"."""

    def test_any_number_of_marks_and_a_line_break_before_the_blank(self):
        for marks in ("(1)(2)", "(1)(6)", "(1) (2)", "(1)(6)\n"):
            table = BlankAndNilRows.TABLE.replace("Offer for Sale %s", "Offer for Sale " + marks + " Up to [\u25cf] Equity Shares")
            self.assertNotIn("offer_shares_ofs", read_issue_share_facts([(0, table)]), marks)
