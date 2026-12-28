"""The market maker's name as an offer document prints it. Page text below is pdfplumber output from real filings."""
import unittest

from market_maker_name import read_market_maker_name

CASES = {
    "will act as": (
        "Designated Market Maker R.K. Stockholding (P) Limited will act as the Market Maker and has agreed\nto receive or deliver",
        "R.K. Stockholding (P) Limited"),
    "table label before the name": (
        "Designated Market Giriraj Stock Broking Private Limited will act as the Market Maker and has agreed to\nMaker receive",
        "Giriraj Stock Broking Private Limited"),
    "in this case being": (
        "Market Maker The Market Maker to the Offer, in this case being Choice Equity Broking\nPrivate Limited. Market Maker Reserve",
        "Choice Equity Broking Private Limited"),
    "label wrapped inside the name": (
        "The Market Maker to the Issue, in this case being Basan Equity Broking\nMarket Maker\nLimited.",
        "Basan Equity Broking Limited"),
    "quoted M/s without Limited": (
        "Market Maker appointed by our Company from time to time, in this case being \u201cM/s. Anant Securities\u201d who has agreed",
        "Anant Securities"),
    "two makers": (
        "the CDPs and RTAs \u201cDesignated Torus Financial Markets Pvt. Ltd and Shreni Shares Ltd will act as the Market Maker(s)",
        "Torus Financial Markets Pvt. Ltd and Shreni Shares Ltd"),
    "after the words Market Maker": (
        "aggregating to \u20b9 [\u25cf] Lakh reserved for subscription by the Market Maker, Rikhav Securities Limited. Market Making",
        "Rikhav Securities Limited"),
    "sole market maker": (
        "Platform of NSE. In our case, Hem Finlease Private Limited is the sole Market Maker.",
        "Hem Finlease Private Limited"),
    "appointed from time to time, then a SEBI number": (
        "Market Maker appointed by our Company from time-to-time Mansi Share and Stock\nBroking Private Limited, having SEBI registration number",
        "Mansi Share and Stock Broking Private Limited"),
}


class MarketMakerName(unittest.TestCase):
    def test_the_name_is_read_from_each_wording(self):
        for wording, (text, name) in CASES.items():
            with self.subTest(wording):
                got = read_market_maker_name([(0, "Cover"), (7, text)])
                self.assertEqual((name, 7), (got["value"], got["page"]))
                self.assertIn(name.split()[0], got["quote"])

    def test_a_lead_manager_is_never_the_market_maker_unless_the_filing_says_so(self):
        text = ("Book Running Lead Manager Holani Consultants Private Limited\n"
                "Market Making Agreement dated 1 June between our Company, the Book Running Lead Manager and Market Maker\n"
                "Monitoring Agency in this case being Brickwork Ratings India Private Limited.")
        self.assertIsNone(read_market_maker_name([(1, text)]))

    def test_two_different_names_give_nothing(self):
        pages = [(1, "Alpha Broking Limited will act as the Market Maker."),
                 (2, "The Market Maker to the Issue, in this case being Beta Securities Limited.")]
        self.assertIsNone(read_market_maker_name(pages))

    def test_the_same_name_spelt_two_ways_is_one_name(self):
        pages = [(1, "Alpha Broking Pvt. Ltd will act as the Market Maker."),
                 (2, "Market Maker of the Company, in this case being Alpha Broking Private Limited")]
        self.assertEqual("Alpha Broking Pvt. Ltd", read_market_maker_name(pages)["value"])

    def test_another_intermediary_named_after_the_words_market_maker_is_not_taken(self):
        for text in (
            "the Market Maker and the Lead Manager, in this case being Holani Consultants Private Limited",
            "Market Maker and Underwriter to the Issue, in this case being Gretex Corporate Services Limited",
            "the Market Maker and Syndicate Member, in this case being Alpha Securities Limited",
        ):
            with self.subTest(text):
                self.assertIsNone(read_market_maker_name([(1, text)]))

    def test_every_maker_of_a_list_is_read(self):
        for text in (
            "The Market Maker to the Issue, in this case being SKSE Securities Limited and Shreni Shares Limited.",
            "reserved for subscription by the Market Maker, SKSE Securities Limited and Shreni Shares Limited.",
            "Designated Market Maker SKSE Securities Limited, Shreni Shares Limited will act as the Market Maker",
        ):
            with self.subTest(text):
                value = read_market_maker_name([(1, text)])["value"]
                self.assertIn("SKSE Securities Limited", value)
                self.assertIn("Shreni Shares Limited", value)

    def test_a_cut_or_glued_name_gives_nothing(self):
        for text in (
            "Giriraj Stock broking Private Limited will act as the Market Maker",
            "The Market Maker to the Issue, in this case being Basan Equity Market Maker Broking Limited.",
            "Lead Manager Holani Consultants Private Limited Shreni Shares Limited will act as the Market Maker",
            "Designated Stock Exchange BSE Limited Shreni Shares Limited will act as the Market Maker",
        ):
            with self.subTest(text):
                self.assertIsNone(read_market_maker_name([(1, text)]))

    def test_a_name_that_starts_with_market_is_kept_whole(self):
        for text in ("The Market Maker to the Issue, in this case being Market Hub Stock Broking Private Limited.",
                     "Designated Market Maker Market Hub Stock Broking Private Limited will act as the Market Maker"):
            with self.subTest(text):
                got = read_market_maker_name([(1, text)])
                self.assertIn(got and got["value"], ("Market Hub Stock Broking Private Limited", None))

    def test_a_partial_or_labelled_name_gives_nothing(self):
        for text in (
            "Alpha share Broking Private Limited will act as the Market Maker",
            "Shah Investor\u2019s Home Limited will act as the Market Maker",
            "Designated Intermediaries Shreni Shares Limited will act as the Market Maker",
            "Lead Manager Shreni Shares Limited will act as the Market Maker",
            "Registered Brokers Shreni Shares Limited will act as the Market Maker",
            "in this case being SKSE Securities Limited and Giriraj Stock broking Private Limited",
            "Giriraj Stock broking Private Limited and SKSE Securities Limited will act as the Market Maker",
            "in this case being Basan Equity Broking Designated Market Maker Limited.",
            "in this case being Mansi Share and Stock Broking Market Private Limited.",
        ):
            with self.subTest(text):
                self.assertIsNone(read_market_maker_name([(1, text)]))


if __name__ == "__main__":
    unittest.main()
