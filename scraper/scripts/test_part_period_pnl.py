"""OD-348: revenue and profit of a part period, on the Oswal Cables RHP layout (PDF page 81).

Run:  cd scraper && python -m pytest scripts/test_part_period_pnl.py -q
"""
import extract_financials_pdf as P
import part_period_pnl as Q

STATEMENT = """SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS
(₹ in million, except where stated otherwise)
Particulars Six months Fiscal 2026 Fiscal 2025 Fiscal 2024
period ended
September 30,
2026
Revenue from Operations 6,468.44 6,147.69 6,304.24 4,877.51
Other Income 102.61 116.96 84.72 167.05
Total Income 6,571.05 6,264.65 6,388.96 5,044.56
Profit/(Loss) for the Period 442.30 289.29 297.72 267.40"""
SECOND = """(₹ in million)
Revenue from Operations 6,468.44 6,147.69 6,304.24 4,877.51
Total Income 6,571.05 6,264.65 6,388.96 5,044.56
PROFIT/(LOSS) FOR THE PERIOD 442.30 289.29 297.72 267.40
Net Profit after tax available for equity shareholders 442.31 289.29 297.72 267.40"""


def read(*pages):
    texts = list(enumerate(pages))
    return Q.read(texts, P.extract_from_texts(texts))


def test_part_period_is_read_in_crore_and_labelled_by_its_end_date():
    [row] = read(STATEMENT, SECOND)
    assert (row["fiscalYear"], row["periodEnd"], row["partYear"]) == (2027, "2026-09-30", True)
    assert (row["revenue"], row["totalIncome"], row["pat"]) == (646.844, 657.105, 44.23)


def test_one_printing_is_not_proof():
    assert read(STATEMENT) == []


def test_two_differing_values_are_blank():
    [row] = read(STATEMENT, SECOND.replace("PERIOD 442.30", "PERIOD 452.30"), SECOND)
    assert "pat" not in row and row["revenue"] == 646.844


def test_another_basis_never_lends_its_part_period():
    assert read(STATEMENT, SECOND.replace("6,147.69", "6,100.00").replace("6,264.65", "6,200.00")
                .replace("289.29", "280.00")) == []


def test_no_part_period_column_reads_nothing():
    full = STATEMENT.replace("Six months ", "").replace("period ended\nSeptember 30,\n2026\n", "")
    full = full.replace("6,468.44 ", "").replace("102.61 ", "").replace("6,571.05 ", "").replace("442.30 ", "")
    assert read(full, full) == []


def test_merge_joins_the_balance_sheet_row_of_the_same_date():
    held = [{"fiscalYear": 2027, "periodEnd": "2026-09-30", "partYear": True, "isConsolidated": None,
             "totalAssets": 806.8, "cells": {"totalAssets": {"page": 79}}}]
    [row] = Q.merge(held, read(STATEMENT, SECOND))
    assert (row["totalAssets"], row["pat"]) == (806.8, 44.23)
    assert set(row["cells"]) == {"totalAssets", "revenue", "totalIncome", "pat"}
