#!/usr/bin/env python3
"""E-DOC-pr3b: score the offer-text readers against text-answers.json. Compare only: it never writes answers.

text-answers.json was written by a separate reader that saw only the page text, never a reader's output.
Usage: python3 score_text_facts.py <folder of the manifest's PDFs, each named <sha256>.pdf>
"""
import collections
import json
import multiprocessing
import os
import re
import sys

import pdfplumber

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "scripts"))
import offer_text_facts as reader  # noqa: E402

_norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s).lower())
_num = lambda s: float(re.sub(r"[^0-9.]", "", s))


def verdict(field, key, got):
    """CORRECT, NONE_CORRECT, MISSED, DIFFERS (read it again by hand) or UNSCORED."""
    if key["status"] == "UNCLEAR":
        return "UNSCORED"
    if key["status"] == "NOT_PRINTED":
        if got is None:
            return "MISSED"  # the reader could not tell that there is none
        return "NONE_CORRECT" if got == [] else "DIFFERS"
    if not got:
        return "MISSED"
    want = key["value"]
    if field == "about":
        same = _norm(want)[:80] in _norm(got)
    elif field == "strengths":
        same = len(got) == len(want) and all(_norm(g["text"]).startswith(_norm(w)[:30]) for g, w in zip(got, want))
    elif field == "sellers":
        by = {_norm(i["name"]): i for i in got}
        same = len(by) == len(want) and set(by) == {_norm(i["name"]) for i in want} and all(
            i.get("shares") in (None, by[_norm(i["name"])]["sharesOffered"]) for i in want)
    else:
        figures = sorted(_num(i["amount_printed"]) for i in want
                         if i.get("amount_printed") and re.search(r"\d", i["amount_printed"]))
        same = len(got) == len(want) and figures == sorted(
            i["printed_amount"] for i in got if i["printed_amount"] is not None)
    return "CORRECT" if same else "DIFFERS"


def _page(pdf, i, take):
    """One page's words or tables, its layout released: a 600-page document does not fit in memory."""
    page = pdf.pages[i]
    try:
        return take(page)
    finally:
        page.close()


def read(pdf):
    pages = [(i, _page(pdf, i, lambda p: p.extract_text() or "")) for i in range(len(pdf.pages))]
    lines = lambda i: reader.lines_from_words(_page(pdf, i, lambda p: p.extract_words(extra_attrs=["fontname"])))
    sellers = reader.read_selling_shareholders(pages, lines)
    return {
        "about": reader.read_about(pages, lines)["value"],
        "strengths": reader.read_strengths(pages, lines)["items"],
        # A stated "no offer for sale" is an empty list; a list that was not read is a miss.
        "sellers": sellers["items"] if sellers["state"] in ("TABLE", "STATED_NONE") else None,
        "objects": reader.read_objects_table(pages, lambda i: _page(pdf, i, lambda p: p.extract_tables()))["items"],
    }


def one(job):
    folder, keys = job
    with pdfplumber.open(os.path.join(folder, keys["sha256"] + ".pdf")) as pdf:
        return read(pdf)


def main(folder):
    answers = json.load(open(os.path.join(HERE, "text-answers.json"), encoding="utf-8"))
    docs = sorted(answers)
    with multiprocessing.Pool(4, maxtasksperchild=1) as pool:
        readings = pool.map(one, [(folder, answers[d]) for d in docs], chunksize=1)
    totals = collections.defaultdict(collections.Counter)
    for doc, got in zip(docs, readings):
        keys = answers[doc]
        for field in ("about", "strengths", "sellers", "objects"):
            if field in keys:
                v = verdict(field, keys[field], got[field])
                totals[field][v] += 1
                if v == "DIFFERS":
                    print("DIFFERS", doc, field)
    for field, c in totals.items():
        print(field, dict(c))


if __name__ == "__main__":
    main(sys.argv[1])
