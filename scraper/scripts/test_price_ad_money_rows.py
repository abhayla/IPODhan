"""E-listed-figures-far-too-small: a price band advertisement row is read as an amount only when it is one.

The lines are the pdfplumber / OCR text of two public advertisements.
"""
import pytest

import extract_filing

# Social Worth Technologies price band advertisement,
# https://nsearchives.nseindia.com/content/ipo/RATIOS_FIBE.zip (text layer, page 1).
FIBE = [
    "(in ` million)",
    "Fiscal 2026 Fiscal 2025 Fiscal 2024",
    "Contribution of our Material Subsidiary to our total revenue from operations (in %)"
    "   93.82%   78.93%   81.29%   77.66%   83.50%",
    "Total revenue from operations (in ` million) (J)   11,015.39   6,985.79   15,845.48   12,089.40   7,718.63",
]

# Tonbo Imaging price band advertisement, OCR of
# https://nsearchives.nseindia.com/content/ipo/RATIOS_TONBO.zip (page 2): digits split apart.
TONBO = [
    "(in ` million)",
    "Fiscal 2026 Fiscal 2025 Fiscal 2024",
    "Revenue from operations (J)   4,281.90   4,690.80   3,626.50",
    "Cash generated from operating activities (97.22) (480. 1 6) (1 ,029.03) 837.28",
    "Net cash flow from operating activities (146.83) (632. 1 6) (1 ,361 1 9) 783.33",
]


def fields(lines):
    return extract_filing.run([(0, "\n".join(lines))], "PRICE_BAND_AD", "ad", segment="MAINBOARD")["fields"]


def test_a_percentage_row_is_never_revenue():
    assert fields(FIBE)["revenue_by_fy"]["value"] == pytest.approx(
        {"2026": 15845.48, "2025": 12089.40, "2024": 7718.63})


def test_percentages_alone_leave_revenue_blank():
    assert fields(FIBE[:3])["revenue_by_fy"]["value"] is None


@pytest.mark.parametrize("row", [
    "Revenue from operations (% of total)   81.29%   77.66%   83.50%",
    "Revenue from operations (as a percentage of total income)   81.29   77.66   83.50",
])
def test_every_way_of_printing_a_share_is_refused(row):
    assert fields(FIBE[:2] + [row])["revenue_by_fy"]["value"] is None


def test_a_figure_split_apart_by_ocr_leaves_the_row_blank():
    # "(480. 1 6)" was read as the figure 6: the page showed Rs 0.6 cr where the company lost Rs 48 cr.
    assert fields(TONBO)["op_cash_flow_by_fy"]["value"] is None
