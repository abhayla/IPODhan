"""python3 scripts/tests/page_proofs_test.py"""
import datetime as dt, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'lib'))
import page_compare as C
import page_proofs as P

def cells(**kv):
    return {k.replace('__', '.'): ('unconfirmed', v, None) for k, v in kv.items()}

# Lalbaba's restated table as pdftotext prints it, padding spaces and note number included
STATEMENT = """(All amounts are in INR Millions, unless otherwise stated)
                 For the three months  For the Year ended  For the Year ended  For the Year ended
Particulars Note ended 30th June, 2026 31st March, 2026 31st March, 2025 31st March, 2024
Revenue from Operations 38 2 ,203.59 10,937.25 7 ,716.07 5 ,995.01
"""
YEARS = """Particulars            March 31, 2026   March 31, 2025   March 31, 2024
Revenue from Operations        6480.97          7554.76          3526.89
"""

class Document(unittest.TestCase):
    def test_right_row_and_column_with_page(self):
        c = cells(fin__revenue__FY2025='75.55', fin__revenue__FY2026='64.81', fin__revenue__FY2024='38.03')
        out = P.statement_proofs(c, P.pages_of('cover\f' + YEARS))
        self.assertEqual(out['fin.revenue.FY2025'], ('matches', 'document', 'page 2, revenue row, FY2025 column'))
        self.assertEqual(out['fin.revenue.FY2024'][0], 'differs')

    def test_number_in_another_year_is_not_proof(self):
        out = P.statement_proofs(cells(fin__revenue__FY2024='64.81'), P.pages_of(YEARS))
        self.assertEqual(out, {})

    def test_unnamed_column_skips_the_table(self):
        # the June quarter heading has no period we can name: never shift the columns
        c = cells(fin__revenue__FY2024='599.5', fin__revenue__FY2025='771.61')
        for verdict, _, _ in P.statement_proofs(c, P.pages_of(STATEMENT)).values():
            self.assertEqual(verdict, 'matches')

class Calculation(unittest.TestCase):
    def test_lot_table_needs_proven_price_and_lot(self):
        c = cells(price_band='₹100 to ₹106', lot='141 shares', lot__shnimin__shares='1,974', lot__shnimin__amount='₹2,09,244')
        self.assertEqual(P.calculation_proofs(c, lambda k: True)['lot.shnimin.amount'][0], 'matches')
        self.assertEqual(P.calculation_proofs(c, lambda k: False)['lot.shnimin.amount'][0], 'ours')

    def test_anchor_amount_off_by_ten_differs(self):
        c = cells(price_band='₹179', anchor__x__shares='19,30,082', anchor__x__amount='₹3.45')
        self.assertEqual(P.calculation_proofs(c, lambda k: True)['anchor.x.amount'][0], 'differs')

class Exchange(unittest.TestCase):
    CSV = ('SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY\n'
           'ABC, EQ, 24-Dec-2026, 100, 101, 110, 99, 105, 104, 103, 5000\n')

    def test_price_change_and_volume(self):
        page = 'End-of-day NSE price, 24 Dec 2026.\nLast price\n₹105\n+₹5.00 (+5.00%) that day\nVolume 5,000 shares.'
        when, extra = P.price_block(page)
        c = cells(**extra)
        rows = P.bhav_rows('NSE', self.CSV)
        out = P.exchange_proofs(c, when, {'NSE': 'ABC'}, lambda ex, d: rows if ex == 'NSE' and d == dt.date(2026, 12, 24) else {}, None)
        self.assertEqual({k: v[0] for k, v in out.items()}, {'day_change': 'matches', 'volume': 'matches'})

class Shown(unittest.TestCase):
    def test_tiles_and_table_rows_are_not_counted_as_missing(self):
        page = ('x\nEPS after the issue, FY2026, restated consolidated\n₹6.25\n## Valuation\n'
                ' | At floor (₹93) | At cap (₹98) | \nFresh issue shares | 51,96,000 | 51,96,000 | \n')
        other = 'Fresh Issue\n51,96,000 shares\n'
        cells_, absent = C.compare('x', page, other, {})
        self.assertIn('val.eps.post', cells_)
        self.assertNotIn('fresh_shares', absent)

class PriceAndLot(unittest.TestCase):
    """The price band and lot are what every calculation on the page stands on."""
    def proofs(self, band, lot, text):
        return P.clause_proofs(cells(price_band=band, lot=lot), [text.split('\n')])

    def test_the_band_and_bid_lot_printed_in_the_advert(self):
        out = self.proofs('₹20 – ₹24', '6,000', 'PRICE BAND OF ₹ 20 TO ₹ 24 PER EQUITY SHARE OF FACE VALUE OF ₹10 EACH.\nBids can be made for a minimum of 6,000 Equity Shares and in multiples of 6,000 Equity Shares thereafter.')
        self.assertEqual((out['price_band'][:2], out['lot'][:2]), (('matches', 'document'), ('matches', 'document')))

    def test_a_fixed_issue_price(self):
        self.assertIn('price_band', self.proofs('₹51', '2,000', 'at an Issue Price of ₹ 51/- per Equity Share'))

    def test_another_band_or_lot_proves_nothing(self):
        self.assertEqual(self.proofs('₹20 – ₹25', '600', 'price band of ₹ 20 to ₹ 24 per Equity Share, a minimum of 6,000 Equity Shares and in multiples of'), {})
        self.assertEqual(self.proofs('₹24', '6,000', 'price band of ₹ 20 to ₹ 24 per Equity Share'), {})

if __name__ == '__main__':
    unittest.main()
