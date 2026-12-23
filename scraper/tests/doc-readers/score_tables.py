"""Score the shareholding and peer readers cell by cell against table-answers/.

    node run-doc-readers.mjs --fetch-only                  # downloads the documents, named by sha256
    mkdir -p /tmp/tables && node ../../scripts/table-gate.mjs --list | xargs -P 4 -I{} python3 score_tables.py --out /tmp/tables {}
    node ../../scripts/table-gate.mjs --check /tmp/tables                # the fail rules live there

Without --out it prints the misses and each table's totals for the ids given (all answered documents by default).

The answers were read blind from each document's pages; a value the reader
gives that differs from them, or that they do not carry, counts as WRONG.
"""

import glob
import json
import logging
import os
import re
import sys
import tempfile
import time

import pdfplumber

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "scripts"))

from peer_companies import extract_peer_companies  # noqa: E402
from shareholding_tables import extract_shareholding  # noqa: E402

DOC_DIR = os.environ.get("DOC_TESTSET_CACHE") or os.path.join(tempfile.gettempdir(), "ipodhan-doc-testset")
SHARE_CELLS = {
    "promoter_pct_pre": (0, "pctPre"), "promoter_pct_post": (0, "pctPost"),
    "promoter_shares_pre": (0, "sharesPre"), "promoter_shares_post": (0, "sharesPost"),
    "public_pct_pre": (1, "pctPre"), "public_shares_pre": (1, "sharesPre"),
}
PEER_CELLS = {
    "closing_price": ("closing_price",), "face_value": ("face_value",),
    "pe": ("pe", "pe_basic", "pe_diluted"),
    "eps_basic": ("eps_basic", "eps_basic_and_diluted"),
    "eps_diluted": ("eps_diluted", "eps_basic_and_diluted"),
    "ronw_pct": ("ronw_pct",), "nav": ("nav",),
}


def number(value):
    if value is None:
        return None
    text = re.sub(r"[\s,%₹]", "", str(value))
    negative = text.startswith("(")
    try:
        x = float(text.strip("()*#^@"))
    except ValueError:
        return None
    return -x if negative else x


def name_key(name):
    return re.sub(r"[^a-z]", "", (name or "").lower().replace("limited", "").replace("ltd", ""))[:8]


class Document:
    """Page texts for every page (cheap), tables on demand."""

    def __init__(self, path):
        self.pdf = pdfplumber.open(path)
        self.texts = []
        for i, page in enumerate(self.pdf.pages):
            self.texts.append((i, page.extract_text() or ""))
            page.close()
        self._tables = {}

    def tables(self, i):
        if i not in self._tables:
            self._tables[i] = self.pdf.pages[i].extract_tables() if i < len(self.pdf.pages) else []
            self.pdf.pages[i].close()
        return self._tables[i]


def score_shareholding(expected, document, tally, out):
    result, _reason = extract_shareholding(document.texts, document.tables)
    rows = result["rows"] if result else None
    for cell, (row, key) in SHARE_CELLS.items():
        want = number((expected.get(cell) or {}).get("value"))
        got = rows[row][key] if rows else None
        # No public holder prints no row; 0 is the same fact.
        if want is None and got == 0 and cell.startswith("public"):
            want = 0.0
        judge(cell, want, got, tally, out)


def score_peers(expected, document, issuer, tally, out):
    result, _reason = extract_peer_companies(document.texts, document.tables, issuer)
    got = {name_key(p.get("name")): p for p in (result["peers"] if result else [])}
    for row in expected["rows"]:
        peer = got.pop(name_key(row["name"]), None)
        for cell, keys in PEER_CELLS.items():
            want = number(row.get(cell))
            values = [number(peer.get(k)) for k in keys if peer and peer.get(k) is not None]
            match = next((v for v in values if want is not None and v is not None and abs(v - want) < 0.005), None)
            judge("%s %s" % (row["name"][:12], cell), want, match if match is not None else next(iter(values), None), tally, out)
    for extra in got.values():
        tally["wrong"] += 1
        out.append("peer not in the answers: %s" % extra.get("name"))


def judge(label, want, got, tally, out):
    if want is None and got is None:
        return
    if want is None:
        tally["wrong"] += 1
        out.append("%s WRONG (none printed) got %s" % (label, got))
    elif got is None:
        tally["missed"] += 1
        out.append("%s missed %s" % (label, want))
    elif abs(want - got) < 0.005:
        tally["correct"] += 1
    else:
        tally["wrong"] += 1
        out.append("%s WRONG expected %s got %s" % (label, want, got))


def score_document(answer, entry):
    """One document's cell counts for both tables, plus the lines naming what was missed or wrong."""
    tables = {t: {"correct": 0, "missed": 0, "wrong": 0} for t in ("shareholding", "peers")}
    misses = []
    pdf = os.path.join(DOC_DIR, entry["sha256"] + ".pdf")
    if not os.path.exists(pdf):
        raise FileNotFoundError("not downloaded")
    document = Document(pdf)
    if "shareholding" in answer:
        score_shareholding(answer["shareholding"], document, tables["shareholding"], misses)
    if "peers" in answer:
        score_peers(answer["peers"], document, entry["company"], tables["peers"], misses)
    document.pdf.close()
    return {"docId": entry["id"], "tables": tables, "misses": misses}


def main(argv):
    logging.disable(logging.CRITICAL)
    out_dir = None
    if "--out" in argv:
        at = argv.index("--out")
        out_dir = argv[at + 1]
        argv = argv[:at] + argv[at + 2:]
    with open(os.path.join(HERE, "manifest.json"), encoding="utf-8") as fh:
        manifest = {d["id"]: d for d in json.load(fh)["documents"]}
    ids = argv or sorted(os.path.basename(p)[:-5] for p in glob.glob(os.path.join(HERE, "table-answers", "*.json")))
    status = 0
    for doc_id in ids:
        started = time.time()
        try:
            with open(os.path.join(HERE, "table-answers", doc_id + ".json"), encoding="utf-8") as fh:
                report = score_document(json.load(fh), manifest[doc_id])
        except Exception as error:  # a document that cannot be scored is reported and never passes
            report = {"docId": doc_id, "error": "%s: %s" % (type(error).__name__, error)}
            status = 1
        print("%s %ds %s" % (doc_id, time.time() - started, json.dumps(report.get("tables") or report["error"])), flush=True)
        for line in report.get("misses", []):
            print("  " + line)
        if out_dir:
            with open(os.path.join(out_dir, doc_id + ".json"), "w", encoding="utf-8") as fh:
                json.dump(report, fh)
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
