"""Proof that running the field readers on a saved text step gives the same envelope as a full read.

Usage: python replay_parity.py [--baseline <older scripts dir>] FILE.pdf:DOC_TYPE[:SME] ...
Prints one line per filing and exits 1 when any envelope differs. With --baseline it also compares the
full read with that older checkout's extractor, which shows the split itself changed nothing."""
import base64
import json
import os
import subprocess
import sys
import time

import extract_filing
import text_step


def _envelope(out):
    return json.loads(json.dumps({k: v for k, v in out.items() if k != "text_step"}, default=str))


def _baseline(directory, path, doc_type, segment):
    argv = [sys.executable, os.path.join(directory, "extract_filing.py"), path, "--doc-type", doc_type]
    if segment == "SME":
        argv.append("--sme")
    done = subprocess.run(argv, capture_output=True, text=True, check=True, cwd=directory)
    return json.loads(done.stdout)


def check(path, doc_type, segment="MAINBOARD", baseline=None):
    opened = {"tables": 0, "lines": 0}
    original = extract_filing.run

    def counting_run(*args, **kwargs):
        for key, name in (("tables", "tables_for_page"), ("lines", "lines_for_page")):
            inner = kwargs.get(name)
            if inner is not None:
                def wrapped(index, _inner=inner, _key=key):
                    opened[_key] += 1
                    return _inner(index)
                kwargs[name] = wrapped
        return original(*args, **kwargs)

    extract_filing.run = counting_run
    try:
        started = time.time()
        full = extract_filing.extract(path, doc_type, segment, emit_text_step=True)
        full_seconds = time.time() - started
        if "text_step" not in full:
            return {"file": os.path.basename(path), "same": False, "why": "no text step saved (unread pages)"}
        packed = base64.b64decode(full["text_step"]["data"])
        started = time.time()
        replay = extract_filing.extract(path, doc_type, segment, saved_text_step=packed)
        replay_seconds = time.time() - started
    finally:
        extract_filing.run = original
    step = text_step.unpack(packed)
    full_envelope = json.loads(json.dumps(extract_filing._strip_nul_bytes(_envelope(full))))
    result = {
        "file": os.path.basename(path), "doc_type": doc_type,
        "same": _envelope(full) == _envelope(replay),
        "pages": len(step["page_texts"]), "ocr_pages": len(step["ocr_confidence"]),
        "table_opens": opened["tables"] // 2, "line_opens": opened["lines"] // 2,
        "fields": len(full.get("fields") or []), "full_s": round(full_seconds, 1),
        "replay_s": round(replay_seconds, 1), "saved_kb": round(len(packed) / 1024),
    }
    if baseline:
        result["same_as_baseline"] = _baseline(baseline, path, doc_type, segment) == full_envelope
    return result


def main():
    argv = sys.argv[1:]
    baseline = None
    if argv[:1] == ["--baseline"]:
        baseline, argv = os.path.abspath(argv[1]), argv[2:]
    failed = False
    for spec in argv:
        path, doc_type, *segment = spec.split(":")
        result = check(path, doc_type, segment[0] if segment else "MAINBOARD", baseline)
        print(json.dumps(result), flush=True)
        failed = failed or not result["same"] or result.get("same_as_baseline") is False
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
