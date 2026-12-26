"""The employee discount of an offer (row E-advert-employee-discount-unread). Page texts are OCR captures of
stored price band adverts, with the rupee sign as OCR reads it; the amounts were checked against Chittorgarh."""
import json
import pathlib
import unittest

import extract_filing
from employee_discount import read_employee_discount

CASES = json.loads((pathlib.Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "issue-share-facts"
                    / "advert-employee-discount.json").read_text(encoding="utf-8"))


def amount(*texts):
    found = read_employee_discount(list(enumerate(texts)))
    return found["value"] if found else None


def captured(name):
    return amount(CASES[name]["text"])


class AdvertEmployeeDiscountTest(unittest.TestCase):
    def test_reads_the_amount_whatever_the_rupee_sign_became(self):
        for name, value in (("shriram_rupee_as_R", 5), ("clean_max_glued_A", 100), ("runwal_rupee_dropped", 14),
                            ("kusumgar_hash", 39), ("tmc_bare", 61),
                            ("jio_cjk_glyph", 54), ("svatantra_cjk_glyph", 10)):
            self.assertEqual(value, captured(name), name)

    def test_the_quote_keeps_the_amount_a_word_of_its_own(self):
        found = read_employee_discount([(0, CASES["shriram_rupee_as_R"]["text"])])
        self.assertIn("R 5 PER", found["quote"])

    def test_reads_a_line_ocr_gave_without_spaces(self):
        found = read_employee_discount([(0, CASES["shriram_no_spaces"]["text"])])
        self.assertEqual(5, found["value"])
        self.assertIn("R 5 PER", found["quote"])

    def test_a_rupee_sign_read_as_a_digit_gives_no_amount(self):
        # NSE's discount is Rs 170; OCR gave "7170" and "21 170".
        self.assertIsNone(captured("nse_rupee_read_as_7"))
        self.assertIsNone(captured("nse_rupee_read_as_21"))

    def test_a_discount_the_company_may_offer_is_unknown(self):
        self.assertIsNone(captured("incred_maybe_only"))
        self.assertIsNone(captured("mahanadi_maybe_only"))

    def test_silence_is_unknown_never_none(self):
        self.assertIsNone(amount("EMPLOYEE RESERVATION PORTION: UP TO 1,30,000 EQUITY SHARES"))

    def test_two_different_amounts_are_unknown(self):
        self.assertIsNone(amount(CASES["shriram_rupee_as_R"]["text"], CASES["tmc_bare"]["text"]))

    def test_the_same_amount_printed_twice_is_read(self):
        self.assertEqual(5, amount(CASES["shriram_rupee_as_R"]["text"], CASES["shriram_rupee_as_R"]["text"]))

    # No stored advert prints "no discount" (26 Dec 2026), so these two sentences are written, not captured.
    def test_a_printed_no_discount_is_zero(self):
        self.assertEqual(0, amount("No discount is being offered to Eligible Employees."))
        self.assertEqual(0, amount("Employee Discount: Nil"))

    def test_a_printed_none_beside_an_amount_is_unknown(self):
        self.assertIsNone(amount("Employee Discount: Nil", CASES["shriram_rupee_as_R"]["text"]))



class AdvertReaderTest(unittest.TestCase):
    def test_the_price_band_advert_reader_emits_the_discount(self):
        envelope = extract_filing.run([(0, CASES["shriram_rupee_as_R"]["text"])], "PRICE_BAND_AD", "advert.pdf")
        cell = envelope["fields"]["employee_discount"]
        self.assertEqual(5, cell["value"])
        self.assertIn("ELIGIBLE EMPLOYEES", cell["quote"])


if __name__ == "__main__":
    unittest.main()
