"""E-eps-borrowings-revenue-read: three wrapped column headings with six-month columns beside March years.
The heading lines are the real pdfplumber text of public filings."""
import extract_financials_pdf as e

SOCIAL = ["Particulars For the six For the six For the year For the year For the year",
          "months period months period ended March ended March ended March",
          "ended ended 31, 2026 31, 2025 31, 2024",
          "September 30, September 30,",
          "2026 2025"]
SILLVERTON = ["As of and for For the Fiscal ended", "six months", "Particulars Units period ended",
              "2026 2025 2024", "September", "30, 2026*"]
ENCUBE = ["30th September 30th September 31st March 31st March 31st March", "Notes",
          "2026 2025 2026 2025 2024"]


def test_two_part_periods_left_of_wrapped_march_years():
    assert e._interim_beside_march(SOCIAL) == [None, None, 2026, 2025, 2024]


def test_one_part_period_wrapped_under_the_fiscal_years():
    assert e._interim_beside_march(SILLVERTON) == [None, 2026, 2025, 2024]


def test_ordinal_days_pair_with_the_years_below():
    assert e._stacked_header_columns(ENCUBE) == [None, None, 2026, 2025, 2024]


def test_a_year_list_that_does_not_match_the_columns_is_refused():
    assert e._interim_beside_march(SOCIAL[:-1] + ["2026 2025 2024"]) is None
    assert e._interim_beside_march(SILLVERTON[:-1] + ["30, 2025*"]) is None


SOCIAL_ANNEXURE = ["No. month period month period ended ended ended", "ended ended March 31, March 31, March 31,",
                   "September 30, September 30, 2026 2025 2024", "2026 2025"]


def test_march_years_printed_after_the_part_period_ends():
    head = ["Particulars For the six- month period"] + SOCIAL_ANNEXURE
    assert e._interim_beside_march(head) == [None, None, 2026, 2025, 2024]
