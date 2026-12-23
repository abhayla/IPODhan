"""Scores kpi_table's period figures against the two-reader answer set (answers/*.json beside this file).

Usage: python3 score.py <dir with <docId>.json page texts {"pages": [[index, text], ...]}>
CORRECT same value; WRONG a different value for an answered cell; MISSED answered, not read;
EXTRA read but not in the answers (each one must be checked on the page: it may be a wrong value).
"""
import collections
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "scripts"))
import kpi_table  # noqa: E402

MONEY = ("totalAssets", "totalLiabilities", "totalBorrowing", "reserves")


def score(answers, page_texts):
    rows, refused = kpi_table.period_rows(page_texts)
    read = {(k, r["periodEnd"]): r[k] for r in rows for k in r["cells"]}
    left = {(c["metric"], c["periodEnd"]) for c in answers["leftOut"]}
    why = {(k, "%04d-%02d-%02d" % p): w for k, p, _b, w in refused}
    out = []
    for c in answers["cells"]:
        key = (c["metric"], c["periodEnd"])
        want = c["value"] * kpi_table.UNIT_CRORE[c["unit"]] if c["metric"] in MONEY else c["value"]
        got = read.pop(key, None)
        if got is None:
            out.append(("MISSED", key, want, why.get(key, "not_seen"), c["page"]))
        elif abs(got - want) <= (max(0.011, abs(want) * 0.0005)):
            out.append(("CORRECT", key, want, got, c["page"]))
        else:
            out.append(("WRONG", key, want, got, c["page"]))
    for key, got in read.items():
        if key not in left:
            out.append(("EXTRA", key, None, got, None))
    return out


def main(text_dir):
    total = collections.Counter()
    by_metric = collections.defaultdict(collections.Counter)
    for path in sorted((HERE / "answers").glob("*.json")):
        answers = json.loads(path.read_text(encoding="utf-8"))
        texts = pathlib.Path(text_dir) / (answers["docId"] + ".json")
        if not texts.exists():
            print("NO TEXT", answers["docId"])
            continue
        pages = [tuple(x) for x in json.loads(texts.read_text(encoding="utf-8"))["pages"]]
        for verdict, key, want, got, page in score(answers, pages):
            total[verdict] += 1
            by_metric[key[0]][verdict] += 1
            if "-v" in sys.argv and verdict != "CORRECT":
                print(verdict, answers["docId"], key[0], key[1], want, got, "p%s" % page)
    for metric, c in sorted(by_metric.items()):
        printed = c["CORRECT"] + c["WRONG"] + c["MISSED"]
        print("%-17s printed %3d read %3d wrong %d missed %3d extra %d" % (
            metric, printed, c["CORRECT"], c["WRONG"], c["MISSED"], c["EXTRA"]))
    print(dict(total))


if __name__ == "__main__":
    main(sys.argv[1])
