#!/usr/bin/env python3
"""Does a change turn a right live value wrong? (row E-live-values-before-review, D179)

Seeds a throwaway local database with what the live site stores for the current IPOs, runs the base code and the
changed code over it, and lists every value that differs. Two things are run: the filing save step over the same
reader output, and the field-plan walk with only its document fetcher (NSE, BSE and Chittorgarh need the network). It FAILS when the changed code alters
a value the base code keeps as the live site has it, and says CANNOT JUDGE when it cannot tell.
Case it was built for: PR 2290 wrote Travelstack's fresh issue 200.00 cr over the right 198.71 cr.

  live-value-check.py snapshot --out DIR            read the live list and pages; print the provenance reads to run
  live-value-check.py snapshot --out DIR --dispatch also run those read-only Actions reads and save their logs
  live-value-check.py run --snapshot DIR --inputs DIR --head <ref> [--base <ref>] [--read-documents] [--base-fix <commit>]

It never writes anywhere but the local databases lvcheck_base and lvcheck_head, and never reaches the server by SSH.
A document that cannot be downloaded here is read from the server's stored copy (document-copies-read.yml, read-only),
accepted only when its bytes match the fingerprint the live page stores; with no such copy the IPO stays not judged.
Exit: 0 pass, 1 a right value changed, 2 refused to run, 3 cannot judge or partial run (--slugs or --base).
Only a plain 'Live values: PASS @ <sha>' line satisfies the pre-review paperwork check.
--base-fix applies one fixed line (the registrar row's missing IPO id, commit 0469f9d2) to the base, only for an IPO
whose unpatched base fails to save with that crash. The commit must be in the head and change that file by that line only.
"""
import argparse
import base64
import binascii
import datetime as dt
import glob
import gzip
import html
import hashlib
import http.client
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import uuid
import zipfile
import zlib

SITE = 'https://ipodhan.com'
REPO = 'abhayla/IPODhan'
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
DOC_ORDER = ['DRHP', 'RHP', 'PRICE_BAND_AD', 'PROSPECTUS']
TABLES = ['ipos', 'ipo_details', 'financial_data', 'financial_statements', 'ipo_intermediaries', 'ipo_valuation',
          'anchor_investors', 'peer_companies', 'ipo_promoters', 'ipo_objects', 'ipo_reservations', 'ipo_shareholders']
ONE_ROW = {'ipos', 'ipo_details', 'financial_data'}
ROW_KEYS = ('fiscal_year', 'basis', 'is_consolidated', 'role', 'normalized_name', 'pricing_event', 'investor_name',
            'name', 'company_name', 'category', 'purpose', 'shareholder_name')
SKIP = {'id', 'ipo_id', 'anchor_investor_id'}
WALK_DRIVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'live-value-walk.ts')
WALK_ENTRY = 'scraper/scripts/lvc-walk.ts'
# What the driver runs: the document fetcher with everything it imports, and these. Any other file the walk's
# builders import (admin holds, exchange override, network fetchers) is not run, so a change to it is not exercised.
WALK_FETCHER = 'scraper/src/services/field-plan-walk-doc-fetcher.ts'
WALK_RUN_FILES = {f'scraper/src/services/{n}.ts' for n in
                  ('field-plan-walk', 'field-plan-walk-deps', 'field-plan-planting', 'field-plan-walk-stored-values',
                   'field-plan-walk-child-rows-reader')}
WALK_TABLES = ('ipos', 'ipo_details')  # the tables whose receipts the document fetcher reads values from
OLD_RECEIPT = re.compile(r'^  receipt (\w+)\.(\w+)(?:\[(.*?)\])? (\w+)-(\w+) = (.*) \((TEXT|OCR|MIXED|null)\)$')
FLAGS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'live-value-flags.env')


# The one line --base-fix may apply to the base. Fixed here so the option cannot be used for any other change.
BASE_FIX_FILE = 'packages/shared/src/repositories/ipo-intermediaries-repository.ts'
BASE_FIX_OLD = '          await tx.insert(ipoIntermediaries).values(registrar as never);\n'
BASE_FIX_NEW = '          await tx.insert(ipoIntermediaries).values({ ...registrar, ipoId } as never);\n'
BASE_FIX_CRASH = 'Failed to fill the registrar contact for IPO'


class Refused(Exception):
    pass


# ---------- pure decisions ----------

def current_slugs(rows, today):
    """Open, upcoming, or closed within the last 7 days (D177)."""
    out = []
    for r in rows:
        close = r.get('closeDate')
        recent = False
        if close:
            when = dt.datetime.fromisoformat(close.replace('Z', '+00:00'))
            day = when.astimezone(IST).date() if when.tzinfo else when.date()
            recent = 0 <= (today - day).days <= 7
        if r.get('status') in ('OPEN', 'UPCOMING') or recent:
            out.append(r['slug'])
    return sorted(set(out))


def same(a, b):
    if a is None or b is None:
        return a is None and b is None
    try:
        if not isinstance(a, bool) and not isinstance(b, bool):
            return float(a) == float(b)
    except (TypeError, ValueError):
        pass
    return a == b


def row_key(table, row):
    if table in ONE_ROW:
        return ()
    return tuple(str(row.get(k)) for k in ROW_KEYS if k in row)


def comparable(row):
    return {k: v for k, v in row.items() if k not in SKIP and not k.endswith('_at') and k != 'last_updated'}


def cells(state):
    """{(table, rowkey, field): value}; rows sharing a key are compared as one sorted group."""
    out = {}
    for table, rows in state.items():
        groups = {}
        for r in rows:
            groups.setdefault(row_key(table, r), []).append(comparable(r))
        for key, group in groups.items():
            if len(group) == 1:
                out[(table, key, '(row)')] = True
                for field, value in group[0].items():
                    out[(table, key, field)] = value
            else:
                out[(table, key, '(rows)')] = sorted(json.dumps(g, sort_keys=True) for g in group)
    return out


NAME_KEYS = ('normalized_name', 'name', 'company_name', 'investor_name', 'shareholder_name', 'purpose')
# NSE/BSE prove a value only where the exchange outranks the offer document (not price, lot, face value or sizes).
EXCHANGE_PROVEN = {'open_date', 'close_date', 'listing_date', 'isin', 'symbol'}
LONG_FORMS = {'ltd': 'limited', 'pvt': 'private', 'co': 'company'}


def words(text):
    """Page text or a name as space-separated lowercase words, so markup, case and punctuation do not matter."""
    text = re.sub(r'\\+u([0-9a-fA-F]{4})', lambda m: chr(int(m[1], 16)), html.unescape(str(text)))
    return ' ' + ' '.join(LONG_FORMS.get(w, w) for w in re.findall(r'[^\W_]+', text.lower())) + ' '


def same_answer(got, value):
    date = isinstance(got, str) and isinstance(value, str) and re.match(r'\d{4}-\d\d-\d\d', got) and got[:10] == value[:10]
    return bool(date) or same(got, value)


def exchange_proof(witnesses, table, field, value, live):
    """The NSE/BSE answer stored on the live site, when every such answer is the new value, the live value is not one,
    and each was given after the live value was written: an answer the live write already had proves no change."""
    if value is None or field not in EXCHANGE_PROVEN:
        return None
    heard = [(w, written) for t, f, w, written in witnesses if t == table and snake(f) == field
             and w.get('source') in ('NSE', 'BSE') and w.get('outcome') == 'SUPPLIED' and w.get('value') is not None]
    answers = [w for w, _ in heard]
    if any(not w.get('at') or written in (None, 'null') or w['at'] <= written for w, written in heard):
        return None
    if not answers or not all(same_answer(w['value'], value) for w in answers) or (live is not None and same_answer(live, value)):
        return None
    w = answers[-1]
    return f"{w['source']} gave {w['value']} ({w.get('at', '')[:10]})"


def names_of(cells_, table, key):
    out = [cells_.get((table, key, f)) for f in NAME_KEYS]
    for group in (cells_.get((table, key, '(rows)')) or []):
        out += [json.loads(group).get(f) for f in NAME_KEYS]
    return [n for n in out if isinstance(n, str) and len(words(n).strip()) > 3]


def source_of(sources, head, table, key, field):
    named = sources.get((table, field)) or next((head[(table, key, f)] for f in ('source', 'source_document_type', 'data_source')
                                                  if head.get((table, key, f))), None)
    return named or 'not recorded'


def judge_child(slug, table, key, base, head, public, sources):
    """One finding per child row: live child rows are never seeded, so what readers see decides."""
    fields = sorted(f for f in {k[2] for k in set(base) | set(head) if k[:2] == (table, key)} if f != '(row)')
    diff = [f for f in fields if not same(base.get((table, key, f)), head.get((table, key, f)))]
    if not diff:
        return None
    label = f"{slug} {table}[{','.join(key)}]"
    lost = [f for f in diff if base.get((table, key, f)) is not None]
    item = {'slug': slug, 'table': table, 'at': label, 'live': 'not read', 'base': {f: base.get((table, key, f)) for f in diff},
            'head': {f: head.get((table, key, f)) for f in diff}}
    names = names_of(base, table, key) or names_of(head, table, key)
    if public is None:
        return {**item, 'verdict': 'CANNOT', 'why': 'not checked: the public page or API could not be read'}
    if not names:
        return {**item, 'verdict': 'CANNOT', 'why': 'not checked: the row has no name to look for on the public page'}
    shown = any(words(n) in public for n in names)
    if lost:
        if shown:
            return {**item, 'verdict': 'FAIL', 'why': 'the public page or API shows this row'}
        return {**item, 'verdict': 'UNSEEN', 'why': 'the public page and API do not show this row'}
    if shown:  # a value found elsewhere on the page says nothing about this row, so no search can call it blank
        return {**item, 'verdict': 'CANNOT', 'why': 'not checked: readers see this row and the script cannot tell the field was blank'}
    src = ', '.join(sorted({source_of(sources, head, table, key, f) for f in diff}))
    return {**item, 'verdict': 'FILLED', 'why': f'source {src}'}


def judge(slug, live, base, head, known, public=None, blank=frozenset(), witnesses=(), sources=None):
    """live/base/head: cells(). known: {(table, field)} whose live value the snapshot really holds.
    public: words() of the public page and API, None when unread. blank: {(table, field)} readers see empty."""
    found, sources = [], sources or {}
    every = set(base) | set(head)
    for k in sorted(every, key=str):
        table, key, field = k
        if table not in ONE_ROW:
            continue
        b, h, l = base.get(k), head.get(k), live.get(k)
        if field == '(row)':
            continue
        is_known = (table, field) in known and (table, key, '(row)') in live
        label = f"{slug} {table}.{field}"
        item = {'slug': slug, 'table': table, 'at': label, 'live': l if is_known else 'not read', 'base': b, 'head': h}
        if same(b, h):
            if is_known and not same(l, h):
                found.append({**item, 'verdict': 'BOTH'})
            continue
        proof = exchange_proof(witnesses, table, field, h, l) if is_known else None
        was_blank = (is_known and l is None) or (not is_known and b is None and (table, field) in blank)
        if is_known and same(h, l):
            verdict, why = 'KEPT', 'changed code keeps the live value'
        elif was_blank and h is not None:
            verdict, why = 'FILLED', f'source {source_of(sources, head, table, key, field)}'
            if b is not None:
                why += f'; the base code fills {b} instead'
        elif proof:
            verdict, why = 'PROVEN', proof
        elif is_known and l is not None and same(b, l):
            verdict, why = 'FAIL', 'live value blanked' if h is None else 'live value changed'
        elif is_known:
            verdict, why = 'CANNOT', 'neither side keeps the live value'
        else:
            verdict, why = 'CANNOT', 'not checked: the live value of this field was not read'
        found.append({**item, 'verdict': verdict, 'why': why})
    for table, key in sorted({k[:2] for k in every if k[0] not in ONE_ROW}, key=str):
        item = judge_child(slug, table, key, base, head, public, sources)
        if item:
            found.append(item)
    return found


def overall(findings, judged, unjudged, unexercised, partial_scope):
    """unjudged: {slug: reason}. Returns (word, exit code)."""
    if any(f['verdict'] == 'FAIL' for f in findings):
        return 'FAIL', 1
    if not judged or unjudged or unexercised or any(f['verdict'] == 'CANNOT' for f in findings):
        return 'CANNOT-JUDGE', 3
    return ('PARTIAL-PASS', 3) if partial_scope else ('PASS', 0)


def base_fix(commit_diff, base_text, head_text, in_head):
    """The base file with the one crash-fix line applied, or Refused. commit_diff is the named commit's diff of that file."""
    if not in_head:
        raise Refused('--base-fix commit is not part of the head')
    changed = [x for x in commit_diff.splitlines(True) if x[:1] in ('+', '-') and not x.startswith(('+++', '---'))]
    if changed != ['-' + BASE_FIX_OLD, '+' + BASE_FIX_NEW]:
        raise Refused(f'--base-fix commit changes {BASE_FIX_FILE} by something that is not exactly the one crash-fix line')
    if BASE_FIX_NEW not in head_text or BASE_FIX_OLD in head_text:
        raise Refused('--base-fix: the head does not hold the crash-fix line')
    if base_text.count(BASE_FIX_OLD) != 1:
        raise Refused('--base-fix: the base does not hold the broken line exactly once')
    return base_text.replace(BASE_FIX_OLD, BASE_FIX_NEW)


SOURCE_NAMED = re.compile(r'\b(page|p)\.? ?\d+\b|\bNSE\b|\bBSE\b', re.I)


def apply_judgements(findings, fixed_slugs, judgements):
    """On a base-fixed IPO a value both sides move away from live may be the fix's own write, so it needs a judgement:
    {"at": "<slug> <table>.<field>", "live": v, "head": v, "judgement": "right"|"wrong", "proof": "<offer page or NSE/BSE>"}."""
    for j in judgements:
        if j.get('judgement') not in ('right', 'wrong') or not SOURCE_NAMED.search(str(j.get('proof') or '')):
            raise Refused(f"judgement for {j.get('at')}: needs 'right' or 'wrong' and a proof naming an offer-document page or NSE/BSE")
    out, used = [], set()
    for f in findings:
        if f['verdict'] != 'BOTH' or f['slug'] not in fixed_slugs:
            out.append(f)
            continue
        at = f['at'].split(' [')[0]
        hits = [n for n, j in enumerate(judgements) if j.get('at') == at and same(j.get('live'), f['live']) and same(j.get('head'), f['head'])]
        used.update(hits)
        answers = {judgements[n]['judgement'] for n in hits}
        if len(answers) > 1:
            raise Refused(f'two different judgements for {at}')
        verdict, why = {'right': 'SETTLED', 'wrong': 'FAIL', None: 'CANNOT'}[next(iter(answers), None)], 'base fixed: both sides move it away from live'
        out.append({**f, 'verdict': verdict, 'why': f"{why}; {judgements[hits[0]]['proof']}" if hits else f'{why}; not judged'})
    unused = [j.get('at') for n, j in enumerate(judgements) if n not in used]
    if unused:
        raise Refused(f'a judgement line matches no listed value (field, live and new value must be exact): {unused}')
    return out


def read_judgements(path):
    if not path:
        return []
    with open(path, encoding='utf-8') as fh:
        return [json.loads(x) for x in fh if x.strip()]


def cmd_settle(a):
    """Apply judgements to a saved run report, without running the two sides again."""
    with open(a.report_in, encoding='utf-8') as fh:
        rep = json.load(fh)
    if not rep.get('baseFix'):
        raise Refused('settle is only for a run made with --base-fix')
    repo = sh(['git', 'rev-parse', '--show-toplevel']).strip()
    with open(os.path.join(a.snapshot, 'meta.json')) as fh:
        current = json.load(fh).get('current') or []
    provs = {}
    for f in sorted(glob.glob(os.path.join(a.snapshot, 'prov*.txt*'))):
        provs.update(parse_provenance(read_text(f)))
    head, base = rep['head'], rep['base']
    seen = set(rep['judged']) | set(rep['unjudged'])
    missed = [s for s in current if s not in seen and (s not in provs or newest_documents(provs[s]))]
    partial = bool(missed) or not current or base != sh(['git', '-C', repo, 'merge-base', 'origin/main', head]).strip()
    findings = apply_judgements(rep['findings'], rep['baseFixedFor'], read_judgements(a.judgements))
    report(findings, rep['judged'], rep['unjudged'], [], rep['unexercised'])
    word, code = overall(findings, rep['judged'], rep['unjudged'], rep['unexercised'], partial)
    print('\n' + run_line(head, findings))
    print(result_line(word, head, base, rep['judged'], current, findings, (rep['baseFix'], rep['baseFixedFor'])))
    return code


def needs_base_fix(output):
    return BASE_FIX_CRASH in output


def check_base_fix_used(commit, used):
    if commit and not used:
        raise Refused('--base-fix: the unpatched base did not fail to save with the registrar crash on any IPO, so it is not allowed')


def local_db_url(url):
    u = urllib.parse.urlparse(url)
    if {k.lower() for k in urllib.parse.parse_qs(u.query, keep_blank_values=True)} & {'host', 'hostaddr'}:
        raise Refused('database URL has a host or hostaddr query parameter, which overrides the host: refused')
    if u.hostname not in ('localhost', '127.0.0.1'):
        raise Refused(f'database host {u.hostname} is not this machine: this check only writes a local scratch database')
    return u


def check_reader_packages(find=importlib.util.find_spec):
    """The same packages production reads with; a missing OCR engine would read scanned pages as blank on both sides."""
    missing = [m for m in ('pdfplumber', 'pypdfium2', 'rapidocr_onnxruntime') if find(m) is None]
    if missing:
        raise Refused(f"reader packages missing: {', '.join(missing)}; install scraper/scripts/requirements.txt and requirements-constraints.txt, and the OCR requirements")


def check_age(taken, now, max_hours):
    hours = (now - taken).total_seconds() / 3600
    if hours > max_hours:
        raise Refused(f'snapshot is {hours:.0f} h old (limit {max_hours}): live values may have changed, take a new one')


def inputs_for(inputs_dir, slug, doc_type, reader_changed):
    """(base json, head json) or a reason why this document cannot be run."""
    d = os.path.join(inputs_dir, slug) if inputs_dir else ''
    pair = [os.path.join(d, f'{doc_type}.{side}.json') for side in ('base', 'head')]
    if all(os.path.isfile(p) for p in pair):
        return tuple(pair), None
    shared = os.path.join(d, f'{doc_type}.json')
    if os.path.isfile(shared):
        if reader_changed:
            return None, f'the reader changed, so one shared {doc_type} output cannot show its effect'
        return (shared, shared), None
    return None, f'no reader output for {doc_type}'


# ---------- snapshot of the live site ----------

def parse_provenance(text):
    """The job log of provenance-readings.yml (tables=all), split by slug."""
    lines = [re.sub(r'^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ', '', x).rstrip('\r') for x in text.split('\n')]
    pat = re.compile(r'^  (\w+)\.(.+?) source=(\S+) conf=(\S+) at=(\S+) prev=(.*) prev_source=(\S+) '
                     r'verdict=(\S+) by=(\S+) ocr=(.*?) lineage=(.*?) witnesses=(.*)$')
    out, cur = {}, None
    for line in lines:
        m = re.match(r'^===== ([a-z0-9-]+) =====$', line)
        if m:
            cur = out[m[1]] = {'ipos': None, 'documents': [], 'sources': [], 'receipts': [], 'receipts_partial': False,
                               'unparsed': [], 'truncated': False}
        elif cur is None:
            continue
        elif line.startswith('  receipt {'):
            cur['receipts'].append(json.loads(line[10:]))
            cur['receipts_partial'] = len(cur['receipts']) >= 5000
        elif line.startswith('  receipt '):
            # The older log: values are cut at 80 characters and at 400 rows, and a value can span lines.
            r = OLD_RECEIPT.match(line)
            if r:
                t, f, rk, doc_type, sha, value, mark = r.groups()
                cur['receipts'].append({'table_name': t, 'field_name': f, 'row_key': rk or '', 'type': doc_type, 'sha': sha,
                                        'value': value, 'source_text': None if mark == 'null' else mark, 'cut': len(value) >= 80})
                cur['receipts_partial'] = len(cur['receipts']) >= 400 and t <= 'ipos'
            else:
                head = re.match(r'^  receipt (\w+)\.(\w+)', line)
                cur['receipts'].append({'table_name': head[1] if head else '', 'field_name': head[2] if head else '', 'cut': True})
        elif line.startswith('ipos: '):
            cur['ipos'] = json.loads(line[6:])
        elif line.startswith('  document '):
            cur['documents'].append(json.loads(line[11:]))
        elif line.startswith('  ') and ' source=' in line and not line.startswith(('  receipt', '  conflict', '  plan', '  fetch')):
            s = pat.match(line)
            if s:
                cur['sources'].append(s.groups())
                cur['truncated'] = cur['truncated'] or len(cur['sources']) >= 600
            else:
                cur['unparsed'].append(line[:120])
    return out


def read_text(path):
    opener = gzip.open if path.endswith('.gz') else open
    with opener(path, 'rt', encoding='utf-8', newline='') as fh:
        return fh.read()


def get_json(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'ipodhan-live-value-check'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


PUBLIC_PATHS = ('/ipos/{slug}', '/api/ipos/{slug}/financials', '/api/ipos/{slug}/peers')


def save_public(slug, path):
    """What a reader can see beyond /api/ipos/<slug>. All of it or nothing: a partial read would call a shown row unshown."""
    parts = []
    for p in PUBLIC_PATHS:
        try:
            req = urllib.request.Request(SITE + p.format(slug=slug), headers={'User-Agent': 'ipodhan-live-value-check'})
            with urllib.request.urlopen(req, timeout=60) as r:
                parts.append(r.read().decode('utf-8'))
        except (OSError, http.client.HTTPException, UnicodeDecodeError) as e:
            if getattr(e, 'code', None) == 404 and p.startswith('/api/'):
                continue  # this API answers "nothing to show" for the IPO
            return f'{p.format(slug=slug)}: {e}'
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(parts))
    return None


def public_text(snapshot, slug, api):
    path = os.path.join(snapshot, f'public-{slug}.txt')
    if not os.path.isfile(path):
        return None
    return words(read_text(path) + json.dumps(api, ensure_ascii=False))


def blank_fields(api, columns):
    """{(table, field)} the public API shows empty."""
    out = set()
    for table, key in (('ipo_details', 'ipoDetails'), ('financial_data', 'financialData')):
        row = {snake(k): v for k, v in (api.get(key) or {}).items()}
        out |= {(table, c) for c in columns[table] if c in row and row[c] is None or not row}
    return out


def stored_witnesses(prov):
    out = []
    for t, f, src, _conf, written, *_, witnesses in prov['sources']:
        if src != 'ADMIN' and witnesses != 'null':  # an admin's value is never overruled by an exchange answer
            try:
                out += [(t, f, w, written) for w in json.loads(witnesses)]
            except ValueError:
                pass
    return out


def sh(args, **kw):
    p = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace', **kw)
    if p.returncode:
        raise Refused(f"{' '.join(args[:4])} failed: {(p.stderr or p.stdout).strip()[-600:]}")
    return p.stdout


def refuse_if_slot_busy(runs):
    """The read shares the production deploy queue, and GitHub cancels an older PENDING run there: never push one out."""
    busy = sorted({f"{r['name']} #{r['id']} {r['status']}" for r in runs if r['status'] != 'completed'})
    if busy:
        raise Refused(f"the deploy queue is busy, a read now could cancel a waiting run: {'; '.join(busy)}")


def dispatch_reads(batches, out):
    for n, batch in enumerate(batches):
        recent = json.loads(sh(['gh', 'api', f'repos/{REPO}/actions/runs?event=workflow_dispatch&per_page=50']))['workflow_runs']
        refuse_if_slot_busy(recent)
        started = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        sh(['gh', 'api', '-X', 'POST', f'repos/{REPO}/actions/workflows/provenance-readings.yml/dispatches',
            '-f', 'ref=main', '-f', 'inputs[slot]=prod', '-f', f"inputs[slugs]={','.join(batch)}", '-f', 'inputs[tables]=all'])
        for _ in range(60):
            time.sleep(10)
            runs = json.loads(sh(['gh', 'api', f'repos/{REPO}/actions/workflows/provenance-readings.yml/runs?event=workflow_dispatch&created=>={started}']))['workflow_runs']
            done = [r for r in runs if r['status'] == 'completed']
            if not done:
                continue
            job = json.loads(sh(['gh', 'api', f"repos/{REPO}/actions/runs/{done[-1]['id']}/jobs"]))['jobs'][0]
            log = sh(['gh', 'api', f"repos/{REPO}/actions/jobs/{job['id']}/logs"])
            missing = [s for s in batch if f'===== {s} =====' not in log]
            if not missing:
                with open(os.path.join(out, f'prov-{n}.txt'), 'w', encoding='utf-8') as fh:
                    fh.write(log)
                break
        else:
            raise Refused(f'no finished provenance read for {batch} after 10 minutes')


def cmd_snapshot(a):
    os.makedirs(a.out, exist_ok=True)
    rows, page = [], 1
    while True:
        body = get_json(f'{SITE}/api/ipos?limit=100&page={page}')
        rows += body['data']
        if not body['pagination']['hasMore']:
            break
        page += 1
    slugs = current_slugs(rows, dt.datetime.now(IST).date())
    if not slugs:
        raise Refused('the live list shows no open, upcoming or just-closed IPO: refusing an empty snapshot')
    for s in slugs:
        with open(os.path.join(a.out, f'api-{s}.json'), 'w', encoding='utf-8') as fh:
            json.dump(get_json(f'{SITE}/api/ipos/{s}'), fh)
        why = save_public(s, os.path.join(a.out, f'public-{s}.txt'))
        if why:
            print(f'public page of {s} not read, so its child rows will be judged "not checked": {why}')
    with open(os.path.join(a.out, 'meta.json'), 'w', encoding='utf-8') as fh:
        json.dump({'takenAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'current': slugs}, fh)
    batches = [slugs[i:i + 8] for i in range(0, len(slugs), 8)]
    print(f'{len(slugs)} current IPOs saved to {a.out}')
    if a.dispatch:
        dispatch_reads(batches, a.out)
    else:
        for b in batches:
            print(f"run provenance-readings.yml slot=prod tables=all slugs={','.join(b)} and save the job log as {a.out}/prov-N.txt")
    return 0


# The page shows these gated, computed or filtered, so what it shows is not what is stored.
NOT_STORED_VALUES = {'financial_data': None, 'ipo_details': {'net_offer_shares'}}


def known_fields(table, row):
    hidden = NOT_STORED_VALUES.get(table, set())
    return set() if hidden is None else {(table, k) for k in row if k not in hidden}


# ---------- the run ----------

def quote(s):
    return "'" + s.replace("'", "''") + "'"


def snake(k):
    return re.sub(r'([A-Z])', r'_\1', re.sub(r'(FY)(\d)', r'Fy\2', k)).lower()


class Side:
    """One checkout of one commit with its own database."""

    def __init__(self, name, repo, sha, tmp, admin_url, redis_port):
        self.name, self.repo, self.sha = name, repo, sha
        self.dir = os.path.join(tmp, name)
        self.db = f'lvcheck_{name}'
        self.admin = admin_url
        u = urllib.parse.urlparse(admin_url)
        self.url = u._replace(path='/' + self.db).geturl()
        self.redis_port = redis_port
        self.cols = {}

    def psql(self, sql, url=None):
        p = subprocess.run(['psql', url or self.url, '-v', 'ON_ERROR_STOP=1', '-Atq'], input=sql, text=True, encoding='utf-8', errors='replace', capture_output=True)
        if p.returncode:
            raise Refused(f'{self.name} database: {p.stderr.strip()[:400]}')
        return p.stdout

    def link_modules(self):
        """Real third-party packages, but @ipodhan/* must be this checkout's own, never the working tree's."""
        for rel in ('', 'web', 'scraper', 'packages/shared'):
            src = os.path.join(self.repo, rel, 'node_modules')
            if not os.path.isdir(src):
                continue
            dst = os.path.join(self.dir, rel, 'node_modules')
            os.makedirs(dst, exist_ok=True)
            for e in os.listdir(src):
                if e != '@ipodhan':
                    os.symlink(os.path.join(src, e), os.path.join(dst, e))
            scoped = os.path.join(src, '@ipodhan')
            if os.path.isdir(scoped):
                os.makedirs(os.path.join(dst, '@ipodhan'))
                for e in os.listdir(scoped):
                    real = os.path.relpath(os.path.realpath(os.path.join(scoped, e)), os.path.realpath(self.repo))
                    os.symlink(os.path.join(self.dir, real), os.path.join(dst, '@ipodhan', e))

    def prepare(self, flags):
        sh(['git', '-C', self.repo, 'worktree', 'add', '--detach', '--force', self.dir, self.sha])
        shutil.copyfile(WALK_DRIVER, os.path.join(self.dir, WALK_ENTRY))  # this check's driver over that commit's code
        self.link_modules()
        u = urllib.parse.urlparse(self.url)
        env = {'DATABASE_URL': self.url, 'DATABASE_HOST': u.hostname, 'DATABASE_PORT': str(u.port or 5432),
               'DATABASE_NAME': self.db, 'DATABASE_USER': u.username or '', 'DATABASE_PASSWORD': u.password or '',
               'REDIS_URL': f'redis://127.0.0.1:{self.redis_port}', 'REDIS_HOST': '127.0.0.1', 'REDIS_PORT': str(self.redis_port), **flags}
        with open(os.path.join(self.dir, 'web', '.env.local'), 'w') as fh:
            fh.write(''.join(f'{k}={v}\n' for k, v in env.items()))
        self.env = {**os.environ, **env}
        sh(['npx', 'tsc'], cwd=os.path.join(self.dir, 'packages', 'shared'), env=self.env)
        self.psql(f'drop database if exists {self.db} with (force);', self.admin)
        self.psql(f'create database {self.db};', self.admin)
        sh(['npm', 'run', 'db:migrate'], cwd=os.path.join(self.dir, 'web'), env=self.env)

    def columns(self, table):
        if table not in self.cols:
            self.cols[table] = self.psql(f"select column_name from information_schema.columns where table_schema='public' and table_name='{table}'").split()
        return self.cols[table]

    def insert(self, table, row):
        row = {k: v for k, v in row.items() if k in self.columns(table) and v is not None}
        names = ','.join(row)
        self.psql(f'insert into {table}({names}) select {names} from jsonb_populate_record(null::{table},{quote(json.dumps(row))}::jsonb);')

    def seed(self, prov, api):
        """Returns {(table, field)} whose live value is really known."""
        known = set()
        ipo = dict(prov['ipos'])
        self.psql('truncate ipos cascade;')
        ipo.pop('registrar_id', None)
        known |= {('ipos', k) for k in prov['ipos'] if k != 'registrar_id'}
        self.insert('ipos', ipo)
        for table, key in (('ipo_details', 'ipoDetails'), ('financial_data', 'financialData')):
            src = api.get(key)
            if not src:
                continue
            row = {snake(k): v for k, v in src.items()}
            known |= known_fields(table, row)
            row['ipo_id'] = ipo['id']
            row.setdefault('id', str(uuid.uuid4()))
            if table == 'ipo_details':
                row.setdefault('data_source', 'NSE')
            self.insert(table, row)
        for n, d in enumerate(prov['documents'], 1):
            # One IPO often has two stored files of a type from one exchange; the log does not print their sequence number.
            self.insert('documents', {'sequence_number': n, 'id': d['id'], 'ipo_id': ipo['id'], 'type': d['type'], 'title': d['type'],
                                      'url': 'https://x.invalid/' + d['id'], 'sha256': d['sha'], 'exchange': d['exchange'],
                                      'is_active': d['is_active'], 'extraction_status': d['extraction_status'],
                                      'extracted_at': d['extracted_at'], 'filing_date': d.get('filing_date')})
        for doc_type, d in {d['type']: d for d in prov['documents'] if d.get('version') and d['is_active']}.items():
            self.insert('document_fetch_state', {'ipo_id': ipo['id'], 'doc_type': doc_type, 'state': 'EXTRACTED',
                                                 'document_id': d['id'], 'extractor_version': d['version']})
        for row in receipt_rows(prov):
            self.insert('document_field_receipts', row)
        for t, f, src, conf, at, prev, psrc, verdict, by, ocr, lineage, witnesses in prov['sources']:
            rk = ''
            m = re.match(r'^(\w+)\[(.*)\]$', f)
            if m:
                f, rk = m.groups()

            def parsed(s):
                if s == 'null':
                    return None
                try:
                    return json.loads(s)
                except ValueError:
                    return dict(re.findall(r'"(\w+)":\s?"([^"]*)"', s)) or None

            def text(s):
                return None if s == 'null' else s
            self.insert('field_sources', {'id': str(uuid.uuid4()), 'ipo_id': ipo['id'], 'table_name': t, 'field_name': f,
                                          'row_key': rk, 'source': src,
                                          'confidence': None if conf == 'null' else int(float(conf)),
                                          'updated_at': at, 'created_at': at, 'previous_value': text(prev),
                                          'previous_source': text(psrc), 'verdict': text(verdict), 'updated_by': by,
                                          'data_lineage': with_ocr(parsed(lineage), ocr), 'witnesses': parsed(witnesses)})
        return known

    def sources(self):
        """{(table, column): source} as the save step recorded it."""
        rows = self.psql('select json_build_array(table_name, field_name, source) from field_sources')
        return {(t, snake(f)): src for t, f, src in (json.loads(x) for x in rows.split('\n') if x)}

    def state(self):
        return {t: [json.loads(x) for x in self.psql(f'select to_jsonb(x) from {t} x').split('\n') if x]
                for t in TABLES if self.columns(t)}

    def persist(self, slug, doc_type, doc, path):
        subprocess.run(['redis-cli', '-p', str(self.redis_port), 'flushall'], capture_output=True)
        p = subprocess.run(['npx', 'tsx', 'scripts/persist-filing.ts', '--ipo', slug, '--doc-type', doc_type, '--json',
                            os.path.abspath(path), '--document-id', doc['id'], '--source-sha', doc['sha'],
                            '--expect-db', self.db, '--apply'],
                           cwd=os.path.join(self.dir, 'scraper'), capture_output=True, text=True, encoding='utf-8',
                           errors='replace', env=self.env, timeout=900)
        self.last_output = p.stdout + p.stderr
        return None if p.returncode == 0 else self.last_output.strip()[-300:]

    def walk(self, ipo_id):
        """The real field-plan walk with only the document fetcher, over what this database holds now."""
        subprocess.run(['redis-cli', '-p', str(self.redis_port), 'flushall'], capture_output=True)
        p = subprocess.run(['npx', 'tsx', os.path.relpath(WALK_ENTRY, 'scraper'), ipo_id], cwd=os.path.join(self.dir, 'scraper'),
                           capture_output=True, text=True, encoding='utf-8', errors='replace', env=self.env, timeout=900)
        ran = re.search(r'^LVC_WALK (.*)$', p.stdout, re.M)
        self.walked = ran[1] if ran else None
        if p.returncode == 0 and ran:
            return None
        return (p.stderr.strip() or p.stdout.strip() or 'the walk reported nothing')[-300:]


def with_ocr(lineage, ocr):
    """The log prints the lineage cut short and the scan mark inside it separately: put the mark back."""
    if ocr == 'null':
        return lineage
    try:
        return {**(lineage or {}), 'ocr': json.loads(ocr)}
    except ValueError:
        return lineage


def receipt_rows(prov):
    """Stored receipts as database rows. A cut value is left out, never seeded as if it were whole."""
    out, used = [], set()
    for r in prov['receipts']:
        if r.get('cut'):
            continue
        for d in prov['documents']:
            key = (d['id'], r['table_name'], r['row_key'], r['field_name'])
            if d['type'] == r['type'] and d['sha'] == r['sha'] and key not in used:
                used.add(key)
                out.append({'id': str(uuid.uuid4()), 'document_id': d['id'], 'table_name': r['table_name'],
                            'row_key': r['row_key'], 'field_name': r['field_name'],
                            **{k: r.get(k) for k in ('value', 'source_text', 'quote', 'page', 'derived_from')}})
                break
    return out


def unread_receipts(prov):
    """Why the walk cannot be judged in full for this IPO, or None."""
    cut = sorted({f"{r['table_name']}.{r['field_name']}" for r in prov['receipts']
                  if r.get('cut') and r['table_name'] in WALK_TABLES})
    why = []
    if prov['receipts_partial']:
        why.append('the log lists only part of the stored receipts')
    if cut:
        why.append(f"receipts cut in the log: {', '.join(cut)}")
    return '; '.join(why) or None


def merge(findings, new, tag):
    """Add one run's findings, leaving out what an earlier run already reported with the same values."""
    def key(f):
        return json.dumps([f['at'].split(' [')[0], f['verdict'], f['base'], f['head']], sort_keys=True, default=str)
    seen = {key(f) for f in findings}
    findings += [{**f, 'at': f"{f['at']} [{tag}]"} if tag else f for f in new if key(f) not in seen]


def walk_errors(findings, slug, errors, tag):
    """A walk that fails only on the changed code is a FAIL; on the base code the IPO cannot be judged."""
    if errors[0]:
        return f'base code could not run the {tag}: {errors[0]}'
    if errors[1]:
        findings.append({'slug': slug, 'table': 'walk', 'at': f'{slug} {tag}', 'verdict': 'FAIL', 'live': '-',
                         'base': 'runs', 'head': 'fails', 'why': errors[1]})
    return None


def newest_documents(prov):
    """One active document per type that the filing reader handles: the newest completed one."""
    out = {}
    for t in DOC_ORDER:
        c = [d for d in prov['documents'] if d['type'] == t and d['is_active']]
        if c:
            out[t] = max(c, key=lambda d: (d['extraction_status'] == 'COMPLETED', d['extracted_at'] or ''))
    return out


def file_sha256(path):
    with open(path, 'rb') as fh:
        return hashlib.file_digest(fh, 'sha256').hexdigest()


def unzip_match(path, sha256):
    """An exchange zip is stored under the fingerprint of the PDF inside it: put that member at path."""
    try:
        with zipfile.ZipFile(path) as z:
            for name in z.namelist():
                data = z.read(name)
                if hashlib.sha256(data).hexdigest() == sha256:
                    with open(path, 'wb') as fh:
                        fh.write(data)
                    return True
    except (zipfile.BadZipFile, zlib.error, OSError, RuntimeError, NotImplementedError):
        pass
    return False


def download(url, sha256, path, attempts=5):
    """A cut-off download opens as a broken PDF, so the file must match the fingerprint the live page stores.
    A later attempt asks only for the missing tail, since some document hosts cut large files."""
    url = urllib.parse.quote(url, safe=":/?&=%#+,;@!$'()*[]~-._")
    why = None
    if os.path.exists(path):
        os.remove(path)
    for _ in range(attempts):
        have = os.path.getsize(path) if os.path.exists(path) else 0
        headers = {'User-Agent': 'Mozilla/5.0', **({'Range': f'bytes={have}-'} if have else {})}
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=300) as r, \
                    open(path, 'ab' if have and getattr(r, 'status', None) == 206 else 'wb') as fh:
                while chunk := r.read(1 << 20):
                    fh.write(chunk)
        except (OSError, http.client.HTTPException) as e:
            why = f'download failed: {e}'
            if getattr(e, 'code', None) == 416:  # nothing left to ask for, so what we hold is wrong
                os.remove(path)
            continue
        if not sha256 or file_sha256(path) == sha256 or unzip_match(path, sha256):
            return None
        why = 'the downloaded file is not the one the live site read (fingerprint differs)'
        if zipfile.is_zipfile(path):
            os.remove(path)
    return why


# ---------- the server's stored copies (row E-live-check-document-access) ----------

COPIES_WORKFLOW = 'document-copies-read.yml'
COPY_BATCH_FILES = 8
COPY_BATCH_BYTES = 60 * 1024 * 1024  # the copies travel in the job log
NO_COPY = 'the server keeps no copy with this fingerprint'


def copy_batches(wanted):
    """wanted: {sha256: size in bytes or None}. Batches small enough for one job log."""
    batches, batch, total = [], [], 0
    for sha, size in wanted.items():
        size = size or COPY_BATCH_BYTES // 2
        if batch and (len(batch) == COPY_BATCH_FILES or total + size > COPY_BATCH_BYTES):
            batches.append(batch)
            batch, total = [], 0
        batch.append(sha)
        total += size
    return batches + [batch] if batch else batches


def parse_copies(log, shas):
    """(bytes by sha256, reason by sha256). A copy counts only when its bytes have the asked fingerprint."""
    lines = [re.sub(r'^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ', '', x).rstrip('\r') for x in log.split('\n')]
    got, why, cur, body = {}, {}, None, []
    for line in lines:
        m = re.fullmatch(r'(DOCBEGIN|DOCEND|DOCMISSING|DOCTOOBIG) ([0-9a-f]{64})', line)
        if not m:
            if cur:
                body.append(line)
        elif m[1] == 'DOCBEGIN':
            cur, body = m[2], []
        elif m[1] == 'DOCEND' and cur == m[2]:
            try:
                data = base64.b64decode(''.join(body), validate=True)
            except binascii.Error:
                data = b''
            if hashlib.sha256(data).hexdigest() == m[2]:
                got[m[2]] = data
            else:
                why[m[2]] = 'the stored copy arrived damaged (fingerprint differs)'
            cur = None
        elif m[1] == 'DOCMISSING':
            why[m[2]] = NO_COPY
        elif m[1] == 'DOCTOOBIG':
            why[m[2]] = 'the stored copy is too large to read through a job log'
    return ({s: got[s] for s in shas if s in got},
            {s: why.get(s, 'the read of the stored copy gave no answer') for s in shas if s not in got})


def read_copies_run(shas):
    """Dispatch the read-only workflow once and return its job log; the run's logs are then deleted."""
    request = uuid.uuid4().hex[:16]
    sh(['gh', 'api', '-X', 'POST', f'repos/{REPO}/actions/workflows/{COPIES_WORKFLOW}/dispatches',
        '-f', 'ref=main', '-f', f"inputs[shas]={','.join(shas)}", '-f', f'inputs[request]={request}'])
    for _ in range(120):  # the runner may be busy with a deploy
        time.sleep(10)
        runs = json.loads(sh(['gh', 'api', f'repos/{REPO}/actions/workflows/{COPIES_WORKFLOW}/runs?event=workflow_dispatch&per_page=20']))['workflow_runs']
        run = next((r for r in runs if r.get('display_title') == f'Document copies {request}' and r['status'] == 'completed'), None)
        if not run:
            continue
        job = json.loads(sh(['gh', 'api', f"repos/{REPO}/actions/runs/{run['id']}/jobs"]))['jobs'][0]
        log = sh(['gh', 'api', f"repos/{REPO}/actions/jobs/{job['id']}/logs"])
        deleted = subprocess.run(['gh', 'api', '-X', 'DELETE', f"repos/{REPO}/actions/runs/{run['id']}/logs"], capture_output=True)
        if deleted.returncode:
            print(f"logs of document copy run {run['id']} not deleted; they expire with the repository's log retention")
        return log
    raise Refused('the document copy run did not finish in 20 minutes')


def obtain_documents(wanted, fetch=read_copies_run, get=download):
    """wanted: [(key, url, sha256, size, path)]. Downloads each document; what cannot be downloaded is taken from the
    server's stored copy. Returns {key: why it could not be had}; a key not in it has its file at path."""
    why, server = {}, {}
    for key, url, sha256, size, path in wanted:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if sha256 and os.path.isfile(path) and file_sha256(path) == sha256:
            continue
        failed = get(url, sha256, path)
        if failed:
            why[key] = failed
            if sha256 and re.fullmatch(r'[0-9a-f]{64}', sha256):
                server.setdefault(sha256, []).append((key, size, path))
    for batch in copy_batches({s: items[0][1] for s, items in server.items()}):
        try:
            got, missing = parse_copies(fetch(batch), batch)
        except Refused as e:
            got, missing = {}, {s: str(e) for s in batch}
        for sha in batch:
            for key, _, path in server[sha]:
                if sha in got:
                    with open(path, 'wb') as fh:
                        fh.write(got[sha])
                    del why[key]
                else:
                    why[key] = f'{why[key]}; {missing[sha]}'
    print(f'documents taken from the server copy: {sum(k not in why for items in server.values() for k, _, _ in items)}')
    return why


def linked(api, doc):
    return next((d for d in api.get('documents', []) if d['id'] == doc['id']), None)


def wanted_documents(slugs, provs, snapshot, inputs, reader_changed):
    """Every document the run has no reader output for, in obtain_documents' shape."""
    out = []
    for slug in slugs:
        prov, api_path = provs.get(slug), os.path.join(snapshot, f'api-{slug}.json')
        if not prov or not prov['ipos'] or not os.path.isfile(api_path):
            continue
        with open(api_path) as fh:
            api = json.load(fh)
        api = api.get('data', api)
        for doc_type, doc in newest_documents(prov).items():
            meta = linked(api, doc)
            if meta and not inputs_for(inputs, slug, doc_type, reader_changed)[0]:
                out.append(((slug, doc_type), meta['url'], meta.get('sha256'), meta.get('fileSize'),
                            os.path.join(inputs, slug, f'{doc_type}.pdf')))
    return out


def read_document(sides, reader_changed, doc_type, sme, out_dir):
    """Run each side's own reader on the same PDF (once when the reader did not change)."""
    pdf = os.path.join(out_dir, f'{doc_type}.pdf')
    for side in (sides if reader_changed else sides[:1]):
        cmd = [sys.executable, os.path.join(side.dir, 'scraper', 'scripts', 'extract_filing.py'), pdf, '--doc-type', doc_type]
        p = subprocess.run(cmd + (['--sme'] if sme else []), capture_output=True, env=side.env, timeout=3600)
        if p.returncode:
            return f"{side.name} reader exit {p.returncode}: {(p.stdout + p.stderr).decode('utf-8', 'replace').strip()[-200:]}"
        name = f'{doc_type}.{side.name}.json' if reader_changed else f'{doc_type}.json'
        with open(os.path.join(out_dir, name), 'wb') as fh:
            fh.write(p.stdout)
    return None


def import_closure(root, entry):
    """Repo files a step can reach by import, so a change outside them is named as not exercised."""
    seen, todo = set(), [entry]
    while todo:
        rel = todo.pop()
        if rel in seen or not os.path.isfile(os.path.join(root, rel)):
            continue
        seen.add(rel)
        with open(os.path.join(root, rel), encoding='utf-8') as fh:
            text = fh.read()
        for spec in re.findall(r"""(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]""", text):
            if spec.startswith('.'):
                base = os.path.normpath(os.path.join(os.path.dirname(rel), spec))
            elif spec.startswith('@ipodhan/shared'):
                base = os.path.normpath('packages/shared/src/' + spec[len('@ipodhan/shared'):].lstrip('/'))
            else:
                continue
            stem = re.sub(r'\.js$', '', base)
            todo += [stem + '.ts', stem + '/index.ts']
    return seen


def walk_run_files(root):
    gap_keys = 'scraper/src/services/field-plan-gap-keys.ts'  # named by a type import only; the driver passes none
    return (import_closure(root, WALK_FETCHER) - {gap_keys}) | {f for f in WALK_RUN_FILES if os.path.isfile(os.path.join(root, f))}


def python_closure(root, entry):
    """Reader modules the run reader reaches by import (they sit beside it)."""
    seen, todo = set(), [entry]
    while todo:
        rel = todo.pop()
        if rel in seen or not os.path.isfile(os.path.join(root, rel)):
            continue
        seen.add(rel)
        with open(os.path.join(root, rel), encoding='utf-8') as fh:
            text = fh.read()
        for a, b in re.findall(r'^\s*(?:from\s+(\w+)\s+import|import\s+([\w, ]+))', text, re.M):
            for name in (a or b).split(','):
                if name.strip():
                    todo.append(os.path.join(os.path.dirname(rel), name.split()[0] + '.py'))
    return seen


READ_SAVE_PATH = re.compile(r'^(scraper/src/|scraper/scripts/.*\.py$|scraper/scripts/persist-filing\.ts$|packages/shared/src/)')


def unexercised_files(changed, closure):
    return sorted(f for f in changed
                  if READ_SAVE_PATH.match(f) and not re.search(r'(\.(test|spec)\.ts|(^|/)test_[^/]*\.py)$', f)
                  and f not in closure)


def read_flags(path):
    with open(path) as fh:
        return dict(x.strip().split('=', 1) for x in fh if x.strip() and not x.startswith('#'))


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def cmd_run(a):
    repo = sh(['git', 'rev-parse', '--show-toplevel']).strip()
    head = sh(['git', '-C', repo, 'rev-parse', '--verify', a.head + '^{commit}']).strip()
    base = sh(['git', '-C', repo, 'rev-parse', '--verify', a.base + '^{commit}']).strip() if a.base else \
        sh(['git', '-C', repo, 'merge-base', 'origin/main', head]).strip()
    local_db_url(a.db_admin)
    if a.read_documents:
        check_reader_packages()
    provs = {}
    files = glob.glob(os.path.join(a.snapshot, 'prov*.txt*'))
    for f in sorted(files):
        provs.update(parse_provenance(read_text(f)))
    if not provs:
        raise Refused(f'no provenance log (prov*.txt) in {a.snapshot}: without the stored sources the save step behaves differently from production')
    meta_path = os.path.join(a.snapshot, 'meta.json')
    meta = json.load(open(meta_path)) if os.path.isfile(meta_path) else {}
    taken = dt.datetime.fromisoformat(meta['takenAt']) if meta.get('takenAt') else \
        dt.datetime.fromtimestamp(min(os.path.getmtime(f) for f in files), dt.timezone.utc)
    check_age(taken, dt.datetime.now(dt.timezone.utc), a.max_age_hours)
    named = [s for s in (a.slugs or '').split(',') if s]
    slugs = named or meta.get('current') or []
    if not slugs:
        raise Refused('no IPO to check: the snapshot has no current list and --slugs was not given')
    # A narrowed IPO list or a hand-picked base is a try-out, never the PASS a review asks for.
    partial = (bool(named) and not set(meta.get('current') or [None]) <= set(named)) or bool(a.base)
    changed = sh(['git', '-C', repo, 'diff', '--name-only', f'{base}...{head}' if base != head else f'{base}..{head}']).split()
    reader_changed = any(f.startswith('scraper/scripts/') and f.endswith('.py') and '/test_' not in f for f in changed)

    findings, judged, unjudged, notes = [], [], {}, []
    fix_commit, fixed_text, fix_used = None, None, []
    if a.base_fix:
        fix_commit = sh(['git', '-C', repo, 'rev-parse', '--verify', a.base_fix + '^{commit}']).strip()
        in_head = subprocess.run(['git', '-C', repo, 'merge-base', '--is-ancestor', fix_commit, head]).returncode == 0
        fixed_text = base_fix(sh(['git', '-C', repo, 'diff', '-U0', f'{fix_commit}^', fix_commit, '--', BASE_FIX_FILE]),
                              sh(['git', '-C', repo, 'show', f'{base}:{BASE_FIX_FILE}']),
                              sh(['git', '-C', repo, 'show', f'{head}:{BASE_FIX_FILE}']), in_head)
    tmp = tempfile.mkdtemp(prefix='lvcheck-')
    port = free_port()
    redis = subprocess.Popen(['redis-server', '--port', str(port), '--save', '', '--dir', tmp], stdout=subprocess.DEVNULL)
    inputs = a.inputs or os.path.join(tmp, 'inputs')
    sides = [Side('base', repo, base, tmp, a.db_admin, port), Side('head', repo, head, tmp, a.db_admin, port)]
    try:
        flags = read_flags(a.flags)
        for side in sides:
            side.prepare(flags)
        closure, walk_closure = set(), set()
        for side in sides:
            walk_closure |= walk_run_files(side.dir)
            closure |= import_closure(side.dir, 'scraper/scripts/persist-filing.ts')
            if a.read_documents or reader_changed:
                closure |= python_closure(side.dir, 'scraper/scripts/extract_filing.py')
        unexercised = unexercised_files(changed, closure | walk_closure)
        walk_changed = bool(set(changed) & walk_closure)
        not_had = obtain_documents(wanted_documents(slugs, provs, a.snapshot, inputs, reader_changed)) if a.read_documents else {}
        for slug in slugs:
            prov, api_path = provs.get(slug), os.path.join(a.snapshot, f'api-{slug}.json')
            if not prov or not prov['ipos'] or not os.path.isfile(api_path):
                unjudged[slug] = 'live values not read (no page or provenance in the snapshot)'
                continue
            if prov['unparsed'] or prov['truncated']:
                unjudged[slug] = f"stored sources read only in part ({len(prov['unparsed'])} unreadable lines, truncated={prov['truncated']})"
                continue
            with open(api_path) as fh:
                api = json.load(fh)
            api = api.get('data', api)
            docs = newest_documents(prov)
            if not docs:
                notes.append(f'{slug}: no filing document stored, so neither the save step nor the document walk has anything to change')
                continue
            columns = {t: sides[1].columns(t) for t in ('ipo_details', 'financial_data')}

            def judged_states(live, states):
                return judge(slug, live, states[0], states[1], known, public_text(a.snapshot, slug, api),
                             blank_fields(api, columns), stored_witnesses(prov), sides[1].sources())

            # First the walk alone, on the copied live values and stored receipts: what runs right after a deploy.
            walk_why, states, errors = [], [], []
            for i, side in enumerate(sides):
                known = side.seed(prov, api)
                if i == 0:
                    live = cells(side.state())
                errors.append(side.walk(prov['ipos']['id']))
                states.append(cells(side.state()))
            notes.append(f'{slug}: document walk {sides[1].walked}')
            walk_why.append(walk_errors(findings, slug, errors, 'document walk'))
            if not walk_why[0]:
                merge(findings, judged_states(live, states), 'document walk')
            partial_receipts = unread_receipts(prov)
            if walk_changed and partial_receipts:
                walk_why.append(f'document walk judged only in part ({partial_receipts})')
            runs, missing = [], []
            for doc_type, doc in docs.items():
                pair, why = inputs_for(inputs, slug, doc_type, reader_changed)
                if not pair and a.read_documents:
                    if not linked(api, doc):
                        why = 'the live page does not link this document'
                    else:
                        why = not_had.get((slug, doc_type)) or read_document(
                            sides, reader_changed, doc_type, api['ipo'].get('segment') == 'SME', os.path.join(inputs, slug))
                    if not why:
                        pair, why = inputs_for(inputs, slug, doc_type, reader_changed)
                if pair:
                    runs.append((doc_type, doc, pair))
                else:
                    missing.append(why)
            # A missing document leaves the IPO unjudged, but what can be run still is: a FAIL must not hide behind it.
            whole = not missing
            missing += [w for w in walk_why if w]
            if missing:
                unjudged[slug] = '; '.join(missing)
            if not runs:
                continue
            known, live = None, None
            errors = []
            states = []
            for i, side in enumerate(sides):
                known = side.seed(prov, api)
                if i == 0:
                    live = cells(side.state())
                crashed = []

                def save():
                    out = []
                    for t, doc, pair in runs:
                        e = side.persist(slug, t, doc, pair[i])
                        if e:
                            out.append(f'{t}: {e}')
                            crashed.append(needs_base_fix(side.last_output))
                    return out

                failed = save()
                if i == 0 and fixed_text and any(crashed):  # the unpatched base really failed: run it again with the line
                    path = os.path.join(side.dir, BASE_FIX_FILE)
                    with open(path, encoding='utf-8') as fh:
                        original = fh.read()
                    with open(path, 'w', encoding='utf-8') as fh:
                        fh.write(fixed_text)
                    try:
                        side.seed(prov, api)
                        failed = save()
                    finally:
                        with open(path, 'w', encoding='utf-8') as fh:
                            fh.write(original)
                    fix_used.append(slug)
                    notes.append(f'{slug}: the base could not save without the registrar fix, so its save ran with {fix_commit[:12]} applied')
                errors.append(failed)
                states.append(cells(side.state()))
            if errors[1] and not errors[0]:
                findings.append({'slug': slug, 'table': 'save', 'at': f'{slug} save step', 'verdict': 'FAIL', 'live': '-', 'base': 'saves', 'head': 'fails',
                                 'why': errors[1][0]})
            elif errors[0]:
                unjudged[slug] = f'base code could not save: {errors[0][0]}'
                continue
            merge(findings, judged_states(live, states), None)
            # Then the walk over what the save step left, as the next data cycle does.
            after = [side.walk(prov['ipos']['id']) for side in sides]
            why = walk_errors(findings, slug, after, 'walk after the save step')
            if why:
                unjudged[slug] = '; '.join(missing + [why])
            else:
                merge(findings, judged_states(live, [cells(side.state()) for side in sides]), 'walk after the save step')
            if whole and not missing and not why:
                judged.append(slug)
    finally:
        redis.terminate()
        for side in sides:
            subprocess.run(['git', '-C', repo, 'worktree', 'remove', '--force', side.dir], capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)

    check_base_fix_used(fix_commit, fix_used)
    findings = apply_judgements(findings, fix_used, read_judgements(a.judgements))
    notes.append('the walk ran with the document fetcher only: NSE, BSE and Chittorgarh answers, admin holds, source overrides, '
                 'gap keys and witness verdicts are not exercised')
    report(findings, judged, unjudged, notes, unexercised)
    word, code = overall(findings, judged, unjudged, unexercised, partial)
    print('\n' + run_line(head, findings))
    print(result_line(word, head, base, judged, slugs, findings, (fix_commit, fix_used) if fix_commit else None))
    if a.report:
        with open(a.report, 'w') as fh:
            json.dump({'head': head, 'base': base, 'baseFix': fix_commit, 'baseFixedFor': fix_used, 'verdict': word, 'judged': judged, 'unjudged': unjudged,
                       'unexercised': unexercised, 'findings': findings}, fh, indent=1, default=str)
    return code


def report(findings, judged, unjudged, notes, unexercised):
    def show(v):
        return json.dumps(v, default=str, ensure_ascii=False)[:160]
    for verdict, title in (('FAIL', 'BLOCKS: A VALUE READERS SEE CHANGES'), ('CANNOT', 'BLOCKS: CHANGED, CANNOT JUDGE'),
                           ('PROVEN', 'DOES NOT BLOCK: NEW VALUE MATCHES NSE/BSE'), ('FILLED', 'DOES NOT BLOCK: BLANK BECOMES FILLED'),
                           ('UNSEEN', 'DOES NOT BLOCK: CHILD ROWS READERS DO NOT SEE, REVIEWER READS THEM'),
                           ('SETTLED', 'DOES NOT BLOCK: BOTH SIDES MOVE IT, NEW VALUE JUDGED RIGHT FROM THE SOURCE'),
                           ('KEPT', 'CHANGED CODE KEEPS LIVE, BASE DOES NOT')):
        hits = [f for f in findings if f['verdict'] == verdict]
        if hits:
            print(f'\n{title} ({len(hits)}):')
            for f in hits:
                print(f"  {f['at']}: live={show(f['live'])} base={show(f['base'])} changed={show(f['head'])} [{f['why']}]")
    both = sum(f['verdict'] == 'BOTH' for f in findings)
    print(f'\n{both} values differ from live the same way on both sides (not caused by this change).')
    for n in notes:
        print('  ' + n)
    for s, r in unjudged.items():
        print(f"  NOT JUDGED {s}: {r}")
    for f in unexercised:
        print(f'  NOT EXERCISED {f}: neither the filing save step nor the document walk runs it, so this run says nothing about it')


def run_line(head, findings):
    """The count a waiver is checked against; pasted into the PR body beside the waiver."""
    return f"Live values run: @ {head[:12]} {sum(f['verdict'] in ('FAIL', 'CANNOT') for f in findings)} values need a waiver"


def result_line(word, head, base, judged, slugs, findings, fixed=None):
    n = {v: sum(f['verdict'] == v for f in findings) for v in ('FAIL', 'CANNOT', 'PROVEN', 'FILLED', 'UNSEEN')}
    return (f"Live values: {word} @ {head[:12]} (base {base[:12]}{f', base fixed with {fixed[0][:12]} for {len(fixed[1])} IPOs' if fixed else ''}; judged {len(judged)} of {len(slugs)} IPOs; "
            f"{n['FAIL'] + n['CANNOT']} values need a waiver; {n['FILLED']} blanks filled; {n['PROVEN']} proven by NSE/BSE; "
            f"{n['UNSEEN']} child rows readers do not see)")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('snapshot')
    s.add_argument('--out', required=True)
    s.add_argument('--dispatch', action='store_true')
    r = sub.add_parser('run')
    r.add_argument('--snapshot', required=True)
    r.add_argument('--inputs', help='<dir>/<slug>/<DOCTYPE>.json, or .base.json and .head.json')
    r.add_argument('--head', required=True)
    r.add_argument('--base')
    r.add_argument('--base-fix', help='commit in the head holding the one registrar crash-fix line, applied to a base that cannot save without it')
    r.add_argument('--slugs')
    r.add_argument('--read-documents', action='store_true')
    r.add_argument('--flags', default=FLAGS_FILE)
    r.add_argument('--db-admin', default=os.environ.get('LVC_DB_ADMIN', 'postgresql://aq:aq@localhost:5432/postgres'))
    r.add_argument('--max-age-hours', type=float, default=24)
    r.add_argument('--report')
    r.add_argument('--judgements', help='JSON lines judging the values both sides move on a base-fixed IPO')
    t = sub.add_parser('settle')
    t.add_argument('--report', dest='report_in', required=True)
    t.add_argument('--snapshot', required=True)
    t.add_argument('--judgements', required=True)
    a = ap.parse_args(argv)
    try:
        return {'snapshot': cmd_snapshot, 'run': cmd_run, 'settle': cmd_settle}[a.cmd](a)
    except Refused as e:
        print(f'REFUSED: {e}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
