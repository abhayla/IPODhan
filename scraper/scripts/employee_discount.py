"""The employee discount an offer document or price band advert prints.

A price band advert is a newspaper page read by OCR: the rupee sign comes out as R, #, a CJK glyph, nothing at
all, or a digit. A highlighted line can drop out of the OCR text altogether, so silence never proves there is no
discount: only a printed "no discount" does.
"""
import re

_PAGES = 6
# The rupee sign as text layers and OCR give it: itself, a letter, or whatever non-ASCII glyph OCR picked.
# "[" is not one: "[●]" is a blank still to be filled.
_RUPEE = r"(?:[^\x00-\x7f]|`|#|INR|Rs\.?|R|F)"
# OCR can drop every space on a headline line ("ADISCOUNTOFR5PEREQUITYSHARE"), so none is required.
_AMOUNT_RX = re.compile(
    r"(?P<employee>employee\s*)?discount\s*of\s*(?P<rupee>" + _RUPEE + r")?\s*(?P<amount>\d[\d,]*(?:\.\d+)?)"
    r"\s*(?:/-)?\s*(?:\([^)]*\)\s*)?per\s*equity\s*share"
    r"(?P<tail>[^.]{0,80}?eligible\s*employees)?", re.I)
_NONE_RX = re.compile(
    r"\bno\s+(?:employee\s+)?discount\s+(?:is\s+)?(?:being\s+)?(?:offered\s+)?to\s+(?:the\s+)?eligible\s+employees"
    r"|\bemployee\s+discount\s*[:\-–—]\s*(?:nil\b|not\s+applicable)", re.I)
# A rupee sign read as a digit joins the amount: "₹170" comes out as "7170".
_RUPEE_DIGITS = ("2", "7")


def read_employee_discount(page_texts):
    """{"value", "page", "quote"}, or None when the document does not prove one answer."""
    found = []
    for number, text in page_texts[:_PAGES]:
        flat = " ".join((text or "").split())
        for m in _AMOUNT_RX.finditer(flat):
            if not (m.group("employee") or m.group("tail")):
                continue
            digits = m.group("amount").replace(",", "")
            amount = float(digits)
            unsafe = amount <= 0 or (not m.group("rupee") and len(digits) > 1 and digits.startswith(_RUPEE_DIGITS))
            value = None if unsafe else int(amount) if amount.is_integer() else amount
            # OCR glues the amount to its neighbours ("R5PER", "of14"); the quote keeps it a word of its own.
            start, end = m.start("amount") - m.start(), m.end("amount") - m.start()
            quote = " ".join((m.group(0)[:start], m.group("amount"), m.group(0)[end:])).replace("  ", " ")
            found.append((value, number, quote))
        found.extend((0, number, m.group(0)) for m in _NONE_RX.finditer(flat))
    values = {value for value, _page, _quote in found if value is not None}
    if len(values) != 1:
        return None
    value, page, quote = next(f for f in found if f[0] is not None)
    return {"value": value, "page": page, "quote": quote}
