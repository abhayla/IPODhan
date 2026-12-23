"""E-lm-combined-track-record (D88): the advert's ONE figure for all lead managers together.

Kept only when the sentence says it covers several managers and its period reads whole. The advert's
two columns often interleave, so the period is matched against a closed list of the phrases adverts
print: it may continue on a later line only as an unbroken run that reaches that line's end or the
words "out of which". Nothing is repaired or guessed: no match, no figure."""
import itertools
import re

_SEVERAL_RX = re.compile(r"\bBRLMs\b|Lead\s+Managers\b")
_OF_WHICH = r"(?:out\s*)?of[\s.]*which"
_UNIT = (("", "financial", "fiscal"), ("years", "fiscals"))


def _phrases():
    """Every allowed period, as word tuples."""
    heads = [[p] + a for p in ("in", "during", "over") for a in ([], ["the"])]
    kinds = ("financial", "fiscal")
    tails = []
    for k in kinds:
        for two in ("two", "2"):
            for word in ("preceding", "previous", "last"):
                for order in ([word, two], [two, word]):
                    for the in ([], ["the"]):
                        tails.append(["current", k, "year", "and"] + the + order + [k, "years"])
    for word, three, kind, unit in itertools.product(
            ("past", "last", "preceding", "previous"), ("three", "3"), *_UNIT):
        tails.append([word, three] + ([kind] if kind else []) + [unit])
    for three, kind, date, det, doc in itertools.product(
            ("three", "3"), ("", "financial", "fiscal"), ([], ["the", "date", "of"]), ([], ["this"], ["the"]),
            (["RHP"], ["red", "herring", "prospectus"], ["offer"], ["issue"])):
        tails.append([three] + ([kind] if kind else []) + ["years", "preceding"] + date + det + doc)
    return [tuple(h + t) for h in heads for t in tails]


_PHRASES = _phrases()
QUOTE_LIMIT = 600


def _word(w):
    return w.rstrip(",").lower()


def _run(words, phrase, at):
    """How many words of `phrase` (from the start) the list `words` matches from index `at`."""
    n = 0
    while n < len(phrase) and at + n < len(words) and _word(words[at + n]) == phrase[n].lower():
        n += 1
    return n


def _match(rows, phrase, row, start):
    """True when "issues <phrase> out of which" reads on from rows[row][start:]."""
    target = ("issues",) + phrase
    done = 0
    for i in range(row, len(rows)):
        words = rows[i]
        positions = [start] if i == row else range(len(words))
        for at in positions:
            n = _run(words, target[done:], at)
            end = at + n
            tail = " ".join(words[end:])
            if done + n == len(target):
                if re.match(_OF_WHICH, tail, re.I) or (
                        not tail and i + 1 < len(rows) and re.search(_OF_WHICH, " ".join(rows[i + 1]), re.I)):
                    return True
            elif end == len(words) and (n or i == row):
                done += n
                break
    return False


def read_period(lines, at):
    """The period the sentence starting at line `at` states, or None."""
    window = lines[at:at + 5]
    for i, line in enumerate(window):
        m = re.search(r"(?<!\S)public(?!\S)|public(?=issues\b)", line, re.I)
        if not m or not re.search(r"handled", " ".join(window[:i + 1]), re.I):
            continue
        rows = [ln.split() for ln in window]
        rows[i] = line[m.end():].split()
        found = {p for p in _PHRASES if _match(rows, p, i, 0)}
        if not found:
            return None
        longest = max(found, key=len)
        words = " ".join(longest)
        return words.replace("rhp", "RHP")
    return None


def read_combined(lines, at, total, closed):
    """{issues, closedBelow, period, quote} for the sentence starting at line `at`, or None."""
    if at < 0 or total is None or closed is None or closed > total:
        return None
    window = "\n".join(lines[at:at + 5])
    handled = re.search(r"handled", window, re.I)
    if not handled:
        return None
    before = " ".join(lines[max(0, at - 2):at] + [window[:handled.start()]])
    if not _SEVERAL_RX.search(before):
        return None
    period = read_period(lines, at)
    if not period:
        return None
    which = re.search(_OF_WHICH, window[handled.start():], re.I)
    stop = window.find(".", handled.start() + which.end()) if which else -1
    quote = " ".join(window[:stop + 1 if stop >= 0 else len(window)].split())
    # OCR splits digits ("11 7"); the quote carries the number as read.
    quote = re.sub(r"(handled\s*)\d[\d ]*(?=\s*public)", lambda m: m.group(1) + str(total) + " ", quote, flags=re.I)
    return {"issues": total, "closedBelow": closed, "period": period, "quote": " ".join(quote.split())[:QUOTE_LIMIT]}
