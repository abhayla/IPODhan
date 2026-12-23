"""E-doc-city-country-word: no country or state word as a city, and two wrong lead manager lists,
on real page captures (Annu Projects PROSPECTUS, ESDS DRHP)."""
import json
import os

import pytest

import cover_block
import issuer_address

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures")


def pages(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as f:
        return [tuple(p) for p in json.load(f)["page_texts"]]


@pytest.mark.parametrize("address,state", [
    ("12 MG Road, Bhubaneswar Unit, Orissa 751001", "Odisha"),
    ("Plot 5, Gujarat, 395007", None),
    ("Plot 5, Some Estate, Bharat, 400001", None),
    ("Plot 5, Republic of India, 400001", None),
])
def test_a_country_or_state_word_is_never_the_city(address, state):
    city, _why = issuer_address._city(address, state)
    assert city is None


@pytest.mark.parametrize("address,state,city", [
    ("Kandivali West, Mumbai, Maharashtra, India, 400067", "Maharashtra", "Mumbai"),
    ("Kandivali West, Mumbai, Maharashtra, Bharat 400067", "Maharashtra", "Mumbai"),
    ("College Square, Cuttack, Orissa 753001", "Odisha", "Cuttack"),
    ("Sector 17, Chandigarh 160017", None, "Chandigarh"),
    ("Okhla, New Delhi, Delhi 110020", "Delhi", "New Delhi"),
])
def test_a_city_is_still_read(address, state, city):
    assert issuer_address._city(address, state)[0] == city


def test_a_cover_sentence_starting_book_running_lead_manager_is_not_the_table_heading():
    brlm, _reg = cover_block._cover_tables(pages("annu-prospectus-cover-pages.json"))
    assert not any("Equity Shares" in n for n in brlm["names"] or [])


def test_prose_is_never_a_firm_name():
    ok, *_ = cover_block.check_firm_names([
        "The Equity Shares offered through this Prospectus are proposed to be listed on BSE Limited"])
    assert ok is not True
    assert cover_block.check_firm_names(["Bank of Baroda Capital Markets Limited",
                                         "Motilal Oswal Investment Advisors Limited"])[0] is True


def test_both_lead_managers_are_read_when_the_second_term_starts_the_second_line():
    names, _page = cover_block._definition_rows(pages("esds-drhp-definitions-page.json"))["brlm"]
    assert names == ["DAM Capital Advisors Limited", "Systematix Corporate Services Limited"]
