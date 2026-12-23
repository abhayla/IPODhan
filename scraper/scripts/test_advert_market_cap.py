"""The price band advert's market-cap row, read from four real adverts (E-mockup-mcap-pe).

Each share count is kept only when shares x the band price equals the printed amount, in the unit
the table itself states. A side OCR garbled stays blank."""
import json
import os
import unittest

import extract_filing as ef

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "price-band-ad")


def read(name):
    with open(os.path.join(FIXTURES, name + "-price-band-ad.json"), encoding="utf-8") as fh:
        pages = [tuple(p) for p in json.load(fh)["pages"]]
    emit = ef.Emitter("PRICE_BAND_AD")
    meta = ef.extract_price_band_ad(pages, emit)
    values = {k: v["value"] for k, v in emit.fields.items()}
    # Rs million per one of the document's unit, so the expected figure is unit-free.
    scale = {"MILLION": 1.0, "LAKH": 0.1, "CRORE": 10.0}.get(str(meta.get("unit")).upper().rstrip("S"), None)
    return values, scale


class AdvertMarketCap(unittest.TestCase):
    def check(self, name, floor, cap):
        values, scale = read(name)
        for side, expected in (("floor", floor), ("cap", cap)):
            shares = values.get("post_offer_shares_at_%s" % side)
            amount = values.get("market_cap_at_%s" % side)
            if expected is None:
                self.assertIsNone(shares, "%s %s shares" % (name, side))
                self.assertIsNone(amount, "%s %s market cap" % (name, side))
                continue
            self.assertEqual(expected[0], shares, "%s %s shares" % (name, side))
            self.assertAlmostEqual(expected[1], amount * scale, places=1,
                                   msg="%s %s market cap in Rs million" % (name, side))

    def test_adroit_periods_read_as_commas(self):
        self.check("adroit", (44808340, 5645.85), (44808340, 6004.32))

    def test_esds_row_with_a_misprinted_label_and_amount(self):
        self.check("esds-ocr", (118074811, 48174.52), (117210969, 50283.51))

    def test_glass_wall_keeps_the_cap_side_and_blanks_the_garbled_floor(self):
        self.check("glass-wall-ocr", None, (87935253, 16004.22))

    def test_veegaland_table_in_lakh(self):
        self.check("veegaland", (48750000, 6337.5), (48750000, 6825.0))


if __name__ == "__main__":
    unittest.main()
