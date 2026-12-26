"""E-bank-names: the banks an RHP names under "Banker(s) to the Issue" (Monomark's real pages)."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import offer_document_banks  # noqa: E402
from extract_filing import run  # noqa: E402

with open(os.path.join(HERE, "..", "tests", "fixtures", "monomark-rhp-banker-pages.json"), encoding="utf-8") as fh:
    PAGES = [(int(i), text) for i, text in json.load(fh)["page_texts"]]


def _named(banks, role):
    return [b["name"] for b in banks if b["role"] == role]


def test_monomark_rhp_names_every_role():
    banks, page = offer_document_banks.read(PAGES)
    assert _named(banks, "SPONSOR_BANK") == ["HDFC Bank Limited", "ICICI Bank Limited"]
    assert _named(banks, "ESCROW_BANK") == ["HDFC Bank Limited"]
    assert _named(banks, "PUBLIC_ISSUE_BANK") == ["ICICI Bank Limited"]
    assert page == 96


def test_rhp_run_emits_them_and_an_advert_run_does_not():
    rhp = run(PAGES, "RHP", "rhp.pdf", "SME")["fields"]
    assert len(rhp["offer_document_banks"]["value"]) == 4
    assert "offer_document_banks" not in run(PAGES, "PRICE_BAND_AD", "ad.pdf", "SME")["fields"]


def test_contents_line_definition_and_bankers_to_the_company_give_nothing():
    text = "\n".join([
        "Sponsor Banks",
        "and other intermediaries ........ 95",
        '"Sponsor Bank(s)" HDFC Bank Limited and ICICI Bank Limited',
        "BANKERS TO THE COMPANY",
        "HDFC Bank Limited Bank of Baroda",
    ])
    assert offer_document_banks.read([(0, text)]) == ([], None)


def test_a_role_heading_followed_by_a_blank_form_gives_nothing():
    assert offer_document_banks.read([(0, "Sponsor Banks\n[●]\nRefund Bank(s)\n[●]")]) == ([], None)
