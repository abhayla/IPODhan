"""E-bank-names: the banks an RHP or prospectus names under General Information, "Banker(s) to the Issue".

Each role is a heading on its own line, then one block per bank: the bank's name, its address and
contacts, and (usually) a SEBI registration line. Only a whole line that reads as a bank's name, at
the start of a block, is taken. The persister checks every name against SEBI's registers.
"""
import re

DOC_TYPES = ("RHP", "PROSPECTUS")

_HEADINGS = [
    ("SPONSOR_BANK", re.compile(r"^sponsor\s+banks?\s*(?:\(s\))?\s*:?$", re.I)),
    ("ESCROW_BANK", re.compile(r"^escrow\s+collection\s+banks?\s*(?:\(s\))?\s*:?$", re.I)),
    ("PUBLIC_ISSUE_BANK", re.compile(r"^public\s+(?:issue|offer)\s+account\s+banks?\s*(?:\(s\))?\s*:?$", re.I)),
]
_OTHER_HEADING = re.compile(r"^refund\s+banks?\s*(?:\(s\))?\s*:?$", re.I)
_END_OF_SECTION = re.compile(
    r"^(?:designated\s+intermediaries|self[\s-]+certified|syndicate|registrar|underwriter|statutory\s+auditor|"
    r"bankers?\s+to\s+(?:our|the)\s+company|legal\s+(?:advisor|counsel)|monitoring\s+agency)\b", re.I)
_BANK_NAME = re.compile(
    r"^(?:The\s+)?[A-Z][A-Za-z&.'()\- ]{1,70}?(?:Bank|BANK)(?:\s+(?:of|OF)\s+[A-Z][A-Za-z ]{2,30}?)?"
    r"(?:\s+(?:Limited|LIMITED|Ltd\.?))?$|^(?:State\s+)?Bank\s+of\s+[A-Z][a-z]+(?:\s+Limited)?$")
_ROLE_WORD = re.compile(r"\b(?:sponsor|escrow|refund|public|collection|account|self|syndicate)\b", re.I)
# The last line of the block before: what a second bank's name may follow.
_BLOCK_END = re.compile(r"^(?:SEBI\s+Reg|Corporate\s+Identi|CIN\b|Contact\s+Person|Website)", re.I)
_MAX_SECTION_LINES = 60


def _role_of(line):
    return next((role for role, rx in _HEADINGS if rx.match(line)), None)


def _banks_under(lines, start):
    names, previous = [], None
    for line in lines[start + 1:start + 1 + _MAX_SECTION_LINES]:
        if _role_of(line) or _OTHER_HEADING.match(line) or _END_OF_SECTION.match(line):
            break
        opens_block = previous is None or _BLOCK_END.match(previous)
        if opens_block and _BANK_NAME.match(line) and not _ROLE_WORD.search(line):
            names.append(line)
        elif previous is None:
            break  # the heading is not followed by a bank: a contents line or a sentence
        previous = line
    return names


def read(page_texts):
    """(banks [{name, role}], page index of the first one), or ([], None)."""
    lines, pages = [], []
    for page, text in page_texts:
        for raw in (text or "").splitlines():
            line = " ".join(raw.split())
            if line and not line.isdigit():  # a printed page number splits a block across pages
                lines.append(line)
                pages.append(page)
    banks, first_page, seen_roles = [], None, set()
    for i, line in enumerate(lines):
        role = _role_of(line)
        if role is None or role in seen_roles:
            continue
        names = _banks_under(lines, i)
        if not names:
            continue
        seen_roles.add(role)
        first_page = pages[i] if first_page is None else first_page
        banks.extend({"name": name, "role": role} for name in names)
    return banks, first_page
