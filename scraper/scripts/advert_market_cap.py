"""The "post-Issue market capitalisation" row of a price band advert's offer-size table.

The row prints, at the floor and then at the cap, the shares after the issue and their value. A side
is kept only when shares x that band price equals the printed amount in the unit the table states,
so a figure OCR garbled is left blank rather than repaired by guess."""
import re

LABEL_RX = re.compile(r"Post[- ]?(?:[Il1]ssue|Offer)\s+mark\w{2}\s+capitali[sz]ati?on", re.I)
# OCR joins the rupee mark to "in" ("Rin Million") and drops one "l" of "Million".
_UNIT_RX = re.compile(r"\br?in\s+(?:[^\sA-Za-z0-9]+\s*)?(mil{1,2}ion|lakh|crore)", re.I)
_TABLE_HEAD_RX = re.compile(r"Floor\s+Price\s+of|Cap\s+Price\s+of|At\s+(?:the\s+)?(?:Floor|Cap)\s+Price", re.I)
_RUPEES_PER = {"million": 1_000_000.0, "lakh": 100_000.0, "crore": 10_000_000.0}
_NUMBER_RX = re.compile(r"\d[\d,]*(?:\.\d+)?")
# Printed amounts are rounded to two decimals of the table's unit.
_TOLERANCE = 0.0005
# No Indian issuer has fewer shares after an IPO than this; it keeps a stray figure out.
_MIN_SHARES = 100_000


def _row_numbers(row):
    """The row's figures, with the two separator misprints OCR and typesetters make repaired:
    a full stop before a group of three digits is a comma ("44,808.340"), and a comma before a
    final group of two digits is the decimal point ("50,283,51")."""
    m = LABEL_RX.search(row)
    tail = row[m.end():] if m else row
    tail = re.sub(r"(?<=\d)\.(?=\d{3}(?!\d))", ",", tail)
    tail = re.sub(r"(?<=\d),(\d{2})(?![\d,.])", r".\1", tail)
    return [t.replace(",", "") for t in _NUMBER_RX.findall(tail)]


def table_unit(lines, row_index):
    """The one unit stated between the table's price headings and the row, or None."""
    start = row_index
    for i in range(row_index, max(row_index - 16, -1), -1):
        if _TABLE_HEAD_RX.search(lines[i]):
            start = i
    units = {"million" if u.lower() == "milion" else u.lower()
             for i in range(start, row_index) for u in _UNIT_RX.findall(lines[i])}
    return units.pop() if len(units) == 1 else None


def _proven_pair(numbers, price, rupees_per_unit):
    """(shares, amount) of the one adjacent pair where shares x price is the amount."""
    found = set()
    for shares_text, amount_text in zip(numbers, numbers[1:]):
        if "." in shares_text:
            continue
        shares, amount = int(shares_text), float(amount_text)
        if shares < _MIN_SHARES or amount <= 0:
            continue
        if abs(shares * price / (amount * rupees_per_unit) - 1) <= _TOLERANCE:
            found.add((shares, amount))
    return found.pop() if len(found) == 1 else None


def read_row(lines, row_index, floor, cap):
    """(unit, {"floor": (shares, amount) | None, "cap": ...}); unit None proves nothing."""
    unit = table_unit(lines, row_index)
    sides = {"floor": None, "cap": None}
    if unit:
        numbers = _row_numbers(lines[row_index])
        for side, price in (("floor", floor), ("cap", cap)):
            if price:
                sides[side] = _proven_pair(numbers, price, _RUPEES_PER[unit])
    low, high = sides["floor"], sides["cap"]
    # More shares are issued at the floor, and the company is worth less there.
    if low and high and floor != cap and (low[0] < high[0] or not low[1] < high[1]):
        sides = {"floor": None, "cap": None}
    return unit, sides
