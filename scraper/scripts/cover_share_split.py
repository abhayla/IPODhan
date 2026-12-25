"""Fresh issue / offer for sale / market maker share counts printed on a prospectus cover (D75).

A split is returned only when the cover's own counts settle it: fresh + offer for sale equal the offer's
total shares. The market maker's reservation is inside that total, so it is read as a cross-check and never
added or subtracted. Anything else returns a reason, never a guess.
"""
import re

_COUNT = r"(\d{1,3}(?:,\d{2,3})+|\d{4,})\s*(?:/-)?\s*[\^&*#@~$]*\s*"
_UPTO = r"(?:OF\s+)?(?:UP\s*TO\s+)?"
_FRESH_RX = re.compile(r"\bFRESH\s+(?:ISSUE|OFFER)\s+" + _UPTO + _COUNT + r"EQUITY\s+SHARES", re.I)
# "of" or "up to" is required: a table header ("Fresh Offer & Offer for Sale 29,20,000") names the FRESH count.
_OFS_RX = re.compile(
    r"\bOFFER\s+FOR\s+SALE\s+(?:OF\s+(?:UP\s*TO\s+)?|UP\s*TO\s+)" + _COUNT + r"EQUITY\s+SHARES", re.I)
# An offer for sale the cover announces without a count we can read: never treated as absent.
_OFS_UNCOUNTED_RX = re.compile(r"\bOFFER\s+FOR\s+SALE\s+OF\s+(?:UP\s*TO\s+)?\[", re.I)
_MARKET_MAKER_RX = (
    re.compile(r"\bRESERVATION\s+OF\s+(?:UP\s*TO\s+)?" + _COUNT + r"EQUITY\s+SHARES", re.I),
    re.compile(_COUNT + r"EQUITY\s+SHARES(?:(?!EQUITY\s+SHARES).){0,260}?"
               r"RESERVED\s+FOR\s+(?:THE\s+)?SUBSCRIPTIONS?\s+BY\s+(?:THE\s+)?MARKET\s+MAKER", re.I),
)


def _values(rx, text):
    return {int(m.group(1).replace(",", "")) for m in rx.finditer(text)}


def read_split(blob, total_shares, states_no_ofs):
    """({"fresh": n, "ofs": n, "market_maker": n|None}, None) or (None, why).

    total_shares: the share count of the cover's offer sentence. states_no_ofs: the cover says the offer
    for sale is nil / not applicable, or that the entire issue is fresh.
    """
    if not total_shares:
        return None, "the cover states no total share count"
    text = re.sub(r"\s+", " ", blob)
    fresh, ofs = _values(_FRESH_RX, text), _values(_OFS_RX, text)
    if len(fresh) > 1 or len(ofs) > 1:
        return None, "the cover prints different fresh %s / offer for sale %s counts" % (sorted(fresh), sorted(ofs))
    if ofs:
        n_ofs = ofs.pop()
        n_fresh = fresh.pop() if fresh else (0 if n_ofs == total_shares else None)
        if n_fresh is None or n_fresh + n_ofs != total_shares:
            return None, "fresh %s + offer for sale %s != total %d" % (n_fresh, n_ofs, total_shares)
    else:
        if _OFS_UNCOUNTED_RX.search(text):
            return None, "an offer for sale is named without a share count"
        if fresh:
            n_fresh = fresh.pop()
            if n_fresh != total_shares:
                return None, "fresh %d != total %d and no offer for sale count" % (n_fresh, total_shares)
        elif states_no_ofs:
            n_fresh = int(total_shares)
        else:
            return None, "the cover states neither the split nor that there is no offer for sale"
        n_ofs = 0
    makers = set()
    for rx in _MARKET_MAKER_RX:
        makers |= _values(rx, text)
    maker = makers.pop() if len(makers) == 1 else None
    if maker is not None and not 0 < maker < total_shares:
        return None, "market maker reservation %d is not inside the total %d" % (maker, total_shares)
    return {"fresh": n_fresh, "ofs": n_ofs, "market_maker": maker}, None


_AMOUNT_RX = re.compile(r"(?<![\d.,])(\d{1,3}(?:,\d{2,3})*\.\d{2})\s*(LAKHS?|LACS|CRORES?|MILLION)?\b", re.I)
_RUPEES_PER = {"lakh": 100_000, "lac": 100_000, "crore": 10_000_000, "million": 1_000_000}


def read_fixed_price_amounts(blob, split, price):
    """({"fresh": n, "ofs": n, "total": n}, unit) printed on a fixed price cover, or None.

    An amount is taken only when the cover prints it and it is the leg's shares x the one price, to the
    rounding of its own two decimals. Each leg must carry its unit; the total (a table cell whose unit
    can sit a column away) must be printed as that same leg unit's figure.
    """
    printed = [(float(m.group(1).replace(",", "")), (m.group(2) or "").lower().rstrip("s"))
               for m in _AMOUNT_RX.finditer(re.sub(r"\s+", " ", blob))]
    units = {}
    for unit, per in _RUPEES_PER.items():
        found = {}
        for leg, shares in (("fresh", split["fresh"]), ("ofs", split["ofs"]),
                            ("total", split["fresh"] + split["ofs"])):
            hits = {value for value, own in printed
                    if (own == unit or (leg == "total" and not own))
                    and abs(value * per - shares * price) <= per * 0.005 + 0.5}
            if len(hits) == 1:
                found[leg] = hits.pop()
        if len(found) == 3:
            units[unit] = found
    if len(units) != 1:
        return None
    unit, found = units.popitem()
    return found, unit
