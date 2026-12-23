"""E-DOC-pr1a: a document's financial table is read right or not at all.

Every page below is the real pdfplumber text of a public filing (fixtures carry the source URL), and every
expected figure was read from that page by two readers (scraper/tests/doc-readers/answers).
"""
import json
import os

import pytest

import extract_filing
from extract_financials_pdf import detect_unit_detail, extract_from_texts, prove_eps

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")


def pages(name):
    with open(os.path.join(FIXTURES, "%s-financial-pages.json" % name), encoding="utf-8") as fh:
        return [tuple(p) for p in json.load(fh)]


def series(result, key):
    return {int(y): v for y, v in (result["metrics"].get(key) or {}).items()}


def test_issuer_summary_wins_over_a_subsidiary_annexure_augmont():
    # "31st March 2026" headed the issuer's own table; the reader only knew "31 March" and fell back to an
    # annexure page of an acquired subsidiary (revenue 5,669.82 where the company's is 9,41,862.12).
    out = extract_from_texts(pages("augmont"))
    assert series(out, "revenue") == {2026: 941862.12, 2025: 662307.79, 2024: 349214.93}
    assert out["unit"] == "millions"


def test_a_customer_concentration_line_is_not_revenue_kratikal():
    # "revenue from operations of top 1 / 3 / 5 / 10 customers" was read as revenue 5 and 10.
    out = extract_from_texts(pages("kratikal"), segment="SME")
    assert series(out, "revenue") == {2026: 3671.59, 2025: 2085.09, 2024: 1301.58}
    assert series(out, "netWorth") in ({}, {2026: 2401.98, 2025: 1112.61, 2024: 656.04})


def test_a_january_stub_is_never_a_fiscal_year_oneindig():
    out = extract_from_texts(pages("oneindig"), segment="SME")
    assert series(out, "revenue") == {2025: 4601.42, 2024: 4364.12, 2023: 1931.99}
    assert series(out, "eps") == {2025: 5.22, 2024: 9.16, 2023: 0.84}


def test_a_part_year_net_worth_is_never_a_full_year_gujarat_victory():
    out = extract_from_texts(pages("gujarat-victory"))
    for key in out["metrics"]:
        assert 1489.53 not in series(out, key).values(), key
    assert series(out, "revenue") == {2026: 8169.85, 2025: 6076.50, 2024: 5111.51}


def test_a_table_in_thousands_is_never_read_as_lakhs_technocrats():
    out = extract_from_texts(pages("technocrats"), segment="SME")
    assert out["unit"] == "lakhs"
    assert series(out, "revenue") == {2026: 13130.90, 2025: 4935.68, 2024: 606.23}


def filing_fields(name, segment="MAINBOARD", doc_type="RHP"):
    return extract_filing.run(pages(name), doc_type, doc_type, segment=segment)["fields"]


def test_every_financial_series_carries_its_table_page_and_row():
    f = filing_fields("augmont", doc_type="PROSPECTUS")["revenue_by_fy"]
    assert f["page"] == 82
    assert "revenue from operations" in f["quote"].lower()


def test_series_are_in_the_document_unit_the_persister_multiplies_by():
    # Another "in lakhs" line earlier in the document must not relabel a million table.
    texts = [[0, "Amount of issue expenses (in lakhs)"]] + pages("augmont")
    f = extract_filing.run(texts, "PROSPECTUS", "PROSPECTUS", segment="MAINBOARD")["fields"]
    assert f["unit"]["value"] == "lakhs"
    assert f["revenue_by_fy"]["value"]["2026"] == pytest.approx(9418621.2)


# Transline Technologies, 22 Dec 2026: the page showed operating cash flow (Rs cr) FY2024 0.1,
# FY2025 2,65,870, FY2026 0.5. Which line of the advert was misread is NOT PROVEN (its hosts refused the
# download); the figures are the live ones and the company's revenue is Rs 3,710.78 million (DRHP).
TRANSLINE_OCF = {"2024": 1.0, "2025": 2658700.0, "2026": 5.0}


def test_cash_flow_far_beyond_the_companys_own_size_is_refused():
    passed, _detail = extract_filing.check_cash_flow_scale(
        TRANSLINE_OCF, {"2025": 3710.78}, {})
    assert passed is False


def test_cash_flow_with_nothing_to_size_it_against_is_refused():
    passed, _detail = extract_filing.check_cash_flow_scale(TRANSLINE_OCF, {}, {})
    assert passed is False


def test_an_ordinary_negative_cash_flow_passes():
    # DRHP, Rs million: (810.74) (375.92) (7.76) against revenue 3,710.78.
    passed, _detail = extract_filing.check_cash_flow_scale(
        {"2025": -810.74, "2024": -375.92, "2023": -7.76}, {"2025": 3710.78}, {})
    assert passed is True


def test_profit_row_is_the_statements_not_a_ratio_table_veritas():
    # Staging showed profit Rs 0.6 / 0.4 / 0.4 cr (a ratio row) where the statement has 754.04 /
    # 1,764.04 / 2,450.52 million.
    out = extract_from_texts(pages("veritas"))
    assert series(out, "profit") == {2024: 2450.52, 2023: 1764.04, 2022: 754.04}


def test_a_lenders_cash_flow_of_a_few_times_revenue_passes():
    passed, _detail = extract_filing.check_cash_flow_scale(
        {"2025": -35000.0, "2024": -28000.0}, {"2025": 12727.0}, {})
    assert passed is True


def test_a_peer_comparison_row_is_not_a_year_series_lcc():
    # Three COMPANIES' net worth was read as three years (LCC Projects, p40).
    out = extract_from_texts(pages("lcc"))
    assert series(out, "netWorth") in ({}, {2026: 8884.11, 2025: 6049.89, 2024: 3828.25})


def test_profit_before_tax_is_not_the_profit_lumino():
    out = extract_from_texts(pages("lumino"))
    assert series(out, "profit") != {2026: 2048.03, 2025: 1687.68, 2024: 1159.28}


def test_a_net_worth_far_below_the_profit_is_another_tables_figure_lcc():
    text = [[71, pages("lcc")[1][1]], [221, "Particulars\n2. Net worth 11.53 3.11 (2.42)"]]
    out = extract_from_texts(text)
    assert series(out, "netWorth") == {}


# Review reviews/20261223-R-2043-1: four rows that carry the label but are another figure.
def test_the_discontinued_part_of_profit_is_not_the_profit_gsp():
    out = extract_from_texts(pages("gsp"))
    assert series(out, "profit") == {2025: 821.37, 2024: 612.88, 2023: 215.54}


def test_profit_before_share_of_associate_is_not_the_profit_augmont():
    out = extract_from_texts(pages("augmont-pnl"))
    assert series(out, "profit") == {2026: 3483.0, 2025: 2271.88, 2024: 759.66}


def test_total_income_tax_expense_is_not_total_income_jio():
    out = extract_from_texts(pages("jio"))
    assert series(out, "totalIncome") == {}


@pytest.mark.parametrize("row", [
    "Opening capital employed (net worth + 1,897.21 1,905.20 1,439.44 1,004.86",
    "Net Worth – Opening (B) 2,431.32 1,781.20 1,605.12 1,435.68",
    "Average Net Worth (D = (B+C)/2) 2,585.05 2,106.26 1,693.16 1,520.40",
])
def test_an_opening_average_or_component_net_worth_is_refused_kanohar(row):
    head = ("Restated Statement of Profit and Loss (₹ in million)\n"
            "Particulars June 30, March 31, March 31, March 31,\n2026 2026 2025 2024\n"
            "Revenue from operations 1,706.25 4,572.96 2,811.21 3,069.72\n")
    assert series(extract_from_texts([[1, head], [2, row]]), "netWorth") == {}


# Review reviews/20261223-R-2043-2.
def test_a_net_worth_label_that_carries_its_formula_is_still_net_worth_horizon():
    out = extract_from_texts(pages("horizon"))
    assert series(out, "netWorth") == {2025: 7312.05, 2024: 2932.36, 2023: 4415.09}


def test_a_note_number_is_not_glued_to_the_next_figure_hd_fire():
    head = ("Restated Statement of Profit and Loss (₹ in lakhs)\n"
            "Particulars Note March 31, March 31, March 31,\n2026 2025 2024\n"
            "Revenue from operations 2 1,090.52 4,892.81 3 ,729.53\n")
    assert series(extract_from_texts([[1, head]]), "revenue") == {2026: 1090.52, 2025: 4892.81, 2024: 3729.53}


def test_a_unit_after_a_share_count_exception_is_still_read():
    assert detect_unit_detail("(except number of shares, ₹ in million)")[0] == "millions"
    assert detect_unit_detail("Number of shares in lakhs")[0] is None


# Found comparing every changed value with a second site, then opening the page.
def test_a_peer_companys_ebitda_in_an_industry_report_is_not_read_kanohar():
    out = extract_from_texts(pages("kanohar-peer"))
    assert series(out, "ebitda") == {2025: 933.92, 2024: 310.72, 2023: 283.59}


def test_tangible_net_worth_is_not_net_worth_paras():
    out = extract_from_texts(pages("paras"))
    assert series(out, "netWorth") == {}


def test_a_table_with_years_oldest_first_is_not_mapped_by_newest_first_columns():
    head = ("Restated Statement of Profit and Loss (₹ in million)\n"
            "Particulars March 31, March 31, March 31,\n2025 2024 2023\n"
            "Revenue from operations 4,506.12 2,766.90 3,037.68\n")
    other = "Particulars FY23 FY24 FY25\nEBITDA 283.59 310.72 933.92"
    assert series(extract_from_texts([[1, head], [2, other]]), "ebitda") == {}


# Review reviews/20261223-R-2043-3: EPS is stored only when a second place in the document agrees.
def test_a_split_and_short_scanned_eps_row_gives_the_basis_for_price_figures_wiscon():
    got = prove_eps(pages("wiscon-eps"), {2024: 2.37, 2025: 3.56, 2026: 1.0}, 282)
    assert got == {2026: 13.56, 2025: 2.37, 2024: -28.51}


def test_the_bonus_adjusted_eps_wins_over_the_pre_bonus_row_paptech():
    got = prove_eps(pages("paptech-eps"), {2024: 815.39, 2025: 387.13, 2026: 711.92}, 181)
    assert got == {2026: 7.05, 2025: 3.46, 2024: 0.81}


def test_an_eps_with_no_second_place_is_blank():
    head = [(1, "Basic earnings per share 8.75 2.39 2.26")]
    assert prove_eps(head, {2025: 8.75, 2024: 2.39, 2023: 2.26}, 1) == {}


def test_a_basis_table_that_nothing_else_confirms_leaves_a_differing_eps_blank():
    page = ("BASIS FOR ISSUE PRICE\nBasic earnings per share (EPS)\nParticulars Basic EPS Weight\n"
            "Fiscal 2025 4.10 2\nFiscal 2024 3.20 1\n")
    assert prove_eps([(5, page)], {2025: 41.0, 2024: 32.0}, 1) == {}
