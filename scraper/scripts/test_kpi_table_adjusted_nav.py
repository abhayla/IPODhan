"""Net asset value printed both before and after a bonus issue (row E-nav-before-bonus).

The text below is Shree Siddhivinayak Greentech's RHP, pdfplumber text of PDF pages 132 and 269.
The page showed 264.92, 377.10 and 51.16; the filing's adjusted figures are 10.60, 15.08 and 20.47.
"""
import unittest

import kpi_table as K

P132 = """The list of our KPIs along with brief explanation of the relevance of the KPI for our business operations are
set forth below:
July 31, March March March
Key Financial Performance Unit
2026 31, 2026 31, 2025 31, 2024
Return on equity In % 12.86% 53.24% 34.94% 47.11%
Return on capital employed In % 6.20% 19.76% 17.20% 9.22%
Net Asset Value per equity share In Rs 23.28 51.16 377.10 264.92
Net Asset Value per equity share –
In Rs 23.28 20.47 15.08 10.60
Adjusted
Basis and Explanations for KPI:
"""

P280 = """The Company has issued bonus shares.
Particulars July 31, March 31, March 31, March 31,
2026 2026 2025 2024
Return on Net Worth % 12.08% 46.24% 29.75% 23.74%
Net Asset value per share 23.28 51.16 377.10 264.92
Net Asset value per share –
23.28 20.47 15.08 10.60
Adjusted
Current ratio 0.90 0.90 0.88 0.87
"""


def navs(pages):
    rows, _refused = K.period_rows(pages)
    return {r["periodEnd"]: r.get("nav") for r in rows if "nav" in r}


class AdjustedNav(unittest.TestCase):
    def test_adjusted_rows_replace_the_rows_before_the_bonus(self):
        self.assertEqual(navs([(131, P132), (279, P280)]), {
            "2026-07-31": 23.28, "2026-03-31": 20.47, "2025-03-31": 15.08, "2024-03-31": 10.60})

    def test_a_year_with_no_adjusted_figure_is_blank_when_another_year_differs(self):
        page = P132.replace("In Rs 23.28 20.47 15.08 10.60", "In Rs 20.47").replace(
            "July 31, March March March", "March March March March")
        shown = navs([(131, page + "bonus\n"), (279, P280.replace("23.28 20.47 15.08 10.60", "-"))])
        self.assertNotIn(51.16, shown.values())
        self.assertNotIn(377.10, shown.values())

    def test_without_a_bonus_or_split_the_word_adjusted_changes_nothing(self):
        other = [(131, P132.replace("Adjusted", "Adjusted for revaluation")),
                 (279, P280.replace("The Company has issued bonus shares.\n", "").replace(
                     "Adjusted", "Adjusted for revaluation"))]
        self.assertNotIn(20.47, navs(other).values())

    def test_a_filing_with_one_net_asset_value_row_is_unchanged(self):
        only = P280.split("Net Asset value per share –")[0]
        self.assertEqual(navs([(131, only), (279, only)])["2024-03-31"], 264.92)


if __name__ == "__main__":
    unittest.main()
