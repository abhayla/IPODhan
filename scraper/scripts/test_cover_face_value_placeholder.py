"""A book-built cover prints the offer share count as "[*]" until the price is set, so the offer
sentence was not found and the face value printed inside it was lost (Oswal Cables, opening 28 Dec)."""
import json
import os

import pytest

import extract_filing as ef

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures")


def headline(path, doc_type):
    with open(os.path.join(FIXTURES, path), encoding="utf-8") as fh:
        data = json.load(fh)
    pages = data["pages"] if isinstance(data, dict) else data
    emit = ef.Emitter("x")
    ef.extract_offering_headline([(int(p[0]), p[1]) for p in pages], emit, "MAINBOARD", "millions",
                                 doc_type=doc_type)
    return emit.fields


@pytest.mark.parametrize("path, doc_type, face", [
    ("extractor/oswal-cables-rhp-cover-pages.json", "RHP", 5.0),
    # "EQUITY SHARES OF 10 EACH", with no "face value" in the offer sentence (the page showed 1).
    ("extractor/paptech-corp-rhp-cover-pages.json", "RHP", 10.0),
    ("cover-block/vishal-nirmiti-mainboard-rhp.json", "RHP", 10.0),
    ("extractor/german-green-steel-and-power-ltd-rhp-cover-pages.json", "RHP", 10.0),
    ("extractor/moneyview-ltd-rhp-cover-pages.json", "RHP", 1.0),
    ("extractor/acevector-ltd-rhp-cover-pages.json", "RHP", 1.0),
    ("cover-block/orient-mainboard-drhp.json", "DRHP", 1.0),
    ("extractor/a-one-steels-india-ltd-drhp-cover-pages.json", "DRHP", 10.0),
])
def test_face_value_is_read_when_the_offer_share_count_is_a_placeholder(path, doc_type, face):
    assert headline(path, doc_type)["face_value"]["value"] == face


def test_only_the_face_value_is_taken_from_a_sentence_with_no_share_count():
    fields = headline("extractor/oswal-cables-rhp-cover-pages.json", "RHP")
    for name in ("price_band_floor", "price_band_cap", "lot_size", "total_offer_shares_at_cap",
                 "fresh_issue_amount", "ofs_amount", "total_offer_amount_at_cap"):
        assert fields[name]["value"] is None, name


def test_a_face_value_outside_an_offer_sentence_is_not_taken():
    emit = ef.Emitter("x")
    ef.extract_offering_headline(
        [(0, "Selling Shareholder: up to 100 Equity Shares of face value of 2 each")], emit,
        "MAINBOARD", "millions", doc_type="RHP")
    assert emit.fields["face_value"]["value"] is None
