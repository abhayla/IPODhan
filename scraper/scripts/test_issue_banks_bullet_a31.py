"""A31 - the price band advertisement prints the bank labels on one line separated by a bullet. `_bank_names` stopped
only at "|" or ".", so the whole run after a label became ONE bank name (prod ipo_intermediaries: "Axis Bank Limited U+2022
Sponsor Banks : HDFC Bank Limited"). The bullet must end a role's list like the pipe does."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from extract_filing import issue_banks  # noqa: E402


def test_bullet_separated_roles_are_split_by_role():
    lines = ["Escrow Collection Bank : Axis Bank Limited • Sponsor Banks : HDFC Bank Limited • Public Offer Account Bank : Kotak Mahindra Bank Limited"]
    banks, _ = issue_banks(lines)
    got = sorted((b["role"], b["name"]) for b in banks)
    assert got == [
        ("ESCROW_BANK", "Axis Bank Limited"),
        ("PUBLIC_ISSUE_BANK", "Kotak Mahindra Bank Limited"),
        ("SPONSOR_BANK", "HDFC Bank Limited"),
    ]


def test_refund_bank_label_never_lands_inside_a_name():
    lines = ["Public Offer Account Bank : Yes Bank Limited • Refund Bank : Axis Bank Limited • Sponsor Banks : ICICI Bank Limited"]
    banks, _ = issue_banks(lines)
    names = [b["name"] for b in banks]
    assert "Yes Bank Limited" in names and "ICICI Bank Limited" in names
    assert not any("•" in n or ":" in n for n in names)


def test_pipe_separated_still_works():
    banks, _ = issue_banks(["Sponsor Banks : HDFC Bank Limited | Escrow Collection Bank : Axis Bank Limited."])
    assert sorted((b["role"], b["name"]) for b in banks) == [("ESCROW_BANK", "Axis Bank Limited"), ("SPONSOR_BANK", "HDFC Bank Limited")]


def test_label_inside_a_role_value_is_dropped_not_filed():
    # prod 48c19421: "Refund Bank : Kotak Mahindra Bank Limited \u2022 Sponsor Banks : HDFC Bank Limited" was one stored name
    banks, _ = issue_banks(["Public Offer Account Bank : Refund Bank : Kotak Mahindra Bank Limited \u2022 Sponsor Banks : HDFC Bank Limited"])
    assert [(b["role"], b["name"]) for b in banks] == [("SPONSOR_BANK", "HDFC Bank Limited")]


def test_an_unlisted_separator_glyph_still_ends_the_value():
    banks, _ = issue_banks(["Sponsor Banks : HDFC Bank Limited \u25a0 Escrow Collection Bank : Axis Bank Limited"])
    assert sorted((b["role"], b["name"]) for b in banks) == [("ESCROW_BANK", "Axis Bank Limited"), ("SPONSOR_BANK", "HDFC Bank Limited")]
