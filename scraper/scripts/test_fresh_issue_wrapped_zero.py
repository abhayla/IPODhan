"""E-fresh-issue-wrapped-zero: a fresh issue is never 0 because the cover's type cell wrapped."""

import pytest

import extract_filing as ex

HEADER = "DETAILS OF THE OFFER TO THE PUBLIC\nTYPE FRESH ISSUE SIZE OFFER FOR SALE SIZE TOTAL ELIGIBILITY\n"
SENTENCE = ("INITIAL PUBLIC OFFER OF UP TO 30,000,000 EQUITY SHARES OF FACE VALUE OF Rs 10 EACH FOR CASH AT A PRICE OF "
            "Rs 100 PER EQUITY SHARE AGGREGATING UP TO Rs 300.00 CRORES THROUGH AN OFFER FOR SALE")


def read(table, doc_type="RHP", sentence=SENTENCE):
    emit = ex.Emitter("test")
    ex.extract_offering_headline([(0, sentence + "\n" + HEADER + table + "\nRISKS IN RELATION TO THE FIRST OFFER")],
                                 emit, "MAINBOARD", "crores", doc_type)
    return {k: v.get("value") for k, v in emit.fields.items()}


@pytest.mark.parametrize("doc_type", ["RHP", "DRHP"])
@pytest.mark.parametrize("cell", ["Fresh Issue and", "Fresh Issue", "Fresh Issue and Offer for"])
def test_a_wrapped_type_cell_never_reads_a_fresh_issue_of_zero(doc_type, cell):
    got = read(cell + "\nOffer for Sale Up to 10,000,000 Up to 20,000,000 Up to 30,000,000", doc_type)
    assert got.get("fresh_issue_amount") is None
    assert got.get("shares_at_cap") != 0
    assert got.get("issue_structure") != "OFS_ONLY"


def test_an_offer_for_sale_row_without_a_nil_fresh_cell_is_blank_not_zero():
    got = read("Offer for Sale Up to 30,000,000 Up to 30,000,000", sentence=SENTENCE + " AND A FRESH ISSUE")
    assert got.get("fresh_issue_amount") is None


@pytest.mark.parametrize("row", [
    "Offer for Sale Not applicable Up to 30,000,000 Up to 30,000,000",
    "Offer for Sale NIL Up to 30,000,000 Up to 30,000,000",
    "Offer for Sale Not Up to 30,000,000 Up to 30,000,000\napplicable",
])
def test_a_printed_nil_fresh_cell_still_reads_zero(row):
    assert read(row)["fresh_issue_amount"] == 0.0
