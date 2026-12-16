"""A31c - a bank whose own name holds " and " must not be cut in two; a typographic apostrophe must not end a name."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from extract_filing import issue_banks, _bank_names  # noqa: E402


def names(text):
    return _bank_names(text)


def test_jammu_and_kashmir_stays_whole():
    assert names("The Jammu and Kashmir Bank Limited.") == ["The Jammu and Kashmir Bank Limited"]


def test_punjab_and_sind_stays_whole():
    assert names("Punjab and Sind Bank.") == ["Punjab and Sind Bank"]


def test_two_banks_still_split():
    assert names("Axis Bank Limited and HDFC Bank Limited.") == ["Axis Bank Limited", "HDFC Bank Limited"]
    assert names("Bank of Baroda and Union Bank of India.") == ["Bank of Baroda", "Union Bank of India"]


def test_citibank_splits():
    assert names("Citibank and Axis Bank.") == ["Citibank", "Axis Bank"]


def test_hsbc_line_gives_two_names():
    assert names("Standard Chartered Bank and The Hongkong and Shanghai Banking Corporation Limited.") == [
        "Standard Chartered Bank", "The Hongkong and Shanghai Banking Corporation Limited"]


def test_typographic_apostrophe_kept_as_plain():
    assert names("St Mary’s Co-op Bank Ltd.") == ["St Mary's Co-op Bank Ltd"]


def test_dropped_piece_listed_but_refund_label_not():
    banks, _ = issue_banks(["Public Offer Account Bank : Yes Bank Limited • Refund Bank : Axis Bank Limited"])
    assert [b["name"] for b in banks] == ["Yes Bank Limited"]
    assert issue_banks.dropped == []
    _bank_names("Foo Bank : Other Label : HDFC Bank Limited")
    assert _bank_names.dropped == ["Foo Bank : Other Label : HDFC Bank Limited"]


def test_line_found_but_nothing_storable():
    banks, idx = issue_banks(["Sponsor Banks : ab"])
    assert banks == [] and idx is not None
