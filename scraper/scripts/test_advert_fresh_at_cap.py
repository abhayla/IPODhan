"""The fresh issue amount of a price band advert whose band moves it (E-fresh-issue-discount-shriram).

The offer table prints the amount once at the floor price and once at the cap price. The cap-price
figure is the one published, only as printed and only where both columns prove themselves."""
import unittest

import extract_filing as ef


TOTAL = "Total Offer Size 2,64,00,000 13,723.00 2,64,00,000 15,043.00"
OFS = "Offer for Sale 52,00,000 2,704.00 52,00,000 2,964.00"


def read(row, floor="52", cap="57", extra=(OFS, TOTAL)):
    lines = ["PRICE BAND: ₹%s TO ₹%s PER EQUITY SHARE" % (floor, cap),
             "THE FLOOR PRICE IS %s AND THE CAP PRICE IS %s" % (floor, cap),
             "(₹ in lakhs)", row] + list(extra)
    emit = ef.Emitter("PRICE_BAND_AD")
    ef.extract_price_band_ad([(1, "\n".join(lines))], emit)
    return emit.fields.get("fresh_issue_amount") or {}


# Shriram Food Industry: the advert of 22 Dec 2026, a Rs 5 employee discount.
SHRIRAM = "Fresh Issue 2,12,00,000 11,019.00 2,12,00,000 12,079.00"


class AdvertFreshAtCap(unittest.TestCase):
    def test_publishes_the_printed_cap_price_amount(self):
        self.assertEqual(read(SHRIRAM).get("value"), 12079.0)

    def test_reads_the_row_when_ocr_drops_the_capital_i(self):
        self.assertEqual(read(SHRIRAM.replace("Issue", "ssue")).get("value"), 12079.0)

    def test_publishes_nothing_when_the_cap_column_does_not_match_the_cap_price(self):
        self.assertIsNone(read("Fresh Issue 2,12,00,000 11,019.00 2,12,00,000 1,279.00").get("value"))

    def test_publishes_nothing_when_the_floor_column_does_not_match(self):
        self.assertIsNone(read("Fresh Issue 2,12,00,000 1,019.00 2,12,00,000 12,079.00").get("value"))

    def test_publishes_nothing_when_one_digit_of_the_cap_amount_is_misread(self):
        self.assertIsNone(read(SHRIRAM.replace("12,079", "12,029")).get("value"))

    def test_publishes_nothing_without_the_printed_total(self):
        self.assertIsNone(read(SHRIRAM, extra=(OFS,)).get("value"))

    def test_the_offer_sentence_never_stands_in_for_an_unproven_cap_column(self):
        sentence = "FRESH ISSUE OF UP TO 2,12,00,000 EQUITY SHARES AGGREGATING UP TO R 11,019.00 MILLION"
        row = "Fresh Issue 2,12,00,000 11,019.00 2,12,00,000 1,279.00"
        self.assertIsNone(read(row, extra=(OFS, TOTAL, sentence)).get("value"))

    def test_the_total_check_allows_rounding_only(self):
        self.assertIsNone(read(SHRIRAM.replace("12,079.00", "12,078.50")).get("value"))
        self.assertEqual(read(SHRIRAM.replace("12,079.00", "12,079.01")).get("value"), 12079.01)

    def test_a_misread_share_cell_does_not_let_the_offer_sentence_in(self):
        sentence = "FRESH ISSUE OF UP TO 2,12,00,000 EQUITY SHARES AGGREGATING UP TO R 11,019.00 MILLION"
        for floor_shares, cap_shares in (("2,12,00,000", "2,72,00,000"), ("2,72,00,000", "2,12,00,000"),
                                         ("2,12,00,000", "2,02,00,000"), ("2,12,00,000", "12,00,000")):
            row = "Fresh Issue %s 11,019.00 %s 12,079.00" % (floor_shares, cap_shares)
            self.assertIsNone(read(row, extra=(OFS, TOTAL, sentence)).get("value"), row)

    def test_a_garbled_row_of_a_fixed_amount_keeps_the_offer_sentence(self):
        # Hotel Polo Towers, 22 Dec 2026: OCR splits the share counts of the table row.
        sentence = "FRESH ISSUE OF UP TO EQUITY SHARES AGGREGATING UP TO R 2,500.00 MILLION"
        row = "Fresh Issue 9.803,921 2,500.00 9.328.358 2,500.00"
        self.assertEqual(read(row, floor="255", cap="268", extra=(sentence,)).get("value"), 2500.0)

    def test_a_fixed_amount_issue_with_one_misread_amount_is_not_read_as_a_moving_one(self):
        row = "Fresh Issue 3,60,36,036 40,000.00 3,30,57,851 40,100.00"
        self.assertIsNone(read(row, floor="111", cap="121", extra=()).get("value"))

    def test_publishes_nothing_without_a_cap_price(self):
        emit = ef.Emitter("PRICE_BAND_AD")
        ef.extract_price_band_ad([(1, "(₹ in lakhs)\n" + SHRIRAM)], emit)
        self.assertIsNone((emit.fields.get("fresh_issue_amount") or {}).get("value"))

    def test_an_amount_fixed_at_both_prices_is_unchanged(self):
        row = "Fresh Issue 3,60,36,036 40,000.00 3,30,57,851 40,000.00"
        self.assertEqual(read(row).get("value"), 40000.0)


if __name__ == "__main__":
    unittest.main()
