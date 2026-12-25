"""Objects-of-the-issue layouts read from REAL filings (row E-read-objects-27dec).

Each fixture under scraper/tests/fixtures/objects-layouts/ is the pdfplumber text (and ruled tables) of the
pages the reader needs, taken from the document at its "url". Amounts were checked against the PDF page image.
"""

import copy
import json
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import objects_of_offer as oo  # noqa: E402
import offer_text_facts as facts  # noqa: E402

FIX = os.path.join(HERE, "..", "tests", "fixtures", "objects-layouts")


def load(name):
    with open(os.path.join(FIX, name + ".json"), encoding="utf-8") as fh:
        doc = json.load(fh)
    return [(int(i), t) for i, t in doc["pages"]], {int(k): v for k, v in doc.get("tables", {}).items()}


def read(pages, tables):
    return facts.read_objects_table(pages, lambda i: tables.get(i, []))


def amounts(result):
    return [i["printed_amount"] for i in result["items"]]


@pytest.mark.parametrize("name,page,unit,expected", [
    # lettered sub-rows summed into their numbered object; the column paid from the net proceeds
    ("sillverton-industries", 133, "million", [1329.16, 600.0, 373.25]),
    # one object, no general corporate purposes row, equal to the net proceeds
    ("incred-holdings-ltd", 153, "million", [7066.55]),
    # "Fund Raise Objective" heading, table carried over to the next page
    ("meta-tech-ventures", 81, "lakhs", [950.64, 183.52]),
    # "Total Estimated Cost" equal to the deployment column
    ("paptech-corp-ltd", 94, "lakhs", [1600.0, 1550.0, None]),
    # lower-case lettered rows with a description column
    ("yogiraj-powertech-ltd", 89, "lakhs", [4028.82, 700.0]),
    # headed "Objects of the Offer", with no "utilisation of net proceeds" line near it
    ("a-j-packaging-ltd", 93, "lakhs", [700.0, 2930.0, None]),
    # headed "Purpose"
    ("watrana-rentals-ltd", 89, "lakhs", [9812.67, None]),
    # no ruling lines, column headings repeated on the next page
    ("swara-baby-products-ltd", 139, "million", [1982.06, 1000.0, 275.0, None]),
])
def test_real_layouts_are_read(name, page, unit, expected):
    got = read(*load(name))
    assert got["reason"] is None and got["page"] == page
    assert amounts(got) == expected
    assert {i["printed_unit"] for i in got["items"]} == {unit}


def test_labels_are_the_filings_whole_words():
    got = read(*load("sillverton-industries"))
    assert [i["label"] for i in got["items"]][1:] == [
        "Repayment and/or pre-payment, in part or full, of certain borrowings availed by our Company",
        "General corporate purposes"]
    assert got["items"][0]["label"].endswith("Manufacturing Facility and repayment of bridge loan")
    swara = read(*load("swara-baby-products-ltd"))
    assert swara["items"][3]["label"] == ("Funding inorganic growth through unidentified acquisitions and other "
                                          "strategic initiatives and general corporate purposes")


def replaced(pages, old, new, only=None):
    return [(i, t.replace(old, new) if only is None or i in only else t) for i, t in pages]


@pytest.mark.parametrize("name,old,new", [
    ("incred-holdings-ltd", "7,066.55", "7,166.55"),       # net proceeds no longer match the list
    ("yogiraj-powertech-ltd", "4,728.82", "4,928.82"),
    ("sillverton-industries", "2,302.41", "2,402.41"),
])
def test_a_list_that_does_not_add_up_to_the_net_proceeds_stays_blank(name, old, new):
    pages, tables = load(name)
    assert read(replaced(pages, old, new), tables)["items"] == []


def test_an_unpriced_list_needs_each_amount_printed_twice():
    pages, tables = load("a-j-packaging-ltd")
    pages = [(i, t if i in (93, 94) else t.replace("700.00", "").replace("2930.00", "").replace("2,930.00", ""))
             for i, t in pages]
    assert read(pages, tables)["items"] == []


def test_a_cost_table_whose_issue_share_differs_stays_blank():
    pages, tables = load("paptech-corp-ltd")
    tables = copy.deepcopy(tables)
    for rows in tables[94]:
        for row in rows:
            for k in range(len(row) - 1, -1, -1):
                if row[k] == "1,600.00":
                    row[k] = "900.00"
                    break
    assert read(pages, tables)["items"] == []


@pytest.mark.parametrize("name", ["carlsberg-india", "encube-ethicals-ltd"])
def test_a_pure_offer_for_sale_is_proven(name):
    got = oo.read_objects_of_offer(load(name)[0])
    assert got["state"] == "STATED_NONE" and got["reason"] == oo.NO_FRESH_ISSUE_REASON


def test_a_fresh_issue_printed_anywhere_else_still_blocks_the_pure_offer_answer():
    pages = load("carlsberg-india")[0] + [(600, "The Fresh Issue will be used as described above.")]
    assert oo.read_objects_of_offer(pages)["reason"] == oo.FRESH_ISSUE_ELSEWHERE_REASON


def aj_edited(edit):
    pages, tables = load("a-j-packaging-ltd")
    tables = copy.deepcopy(tables)
    edit(tables)
    return read(pages, tables)


def test_a_table_after_the_general_corporate_purposes_row_is_not_joined_on():
    def add_loans(tables):
        for table in tables[93]:
            table[:] = [row for row in table if not any((c or "").strip().lower().startswith("total") for c in row)]
        tables[94] = [[["Particulars", "Amount"], ["Term loan of DBS Bank", "160.00"],
                       ["Machinery loan", "900.00"], ["Total", "1,060.00"]]]

    assert amounts(aj_edited(add_loans)) in ([700.0, 2930.0, None], [])


def test_a_row_with_no_readable_amount_is_never_dropped_from_a_list():
    def blank_one(tables):
        for table in tables[93]:
            for row in table:
                if "2930.00" in row:  # neither a serial number nor an amount can be read
                    row[:] = [None if (c or "").strip() in ("2", "2930.00") else c for c in row]

    assert aj_edited(blank_one)["items"] == []


def test_an_amount_with_no_object_blanks_the_list():
    def blank_label(tables):
        for table in tables[93]:
            for row in table:
                if "2930.00" in row:
                    row[:] = [c if c == "2930.00" else None for c in row]

    assert aj_edited(blank_label)["items"] == []


def a_j_first_row(change):
    def edit(tables):
        for table in tables[93]:
            for k, row in enumerate(table):
                if "700.00" in row:
                    table[k:k + 1] = change(row)
                    return

    return aj_edited(edit)


@pytest.mark.parametrize("change", [
    # serial number and amount both unreadable
    lambda row: [[None if c in ("1", "700.00") else c for c in row]],
    # amount unreadable and no serial column
    lambda row: [["Up to 700.00" if c == "700.00" else ("" if c == "1" else c) for c in row]],
    # label on one row, serial and amount on the next
    lambda row: [[None if c in ("1", "700.00") else c for c in row],
                 ["1" if c == "1" else ("700.00" if c == "700.00" else None) for c in row]],
])
def test_a_lost_first_object_never_leaves_a_partial_unpriced_list(change):
    assert a_j_first_row(change)["items"] == []


def test_an_equal_number_about_something_else_does_not_prove_an_unpriced_amount():
    pages, tables = load("a-j-packaging-ltd")
    pages = [(i, t if i in (93, 94) else t.replace("700.00", "").replace("2930.00", "").replace("2,930.00", ""))
             for i, t in pages]
    pages.append((200, "Rent of the registered office\nPaid for the year 700.00\nSecurity deposit 2930.00"))
    assert read(pages, tables)["items"] == []


RULED_HEADER = ["Sr. No.", "Particulars", "Amount"]
RULED_END = [["", "Total", "[●]"]]


def ruled_rows(*rows):
    return facts._objects_rows([RULED_HEADER, *rows, *RULED_END], "lakhs")


GCP_ROW = ["3", "General corporate purposes", "[●]"]


@pytest.mark.parametrize("rows", [
    # a named, numbered object with no readable amount, first or in the middle
    (["1", "Repayment of loans", ""], ["2", "Working capital", "2930.00"], GCP_ROW),
    (["1", "Repayment of loans", "700.00"], ["2", "Working capital", ""], GCP_ROW),
    (["1", "Repayment of loans", "700.00"], ["2", "Working capital", "2930.00 approx"], GCP_ROW),
    # the same with no serial numbers
    (["", "Repayment of loans", "700.00"], ["", "Working capital", ""], ["", "General corporate purposes", "[●]"]),
    (["", "Repayment of loans", "700.00 approx"], ["", "Working capital", "2930.00"],
     ["", "General corporate purposes", "[●]"]),
])
def test_the_ruled_reader_never_drops_a_row_with_no_readable_amount(rows):
    assert ruled_rows(*rows) is None


def test_the_ruled_reader_keeps_a_parent_whose_parts_are_priced():
    got = ruled_rows(["1", "Capital expenditure", ""], ["", "a) Plant and machinery", "700.00"],
                     ["2", "Working capital", "2930.00"], GCP_ROW)
    assert [i["printed_amount"] for i in got] == [700.0, 2930.0, None]
