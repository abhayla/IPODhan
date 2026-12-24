"""Share counts of "The Issue" table (document reading PR 3a). Page texts are real pdfplumber
captures of six documents; expected values were written from the documents before the reader."""
import json
import pathlib
import unittest

from issue_share_facts import read_issue_share_facts

FIXTURES = pathlib.Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "issue-share-facts"


def pages_of(doc):
    captured = json.loads((FIXTURES / (doc + ".json")).read_text(encoding="utf-8"))["pages"]
    last = max(int(p) for p in captured)
    # The extractor's own shape: (page index from 0, text).
    return [(n - 1, captured.get(str(n), "")) for n in range(1, last + 1)]


def read(doc):
    return {k: v["value"] for k, v in read_issue_share_facts(pages_of(doc)).items()}


class IssueShareFactsTest(unittest.TestCase):
    def test_a_fresh_only_issue_states_its_fresh_shares_in_words(self):
        # The cover says "Fresh Issue of upto 39,96,000 Equity Shares", the whole offer.
        self.assertEqual(3996000, read("paptech-corp-ltd-rhp")["offer_shares_fresh"])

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
