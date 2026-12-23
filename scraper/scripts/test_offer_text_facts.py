"""Document reading PR 3b: offer_text_facts.py on real pages of the Appl Containers RHP."""
import copy
import json
import pathlib

import offer_text_facts as o

_FIXTURE = pathlib.Path(__file__).parents[1] / "tests/fixtures/extractor/appl-containers-ltd-rhp-offer-text-pages.json"
_PAGES = json.loads(_FIXTURE.read_text(encoding="utf-8"))


def _read(reader, pages=_PAGES):
    by_index = {p["index"]: p["lines"] for p in pages}
    return reader([(p["index"], p["text"]) for p in pages], lambda i: by_index.get(i, []))


def test_about_is_the_overview_paragraph_with_its_page():
    answer = _read(o.read_about)
    assert answer["value"].startswith("We are a manufacturing company with a primary focus on container manufacturing")
    assert answer["value"].endswith(".") and answer["page"] == 251 and answer["quote"] == answer["value"]


def test_strengths_are_each_heading_and_first_sentence():
    items = _read(o.read_strengths)["items"]
    assert len(items) >= 4
    assert items[0]["text"] == ("Experienced promoters and professional management with domain knowledge. "
                                "We are led by experienced Promoters in the fabrication and manufacturing industry.")
    assert all(i["quote"] == i["text"] and i["page"] >= 259 for i in items)


def test_a_strengths_list_whose_end_is_not_found_is_not_published():
    cut = [p for p in _PAGES if p["index"] <= 259]
    assert _read(o.read_strengths, cut)["items"] == []


def test_every_selling_shareholder_with_their_shares():
    answer = _read(o.read_selling_shareholders)
    assert answer["state"] == "TABLE" and len(answer["items"]) == 8
    first = answer["items"][0]
    assert (first["name"], first["holderType"], first["sharesOffered"]) == ("Hasmukhbhai Meghjibhai Viradiya", "PROMOTER", 522500)


def _cover_with(old, new):
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    for line in pages[0]["lines"]:
        for word in line["words"]:
            if word["text"] == old:
                word["text"] = new
    return pages


def test_one_unreadable_seller_row_refuses_the_whole_table():
    answer = _read(o.read_selling_shareholders, _cover_with("5,22,500", "5,22,5OO"))
    assert answer["items"] == []


def test_a_top_ten_only_cover_is_refused():
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    lines = pages[0]["lines"]
    n = next(i for i, l in enumerate(lines) if "DETAILS OF" in o._text(l).upper() and "SALE" in o._text(l).upper())
    lines[n]["words"] += [{"text": t, "x0": 500 + k, "x1": 501 + k, "bold": True} for k, t in enumerate(["TOP", "TEN"])]
    answer = _read(o.read_selling_shareholders, pages)
    assert answer["items"] == [] and answer["reason"] == "cover_lists_only_top_sellers"


def test_a_table_headed_top_ten_selling_shareholders_is_refused():
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    lines = pages[0]["lines"]
    n = next(i for i, l in enumerate(lines) if "DETAILS OF" in o._text(l).upper() and "SALE" in o._text(l).upper())
    head = {"words": [{"text": t, "x0": 200 + 9 * k, "x1": 208 + 9 * k, "bold": True}
                      for k, t in enumerate(["TOP", "TEN", "SELLING", "SHAREHOLDERS"])], "top": 0, "bottom": 1}
    lines.insert(n + 1, head)
    assert _read(o.read_selling_shareholders, pages)["reason"] == "cover_lists_only_top_sellers"


def _line(text, x0=72, bold=True, top=0):
    words = [{"text": t, "x0": x0 + 40 * k, "x1": x0 + 40 * k + 30, "bold": bold} for k, t in enumerate(text.split())]
    return {"words": words, "top": top, "bottom": top + 10}


def test_a_capitals_heading_right_under_the_strengths_heading_does_not_crash():
    lines = [_line("OUR COMPETITIVE STRENGTHS"), _line("EXPERIENCED PROMOTER TEAM", top=20),
             _line("Our promoters have run the business for years.", bold=False, top=40)]
    answer = o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda i: lines)
    assert answer["items"] == []
