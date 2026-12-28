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


# Review of PR 2208: the made-up pages below put the part periods on the right, or are another company's.
def page(heading, title="Restated Statement of Profit and Loss", extra=()):
    return "\n".join([title, "(Rs. in million)", *heading, *extra,
                      "Revenue from operations 900.10 800.20 700.30 600.40 500.50",
                      "Total income 910.10 810.20 710.30 610.40 510.50",
                      "Profit for the year 90.10 80.20 70.30 60.40 50.50"])


def test_part_periods_on_the_right_are_refused():
    social = ["Particulars For the year For the year For the year For the six For the six",
              "ended ended March ended March months period months period",
              "March 31, 2026 March 31, 2025 March 31, 2024",
              "September 30, September 30,", "2026 2025"]
    sillverton = ["For the Fiscal ended As of and for", "six months", "Particulars period ended",
                  "2026 2025 2024", "September", "30, 2026*"]
    annexure = ["For the year For the year For the year For the six month period",
                "ended ended March 31, March 31, March 31,",
                "September 30, September 30, 2026 2025 2024", "2026 2025"]
    for heading in (social, sillverton, annexure):
        assert e._interim_beside_march(heading) is None
        assert e._parse_pnl_page(page(heading)) is None


def test_a_joint_ventures_summarised_statement_is_not_read():
    jv = page(SOCIAL, "(iii) Summarised Restated Consolidated Statement of Profit and Loss",
              ["The following table summarises the financial information of NCC"])
    assert e._parse_pnl_page(jv) is None


def test_the_issuers_own_page_maps_each_figure_to_its_year():
    r = e._parse_pnl_page(page(SOCIAL))
    assert r["metrics"]["revenue"] == {2026: 700.3, 2025: 600.4, 2024: 500.5}


def test_the_column_naming_line_decides_which_side_the_part_periods_are_on():
    two_lines = ["Particulars For the For the For the For the six months For the six months",
                 "year ended year ended year ended period ended period ended",
                 "March 31, 2026 March 31, 2025 March 31, 2024", "September 30, September 30,", "2026 2025"]
    years_first_on_the_line = ["Particulars six months period", "ended ended ended March 31, March 31, March 31, ended ended",
                               "2026 2025 2024 September 30, September 30,", "2026 2025"]
    bare_fiscal = ["Particulars Fiscal Fiscal Fiscal For the six For the six",
                   "ended March ended March ended March months period months period",
                   "31, 2026 31, 2025 31, 2024 ended ended", "September 30, September 30,", "2026 2025"]
    sillverton = ["Fiscal As of and for", "six months", "Particulars period ended",
                  "2026 2025 2024", "September", "30, 2026*"]
    titled = ["For the six months period ended September 30, 2026 and years ended March 31",
              "Particulars For the year For the year For the year For the six For the six",
              "ended ended March ended March months period months period",
              "March 31, 2026 March 31, 2025 March 31, 2024", "September 30, September 30,", "2026 2025"]
    for heading in (two_lines, years_first_on_the_line, bare_fiscal, sillverton, titled):
        assert e._interim_beside_march(heading) is None


def test_another_companys_summary_is_refused_in_other_wording():
    for title, note in (("Summarised Restated Consolidated Statement of Profit and Loss",
                         "The table below sets out the financial information of the joint venture"),
                        ("(a) Summarised Statement of Profit and Loss", "Interest in associate")):
        assert e._parse_pnl_page(page(SOCIAL, title, [note])) is None
