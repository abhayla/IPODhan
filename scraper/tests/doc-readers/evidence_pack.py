#!/usr/bin/env python3
"""Evidence pack for writing answers by hand (D32/D33): the pages of a PDF most likely to hold the
answer fields, as plain text, one `=== PAGE n ===` block per page (n is 1-based, the PDF page).
Independent of the reader under test: it uses pdftotext only.
Usage: evidence_pack.py <pdf> <out.txt> [max_chars]"""
import re
import subprocess
import sys

KEYS = [
    r"corporate identity number|CIN\b", r"price band|issue price|offer price", r"face value",
    r"lot size|market lot|bid lot|minimum bid lot", r"book running lead manager|lead manager|BRLM",
    r"designated stock exchange", r"the offer\b|summary of the offer|offer structure", r"fresh issue",
    r"offer for sale", r"qualified institutional buyers", r"bid/issue opens|issue opens on|bid/offer opens",
    r"bid/issue closes|issue closes on|bid/offer closes", r"registrar to the (offer|issue)", r"UPI.*(5|6|7)\.00",
]


def pages(pdf):
    out = subprocess.run(["pdftotext", "-layout", pdf, "-"], capture_output=True).stdout.decode("utf8", "ignore")
    return out.split("\f")


def main():
    pdf, out = sys.argv[1], sys.argv[2]
    cap = int(sys.argv[3]) if len(sys.argv) > 3 else 60000
    pp = pages(pdf)
    score = {}
    for i, t in enumerate(pp[:120]):
        s = sum(1 for k in KEYS if re.search(k, t, re.I))
        if i < 5:
            s += 100 - i
        score[i] = s
    chosen = sorted((i for i in score if score[i] >= 3), key=lambda i: -score[i])
    text, used = [], 0
    for i in sorted(chosen):
        block = f"=== PAGE {i + 1} ===\n{pp[i]}\n"
        if used + len(block) > cap:
            continue
        text.append(block)
        used += len(block)
    open(out, "w").write("".join(text))


main()
