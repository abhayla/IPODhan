"""E-eps-borrowings-revenue-read: the total borrowings a filing prints is published only when a second
place agrees, and the two borrowing rows beside it (long term and short term) can confirm or refute it.

Every fixture page is the real pdfplumber text of a public filing; the source URL is beside it.
"""
import json
import os

import kpi_table

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")


def pages(name):
    with open(os.path.join(FIXTURES, "%s-borrowings-pages.json" % name), encoding="utf-8") as fh:
        return [(i, t) for i, t in json.load(fh)["pages"]]


def borrowings(page_texts):
    rows = kpi_table.period_rows(page_texts)[0]
    return {r["periodEnd"]: r["totalBorrowing"] for r in rows if "totalBorrowing" in r}


def test_a_capitalisation_total_confirmed_by_the_two_borrowing_rows_is_read():
    # Rs 2,993.55 million, printed once; long term 170.66 + short term 2,822.89 on another page adds up to it.
    assert borrowings(pages("ujin"))["2026-06-30"] == 299.36


def test_a_table_total_confirmed_by_the_two_borrowing_rows_is_read():
    got = borrowings(pages("airpro"))
    assert got["2026-03-31"] == 4.97 and got["2025-03-31"] == 8.96


def test_a_total_the_two_borrowing_rows_do_not_add_up_to_is_refused():
    assert "2026-03-31" not in borrowings(pages("harit"))


def test_the_sum_of_the_two_rows_is_never_published_on_its_own():
    only_rows = [p for p in pages("ujin") if p[0] in (0, 439)]
    assert borrowings(only_rows) == {}
