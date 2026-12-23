"""Fresh issue / offer for sale shares read off an SME prospectus cover (D75, row E-sme-split-from-docs).

The fixtures are the first four pages of real offer documents (provenance in each .meta.json). The expected
counts were read off each cover by hand.
"""
import json
import os

import pytest

import extract_filing as ef

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures", "cover-split")


def pages(slug):
    with open(os.path.join(FIXTURES, slug + ".json"), encoding="utf-8") as fh:
        return [(int(p[0]), p[1]) for p in json.load(fh)]


def headline(page_texts, doc_type="RHP"):
    emit = ef.Emitter("x")
    ef.extract_offering_headline(page_texts, emit, "SME", "lakhs", doc_type=doc_type)
    return emit.fields


def split(fields):
    return tuple(fields.get(n, {}).get("value") for n in
                 ("cover_fresh_shares", "cover_ofs_shares", "cover_market_maker_shares"))


@pytest.mark.parametrize("slug, doc_type, expected", [
    ("meta-tech-ventures", "PROSPECTUS", (1681600, 419200, 105600)),
    ("neptune-holidays", "RHP", (3705600, 902400, 368000)),
    ("maharaja-polyfab", "PROSPECTUS", (4531200, 1120000, 544000)),
    ("a-j-packaging-ltd", "RHP", (2750000, 250000, 150400)),
    ("airpro-technology-india-ltd", "PROSPECTUS", (2920000, 680000, 180000)),
    ("govindah-nutrition-ltd", "RHP", (4049600, 0, 204000)),
    ("conceptia-technologies", "RHP", (2601600, 0, 131200)),
    ("shree-balajee-tapes-and-packaging-ltd", "PROSPECTUS", (1450800, 0, 73200)),
    ("aditya-creative-ornaments-ltd", "RHP", (5196000, 0, 264000)),
    ("ecofuel-systems-india", "RHP", (6002400, 0, 301200)),  # footnote star stuck to "EQUITY"
])
def test_the_split_is_read_from_the_cover(slug, doc_type, expected):
    assert split(headline(pages(slug), doc_type)) == expected


def test_a_cover_that_states_neither_a_split_nor_no_offer_for_sale_stays_blank():
    fields = headline(pages("shree-siddhivinayak-greentech-industries-ltd"))
    assert split(fields) == (None, None, None)


@pytest.mark.parametrize("old, new", [
    ("9,02,400", "9,02,000"),      # the two parts no longer add up to the total
    ("37,05,600", "46,08,000"),    # fresh repeats the total beside an offer for sale
])
def test_parts_that_do_not_add_up_stay_blank(old, new):
    changed = [(i, t.replace(old, new)) for i, t in pages("neptune-holidays")]
    assert split(headline(changed)) == (None, None, None)


def test_an_offer_for_sale_without_a_share_count_is_never_read_as_all_fresh():
    changed = [(i, t.replace("9,02,400", "[●]")) for i, t in pages("neptune-holidays")]
    assert split(headline(changed)) == (None, None, None)


def test_a_draft_prospectus_gives_no_split():
    assert split(headline(pages("meta-tech-ventures"), "DRHP")) == (None, None, None)
