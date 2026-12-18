"""A31c-W1/W2: a typographic apostrophe or an en dash inside a bank name must not cut the name short, and a piece the
reader drops must be named on stderr (the node side logs it)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from extract_filing import issue_banks  # noqa: E402


def _names(line):
    banks, _ = issue_banks([line])
    return sorted((b["role"], b["name"]) for b in banks)


def test_right_single_quote_stays_in_the_name():
    assert _names("Sponsor Banks : St Mary\u2019s Co-op Bank Ltd | Escrow Collection Bank : Axis Bank Limited") == [
        ("ESCROW_BANK", "Axis Bank Limited"), ("SPONSOR_BANK", "St Mary's Co-op Bank Ltd")]


def test_en_dash_inside_a_word_stays_in_the_name():
    assert _names("Sponsor Banks : Saraswat Co\u2013operative Bank Limited") == [("SPONSOR_BANK", "Saraswat Co-operative Bank Limited")]
    assert _names("Sponsor Banks : The Kalupur Commercial Co\u2010operative Bank Limited") == [("SPONSOR_BANK", "The Kalupur Commercial Co-operative Bank Limited")]


def test_spaced_en_dash_still_ends_the_value():
    assert _names("Sponsor Banks : HDFC Bank Limited \u2013 Escrow Collection Bank : Axis Bank Limited") == [
        ("ESCROW_BANK", "Axis Bank Limited"), ("SPONSOR_BANK", "HDFC Bank Limited")]


def test_dropped_piece_is_named_on_stderr(capsys):
    banks, _ = issue_banks(["Sponsor Banks : Foo"])
    assert banks == []
    assert "dropped a piece that is not shaped like a bank name: 'Foo'" in capsys.readouterr().err
