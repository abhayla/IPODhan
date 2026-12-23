"""The objects table's unit comes from the table's own header. A sentence that names an amount, or two
headers that disagree, never decide it (plan item: a wrong unit is wrong by 10 or 100 times)."""
import json
import os

from objects_of_offer import read_objects_of_offer

FIXTURE = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "offer-terms",
                       "apar-advertisers-rhp-objects-pages.json")
HEADER = "Amount (\u20b9 in Lakhs)\nSr. No."


def _pages(extra_before_header):
    with open(FIXTURE, encoding="utf-8") as f:
        pages = [(i, t) for i, t in json.load(f)]
    assert HEADER in pages[0][1]
    pages[0] = (pages[0][0], pages[0][1].replace(HEADER, extra_before_header + HEADER))
    return pages


def test_the_real_table_is_read_in_lakhs():
    got = read_objects_of_offer(_pages(""))
    assert (got["state"], got["unit"]) == ("TABLE", "lakhs")


def test_a_sentence_naming_an_amount_does_not_set_the_unit():
    # The sentence is printed in the Oneindig RHP.
    got = read_objects_of_offer(_pages("or 10 crores, whichever is less through this Issue.\n"))
    assert (got["state"], got["unit"]) == ("TABLE", "lakhs")


def test_two_unit_headers_that_disagree_leave_the_table_blank():
    got = read_objects_of_offer(_pages("(\u20b9 in million)\n"))
    assert got["state"] == "UNREADABLE"
    assert got["reason"] == "objects_table_unit_unreadable"
