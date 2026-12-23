"""Is the peer table we read the whole one the document compares against?

A peer set with a company missing changes the average a reader sees, so it is
held blank instead. The document is its own witness: the basis-for-offer-price
pages print the highest and lowest P/E of the peer set.
"""

import re

_NUM = r"([\d,]+\.\d+|\d+)"
# Only a highest/lowest that belongs to a P/E block: EV/EBITDA and RoNW print
# their own.
_EXTREME = {
    label: re.compile(r"P\s*/\s*E[^\n]*\n(?:[^\n]*\n){0,6}?[^\n]*?\b%s\b[^\d\n]{0,20}%s" % (label, _NUM), re.I)
    for label in ("Highest", "Lowest")
}
# Printed to two decimals, so anything wider than rounding is a different figure.
_TOLERANCE = 0.011


def _number(text):
    try:
        return float(str(text).replace(",", "").strip("*#^@ ()x"))
    except ValueError:
        return None


def printed_extremes(texts):
    """``(highest, lowest)`` P/E the section prints; None where it prints none."""
    whole = "\n".join(t or "" for t in texts)
    found = {label: pattern.search(whole) for label, pattern in _EXTREME.items()}
    return tuple(_number(found[k].group(1)) if found[k] else None for k in ("Highest", "Lowest"))


def missing_peer_reason(peers, texts):
    """Why the peer set is incomplete, or None when nothing says it is."""
    highest, lowest = printed_extremes(texts)
    values = [
        v
        for p in peers
        for v in (_number(p[k]) for k in ("pe", "pe_basic", "pe_diluted") if p.get(k) is not None)
        if v is not None
    ]
    if not values:
        return None
    if highest is not None and highest > max(values) + _TOLERANCE:
        return "the document's highest P/E %s is above every peer read" % highest
    if lowest is not None and lowest < min(values) - _TOLERANCE:
        return "the document's lowest P/E %s is below every peer read" % lowest
    return None
