"""The offer's own statement that it has no anchor portion (Shriram Food Industry RHP, risk factor 5)."""
import unittest

from anchor_portion_statement import NO_ANCHOR_REASON, read_no_anchor_page


def pages(*texts):
    return list(enumerate(texts))


class NoAnchorStatementTest(unittest.TestCase):
    def test_reads_the_printed_statement_across_a_line_wrap(self):
        text = ("5. The Offer does not have an Anchor Investor Portion and not more than 1% of the\n"
                "Net Offer is available for allocation to QIBs.")
        self.assertEqual(read_no_anchor_page(pages("cover", text)), 1)

    def test_reads_the_other_explicit_wordings(self):
        for text in ("Since the Offer has no Anchor Investor Portion and minimal QIB participation,",
                     "There is no Anchor Investor portion in this Issue.",
                     "This Issue does not include any anchor portion."):
            self.assertEqual(read_no_anchor_page(pages(text)), 0, text)

    def test_a_condition_is_not_a_statement(self):
        for text in ("If the Offer does not have an Anchor Investor Portion, the QIB Portion is allotted in full.",
                     "In case there is no Anchor Investor Portion in this Issue, the shares are added back.",
                     "Where the Issue has no anchor portion, this paragraph does not apply.",
                     "The Offer has no Anchor Investor Portion unless the Company decides otherwise."):
            self.assertIsNone(read_no_anchor_page(pages(text)), text)

    def test_other_conditional_wordings_are_not_a_statement(self):
        for text in ("Assuming the Offer does not have an Anchor Investor Portion, the shares move.",
                     "To the extent there is no Anchor Investor Portion in this Offer, it is added back.",
                     "If, as per Reg. 32 of the SEBI ICDR Regulations, the Offer has no Anchor Investor Portion, it lapses.",
                     "If under Rs. 10 lakh the Issue has no anchor portion, it lapses.",
                     "The Offer does not include an Anchor Investor Portion of less than Rs 200 lakhs."):
            self.assertIsNone(read_no_anchor_page(pages(text)), text)

    def test_boilerplate_and_silence_say_nothing(self):
        for text in ('"Anchor Investor Portion" Up to 60% of the QIB Portion, which may be allocated',
                     "A Bid cannot be submitted for more than 60% of the QIB Category under the Anchor Investor Portion.",
                     "The QIB portion does not include the Anchor Investor Portion.",
                     "The previous issue of our Subsidiary had no anchor portion.",
                     ""):
            self.assertIsNone(read_no_anchor_page(pages(text)), text)

    def test_reason_is_on_the_shared_stated_absence_list(self):
        from answer_states import judge  # noqa: F401
        import json
        import os
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "..", "src", "config", "stated-absence-reasons.json"), encoding="utf-8") as fh:
            self.assertIn(NO_ANCHOR_REASON, [r["reason"] for r in json.load(fh)["reasons"]])


if __name__ == "__main__":
    unittest.main()
