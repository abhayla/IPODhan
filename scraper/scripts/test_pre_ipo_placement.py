"""Pre-IPO placement read from the offer document (row E-plan-promoter-extras).

Only the price band advert reader emitted `pre_ipo_placement`, so an IPO whose RHP states it
stayed blank. Every sentence below is copied from a real RHP.
"""
import pytest

import extract_filing as ef


def _read(text, doc_type="RHP"):
    emit = ef.Emitter(doc_type)
    ef.extract_rhp([(0, "cover"), (1, text)], emit, segment="SME", doc_type=doc_type)
    return emit.fields.get("pre_ipo_placement")


@pytest.mark.parametrize("sentence", [
    # harit-industries p44
    "40 Our Company did not undertake any pre-IPO placement.",
    # shreyas-fabtech p100
    "13. Our Company, has not made any Pre-IPO Placement from the date of filing of Draft Red Herring Prospectus.",
    # govindah-nutrition p94, anjali-labtech p134
    "DETAILS OF PRE-IPO PLACEMENT Our Company is not contemplating a Pre-IPO Placement.",
    # oswal-cables p117 (en dash)
    "Details of pre-IPO placement Our Company is not contemplating a pre\u2013IPO placement.",
    # alps-digital-devices p318
    "Details of pre-IPO placement We do not propose to undertake any pre-IPO placement before the Issue.",
    # vishwas-refoils p89, wrapped as the PDF text layer prints it
    "39) Our Company does not propose to undertake any\npre-IPO Placement.",
    # apar-advertisers p251
    "h) Our Company has not undertaken any pre-IPO placement, accordingly the requirement of reporting the same to "
    "the stock exchange was not applicable to our Company.",
])
def test_a_stated_no_is_read_as_false(sentence):
    record = _read(sentence)
    assert record["value"] is False
    assert record["page"] == 1
    assert record["state"] == "VALUE"


def test_a_stated_placement_is_read_as_true():
    # supreet-chemicals p1
    record = _read(
        "# Our Company, in consultation with the BRLM, has undertaken a private placement of Equity Shares, as "
        "permitted under applicable law, aggregating up to \u20b9 990.00 million (the \u201cPre-IPO Placement\u201d).")
    assert record["value"] is True


@pytest.mark.parametrize("sentence", [
    # a-j-packaging p12: definitions boilerplate
    "The Offer proceeds from the Fresh Issue, including the proceeds, if any, received pursuant to the Pre-IPO Placement.",
    # atomberg p60
    "to the extent of their participation in the Offer for Sale, any Pre-IPO Placement and any secondary transactions",
    # a-j-packaging p306 / apar p85: an undertaking to report, not a statement
    "Our Company shall also ensure that any pre-IPO placement shall be reported to the stock exchange(s).",
    # a plan, not an event
    "Our Company, in consultation with the BRLM, may consider a Pre-IPO Placement of up to 20% of the Fresh Issue.",
    # an exception leaves the answer open
    "Our Company has not undertaken any pre-IPO placement other than as disclosed below.",
    # travelstack p406: another issuer's figures
    "#As per Prospectus excluding pre-ipo placement",
])
def test_text_that_states_neither_stays_blank(sentence):
    assert _read(sentence)["value"] is None


def test_contradicting_statements_stay_blank():
    text = ("Our Company has undertaken a Pre-IPO Placement of 10,00,000 Equity Shares. "
            "Our Company is not contemplating a Pre-IPO Placement.")
    record = _read(text)
    assert record["value"] is None
    assert record["state"] == "REFUSED"


def test_a_draft_prospectus_does_not_answer():
    # A placement can still happen after the DRHP is filed.
    assert _read("Our Company is not contemplating a Pre-IPO Placement.", doc_type="DRHP") is None
