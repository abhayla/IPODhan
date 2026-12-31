#!/usr/bin/env python3
"""Full page score: every printed value counted once, table cells one by one, checked where a source allows it.

  node scripts/audit-page-completeness.mjs --out tonight --save /tmp/pages
  python3 scripts/page_score.py --pages /tmp/pages --checker tonight/page-completeness.json --out tonight \\
      [--values tonight/values/release-values.json] [--filings dir ...] [--fields scripts/data/page-fields.csv]
      [--api dir of /api/ipos/<slug> answers, or one {slug: answer} file] [--anchors dir of <slug>.anchor.txt] [--bhav cache dir]
      [--previous the last run's page-score.json, for the change column and the values that lost their proof]

The headline (D165) is proven values: the page value matches the offer document (its printed row and column), NSE or
BSE, or our own calculation from proven inputs (lib/page_proofs.py and the release value check, --values). Agreeing
with Chittorgarh, matching a fixed regulatory limit or our own stored copy proves nothing; each has its own column.
A difference from Chittorgarh alone is "differs", never "wrong". Filled fields come second.
The field list is data: edit the CSV, not this file."""
import argparse, collections, csv, datetime as dt, glob, gzip, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'lib'))
import page_compare as C
import page_proofs as P
import page_gone_blank as G
from page_score_differs import fingerprint

METHOD = 3   # what "proven" means; a previous run counted another way gives no "change"
PROVEN = ['right_document', 'right_exchange', 'right_calculation']
UNPROVEN = ['right_chittorgarh', 'right_fixed_limit', 'our_reading_only', 'not_compared']
PRINTED = PROVEN + UNPROVEN + ['differs', 'wrong']
TYPE_ORDER = ['Mainboard', 'NSE SME', 'BSE SME']
COLUMNS = PROVEN + ['right_chittorgarh', 'right_fixed_limit', 'wrong', 'differs', 'our_reading_only', 'not_compared', 'blank_reason', 'blank_no_reason', 'not_shown']
PROVEN_WORDS = {'Not announced yet', 'Not applicable to this IPO', 'Not stated in the offer document'}

# release-values keys (public API and page statement table) -> page cell keys
VALUE_KEYS = {
    'ipo.priceRangeMax': 'price_band', 'ipo.lotSize': 'lot', 'ipo.issueSize': 'issue_size', 'ipo.faceValue': 'face',  # not ipoDetails.faceValue: the page never prints it
    'ipo.isin': 'isin', 'ipo.openDate': 'open', 'ipo.closeDate': 'close',
    'ipo.allotmentDate': 'allot', 'ipo.listingDate': 'listing', 'ipoDetails.initiationOfRefundsDate': 'refund',
    'ipoDetails.creditOfSharesDate': 'credit', 'ipoDetails.minInvestment': 'min_inv', 'ipoDetails.freshIssue': 'fresh',
    'ipoDetails.ofsIssue': 'ofs', 'ipoDetails.sharesPreIssue': 'shares_pre', 'ipoDetails.sharesPostIssue': 'shares_post',
    'financialData.marketCap': 'mcap', 'financialData.peRatio': 'pe', 'listingPerformance.listingPrice': 'listing_price',
    'financialData.promoterHoldingPreIssue': 'hold.promoter.pre', 'financialData.promoterHoldingPostIssue': 'hold.promoter.post',
    'anchorInvestor.totalAmountRaised': 'anchor_amount', 'anchorInvestor.totalSharesOffered': 'anchor_shares',
}
STATEMENT = {'Revenue from operations': 'revenue', 'Total income': 'total_income', 'EBITDA': 'ebitda',
             'Profit after tax': 'pat', 'Net worth': 'net_worth', 'Basic EPS': 'eps'}

def cell_key(api_key):
    m = re.match(r'page\.statement\.(.+)\.([^.]+)$', api_key)
    if m and m.group(1) in STATEMENT: return f'fin.{STATEMENT[m.group(1)]}.{m.group(2)}'
    return VALUE_KEYS.get(api_key)

def field_type(k):
    """A cell key -> its field in the list: company, category, row number and period collapsed."""
    k = re.sub(r'^(peer|ind|seller|prom|anchor|wacc)\.[^.]+\.', r'\1.*.', k)
    k = re.sub(r'^(rsv|lot|sub)\.[^.]+\.', r'\1.*.', k)
    k = re.sub(r'^obj(name)?\.\d+', r'obj\1.*', k)
    k = re.sub(r'^val\.[a-z]+\.(floor|cap)$', r'val.*.\1', k)
    return re.sub(r'\.(FY\d+|[A-Z][a-z]{2}\d{4})$', '.P', k)

def ipo_type(ipo):
    if ipo.get('segment') != 'SME': return 'Mainboard'
    return '+'.join(sorted(ipo.get('exchanges') or ['unknown'])) + ' SME'

def document_verdicts(rows):
    """{(slug, cell key): 'matches'|'exchange'|'arithmetic'|'wrong'|'disputed'}; a value the page does not print is
    not judged. A match is routed by its source; 'arithmetic' used inputs nobody checked, so it proves nothing."""
    out = {}
    rank = {'arithmetic': 0, 'exchange': 1, 'matches': 2, 'disputed': 3, 'wrong': 4}
    for r in rows:
        key, v = cell_key(r['key']), r.get('verdict')
        if v == 'matches': v = {'arithmetic': 'arithmetic', 'exchange price file': 'exchange'}.get(r.get('source'), v)
        if not key or v not in rank or r.get('storedOnly'): continue
        if rank[v] > rank.get(out.get((r['slug'], key)), -1): out[(r['slug'], key)] = v
    return out

def verdict(state, shown, other, doc, not_applicable, proof=None):
    """One cell -> one column. state is page_compare's, doc the document verdict for this exact cell,
    proof a page_proofs result, used only where nothing else compared the value."""
    if state == 'blank':
        if not_applicable or (shown in PROVEN_WORDS and other is None): return 'blank_reason'
        return 'blank_no_reason'
    if doc == 'wrong' or state == 'wrong_rule': return 'wrong'
    if doc == 'matches': return 'right_document'
    if doc == 'exchange': return 'right_exchange'
    if doc == 'disputed': return 'differs'
    read = bool(proof) and proof[1] in ('document', 'exchange')   # outranks the other site, both ways
    if state.startswith('differs') and not (read and proof[0] == 'matches'): return 'differs'
    if proof and proof[0] == 'matches': return 'right_' + proof[1]
    if proof and proof[0] == 'differs': return 'differs'
    if state == 'match_cg': return 'right_chittorgarh'
    if state == 'in_document' or not proof: return 'not_compared'   # "in_document" is only "appears somewhere"
    return 'our_reading_only'

def bhav_reader(cache):
    """(exchange, date) -> {symbol or ISIN: prices}; files are fetched once and kept."""
    memo, failed = {}, set()
    def read(exchange, date):
        if (exchange, date) in memo: return memo[exchange, date]
        url = (f'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{date:%d%m%Y}.csv' if exchange == 'NSE' else
               f'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{date:%Y%m%d}_F_0000.CSV')
        path = f'{cache}/{exchange}-{date:%Y%m%d}.csv'
        if not os.path.exists(path) and date.weekday() < 6 and date <= dt.date.today():
            os.makedirs(cache, exist_ok=True)
            subprocess.run(['curl', '-sS', '-f', '-m', '60', '-A', 'Mozilla/5.0', '-o', path, url], capture_output=True)
            if not os.path.exists(path): failed.add((exchange, date))
        memo[exchange, date] = P.bhav_rows(exchange, open(path, errors='replace').read()) if os.path.exists(path) else {}
        return memo[exchange, date]
    read.failed = failed
    return read

def read_text(dirs, slug, suffix):
    base = re.sub(r'-ltd$', '', slug)
    for d in dirs:
        for name in (slug, base + '-ltd', base):
            for path, opener in ((f'{d}/{name}{suffix}.gz', gzip.open), (f'{d}/{name}{suffix}', open)):
                if os.path.exists(path): return opener(path, 'rt', errors='replace').read()
    parts = []   # the release value check's download cache: <slug>-<TYPE>-<hash>.txt
    for d in dirs if suffix == '.txt' else []:
        for path in sorted(glob.glob(f'{d}/{glob.escape(slug)}-[A-Z]*.txt')):
            kind = os.path.basename(path)[len(slug) + 1:].split('-')[0]
            parts.append(f'=== {kind} cached ===\n' + open(path, errors='replace').read().rstrip('\f\n'))
    return '\f\n'.join(parts) or None   # each document starts on its own page, its header at a line start

def proofs_for(slug, page, cells, api, text, anchor_text, day_file, docs):
    """Add the price-block cells the parser skipped, then every proof this IPO allows."""
    when, extra = P.price_block(page)
    for k, v in extra.items(): cells.setdefault(k, ('unconfirmed', v, None))
    ipo = api.get('ipo', {})
    listed = ipo.get('listingDate')
    listed = dt.date.fromisoformat(listed[:10]) if listed else None
    ident = {'NSE': ipo.get('symbol'), 'BSE': ipo.get('isin')}
    out = P.document_proofs(cells, text, anchor_text)
    if day_file and listed and listed <= dt.date.today():
        out.update(P.exchange_proofs(cells, when, ident, day_file, listed))
    def proven(k):
        if docs.get((slug, k)) in ('wrong', 'disputed'): return False
        if docs.get((slug, k)) in ('matches', 'exchange'): return True
        return out.get(k, ('',))[0] == 'matches'
    for k, v in P.calculation_proofs(cells, proven).items():
        if k not in out or out[k][0] != 'matches': out[k] = v
    stored = P.stored_values(api)
    for k, (state, shown, _) in cells.items():
        if state in ('unconfirmed', 'in_document') and k not in out and api and P.matches_stored(shown, stored):
            out[k] = ('ours', 'stored', 'agrees with our own API only')
    return out

def cause(column, state, doc, proof, has_text, unread_docs=False):
    """Why a printed value is not proven."""
    if unread_docs and column != 'right_fixed_limit': return 'document not read'
    if column == 'right_chittorgarh': return 'agrees with Chittorgarh only'
    if column == 'right_fixed_limit': return 'fixed regulatory limit, not read for this IPO'
    if proof and proof[0] == 'ours':
        return 'our calculation on an input that is not proven' if proof[1] == 'calculation' else 'agrees only with our own stored data'
    if doc == 'arithmetic': return 'release check arithmetic, its inputs are not checked'
    if state == 'in_document': return 'appears in a document, but not in a labelled row or column'
    return 'no source compared it' if has_text else 'no offer document text on file'

def score_ipo(slug, cells, absent, docs, checker_fields, fields, proofs=None, odd=None, unproven=None, kind=None, has_text=True, keep_other=False, record=None, unread_docs=False):
    """(Counter of columns, unlisted field types, page faults) for one IPO."""
    count, unlisted, faults = collections.Counter(), collections.Counter(), []
    junk = set()
    for k, (state, why, _) in cells.items():
        if k.startswith(('rule.', 'notefault.')):
            faults.append(f'{k}: {why}')
            if k.startswith('rule.junk_'): junk.add(k[len('rule.junk_'):])
    for k, (state, shown, other) in cells.items():
        if k.startswith(('rule.', 'notefault.')): continue
        t = field_type(k)
        if t not in fields: unlisted[t] += 1
        old = fields.get(t, {}).get('old_61_key')
        na = bool(old) and checker_fields.get(old, {}).get('class') == 'not_applicable'
        column = verdict('wrong_rule' if k in junk else state, shown, other, docs.get((slug, k)), na, (proofs or {}).get(k))
        count[column] += 1
        if unread_docs and column in ('our_reading_only', 'not_compared'): count['document_not_read'] += 1
        if record is not None and column in PRINTED: record[k] = [column, str(shown)[:200]]
        if unproven is not None and column in UNPROVEN:
            unproven.append((slug, kind, k, column, cause(column, state, docs.get((slug, k)), (proofs or {}).get(k), has_text, unread_docs), str(shown)[:80]))
        if odd is not None and column in ('wrong', 'differs'):
            seen = str(other)[:120]   # the file is uploaded by a public repository: no copy of the other site's value
            odd.append(dict(slug=slug, cell=k, page=str(shown)[:120], other=seen if keep_other else fingerprint(seen), column=column))
    count['not_shown'] += len(absent)
    return count, unlisted, faults

def unproven_groups(found):
    """Unproven values grouped by field, column and cause, the largest group first."""
    groups = {}
    for slug, kind, key, column, why, shown in found:
        t = field_type(key)
        g = groups.setdefault((t, column, why), dict(field=t, column=column, cause=why, count=0,
                                                      **{x: 0 for x in TYPE_ORDER}, example=f'{slug} {key} = {shown}'))
        g['count'] += 1
        g[kind] = g.get(kind, 0) + 1
    return sorted(groups.values(), key=lambda g: (-g['count'], g['field'], g['cause']))

def proven_summary(total):
    """{type and 'All': proven, shown (every printed value) and where the rest stand}."""
    out = {}
    for kind, c in list(total.items()) + [('All', sum(total.values(), collections.Counter()))]:
        row = {k: c[k] for k in PROVEN + ['right_chittorgarh', 'right_fixed_limit', 'differs', 'wrong']}
        row['document_not_read'] = c['document_not_read']
        row['not_proven'] = c['our_reading_only'] + c['not_compared'] - row['document_not_read']
        row['shown'] = sum(row.values())
        row['proven'] = sum(c[k] for k in PROVEN)
        out[kind] = row
    return out

PROVEN_HEAD = ['Type', 'Proven', 'Printed values', 'Share proven', 'Change', 'Offer document', 'NSE/BSE', 'Our calculation',
               'Chittorgarh only', 'Fixed limit only', 'Document not read', 'Not proven', 'Differs', 'Wrong']

def proven_rows(now, previous):
    before = previous.get('proven', {}) if previous.get('method') == METHOD else {}
    order = TYPE_ORDER + sorted(set(now) - set(TYPE_ORDER) - {'All'}) + ['All']
    out = []
    for k in order:
        if k not in now: continue
        r = now[k]
        out.append([k, r['proven'], r['shown'], f"{r['proven'] / r['shown']:.1%}" if r['shown'] else 'n/a',
                    f"{r['proven'] - before[k]['proven']:+d}" if k in before else 'n/a'] +
                   [r[c] for c in PROVEN + ['right_chittorgarh', 'right_fixed_limit', 'document_not_read', 'not_proven', 'differs', 'wrong']])
    return out

def lost_proofs(previous, current):
    """Every value proven the night before and not now, named; for each IPO type lost - gained is the fall.
    A night is {values: {slug: {type, document, price_file_missing, cells: {cell: [column, shown]}}}, unread: [slug]}."""
    before, now = previous['values'], current['values']
    def proven(night):
        return {(v['type'], slug, k) for slug, v in night.items() for k, (column, _) in v['cells'].items() if column in PROVEN}
    had, has = proven(before), proven(now)
    lost = []
    for kind, slug, k in sorted(had - has):
        column, shown = before[slug]['cells'][k]
        ipo, detail = now.get(slug), []
        if slug in current.get('unread', []):
            reason, detail = 'lost its proof', ['page not read tonight']
        elif not ipo:
            reason = 'the IPO left the list'
        else:
            cell = ipo['cells'].get(k)
            if not cell:
                reason, detail = 'changed', ['no longer printed']
            else:
                reason = 'changed' if cell[1] != shown or ipo['type'] != kind else 'lost its proof'
                detail = [f"now listed as {ipo['type']}" if ipo['type'] != kind else f'now {cell[0]}']
            if ipo.get('document_not_read') and column != 'right_exchange' and reason == 'lost its proof':
                reason = 'document not read'
                detail.append(', '.join(ipo['document_not_read']))
            elif not ipo['document']: detail.append('no offer document text tonight')
            if column == 'right_exchange' and ipo['price_file_missing']: detail.append('exchange price file not fetched')
        lost.append(dict(slug=slug, type=kind, cell=k, reason=reason, detail='; '.join(detail)))
    kinds = {x[0] for x in had | has}
    types = {}
    for kind in [t for t in TYPE_ORDER if t in kinds] + sorted(kinds - set(TYPE_ORDER)) + ['All']:
        a, b = ({x for x in side if kind in (x[0], 'All')} for side in (had, has))
        types[kind] = dict(before=len(a), now=len(b), lost=len(a - b), gained=len(b - a))
    return dict(lost=lost, types=types)

def lost_section(previous, current):
    """The run record's lines about values that lost their proof since the night before."""
    why = ('no earlier result' if not previous else 'the earlier proof was counted another way' if previous.get('method') != METHOD
           else 'the earlier result has no list of single values' if 'values' not in previous else None)
    if why: return ['## Values proven the night before and not now', '', f'Not comparable: {why}. The next night is compared with this one.', '']
    out = lost_proofs(previous, current)
    md = table('Proven against the night before (before - now = lost - gained)', ['Type', 'Before', 'Now', 'Lost', 'Gained'],
               [[k, v['before'], v['now'], v['lost'], v['gained']] for k, v in out['types'].items()])
    return md + table('Values proven the night before and not now', ['IPO', 'Type', 'Field', 'Reason', 'Detail'],
                      [[x['slug'], x['type'], x['cell'], x['reason'], x['detail']] for x in out['lost']])

def unread_section(unread, copied):
    """The run record names every document not read at its source, and every one read from the stored copy instead."""
    rows = [[slug, d['type'], how, d[key], d['url']] for docs, how, key in ((unread, 'not read', 'why'), (copied, 'stored copy', 'note'))
            for slug, found in sorted(docs.items()) for d in found]
    return table('Offer documents not read at the source', ['IPO', 'Document', 'Result', 'Why', 'Address'], rows) if rows else []

def old_61(checker_fields):
    g = {'value': 'shown', 'not_applicable': 'reason', 'valid_reason': 'reason', 'not_measurable': 'unmeasured'}
    return collections.Counter(g.get(v['class'], 'blank_no_reason') for v in checker_fields.values())

def table(title, head, rows):
    lines = [f'## {title}', '', '| ' + ' | '.join(head) + ' |', '|' + '---|' * len(head)]
    return lines + ['| ' + ' | '.join(str(c) for c in r) + ' |' for r in rows] + ['']

def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument('--pages', required=True)
    a.add_argument('--checker', required=True)
    a.add_argument('--out', required=True)
    a.add_argument('--values')
    a.add_argument('--filings', action='append', default=[])
    a.add_argument('--fields', default=os.path.join(HERE, 'data', 'page-fields.csv'))
    a.add_argument('--api')
    a.add_argument('--anchors', action='append', default=[])
    a.add_argument('--bhav', help='cache directory for exchange daily files; omit to skip exchange proofs')
    a.add_argument('--previous')
    a.add_argument('--keep-other', action='store_true', help='write Chittorgarh values as they are; never for an uploaded run')
    args = a.parse_args()
    previous = json.load(open(args.previous)) if args.previous and os.path.exists(args.previous) else {}
    C.FILING_DIRS[:] = args.filings
    fields = {r['key']: r for r in csv.DictReader(open(args.fields, newline=''))}
    results = json.load(open(args.checker))['results']
    checker = {r['slug']: r.get('fields', {}) for r in results}
    tonight = {}
    answered = json.load(open(args.values)) if args.values else {}
    docs = document_verdicts(answered.get('rows', []))
    not_read, copied = answered.get('documentsNotRead', {}), answered.get('documentsFromCopy', {})
    total, old = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
    n, per_ipo, unlisted, unread, seen = collections.Counter(), [], collections.Counter(), [], set()
    day_file = bhav_reader(args.bhav) if args.bhav else None
    evidence, odd, unproven, values = {}, [], [], {}
    answers = json.load(open(args.api)) if args.api and os.path.isfile(args.api) else {}
    for ipo in json.load(open(f'{args.pages}/ipos.json')):
        slug = ipo['slug']
        page = f'{args.pages}/pg/{slug}.txt'
        if not os.path.exists(page): unread.append(slug); continue
        cg = f'{args.pages}/cg/{slug}.txt'
        shown_page = open(page).read()
        cells, absent = C.compare(slug, shown_page, open(cg).read() if os.path.exists(cg) else '', ipo)
        api = answers.get(slug) or {}
        if args.api and os.path.exists(f'{args.api}/{slug}.json'): api = json.load(open(f'{args.api}/{slug}.json'))
        api = api.get('data', api)
        filing = read_text(args.filings, slug, '.txt')
        proofs = proofs_for(slug, shown_page, cells, api, filing,
                            read_text(args.anchors, slug, '.anchor.txt'), day_file, docs)
        kind = ipo_type(ipo)
        printed = {}
        count, extra, faults = score_ipo(slug, cells, absent, docs, checker.get(slug, {}), fields, proofs, odd,
                                         unproven, kind, filing is not None, args.keep_other, printed,
                                         slug in not_read)
        missing = False
        if day_file:
            listed = (api.get('ipo', {}).get('listingDate') or '')[:10]
            wanted = [P.price_block(shown_page)[0]] + ([(x, dt.date.fromisoformat(listed)) for x in ('NSE', 'BSE')] if listed else [])
            missing = any(w in day_file.failed for w in wanted)
        values[slug] = dict(type=kind, document=filing is not None, document_not_read=[d['type'] for d in not_read.get(slug, [])], price_file_missing=missing, cells=printed)
        codes = {k: checker.get(slug, {}).get(fields.get(field_type(k), {}).get('old_61_key'), {}).get('reason') for k in set(cells) | set(previous.get('values', {}).get(slug, {}).get('cells', {}))}
        tonight[slug] = dict(type=kind, status=ipo.get('status'), close=ipo.get('close'), cells=cells, printed=printed,
                             reasons={k: v for k, v in codes.items() if v}, document_not_read=values[slug]['document_not_read'])
        evidence[slug] = {k: dict(verdict=p[0], source=p[1], where=p[2], shown=cells[k][1]) for k, p in proofs.items()
                          if k in cells and cells[k][0] == 'unconfirmed' or k in cells and cells[k][0] == 'in_document'}
        total[kind] += count; old[kind] += old_61(checker.get(slug, {})); n[kind] += 1
        unlisted += extra
        seen |= {field_type(k) for k, v in cells.items() if v[0] != 'blank'}
        per_ipo.append(dict(slug=slug, type=kind, opens=str(ipo.get('open') or '')[:10], chittorgarh=os.path.exists(cg), counts=count, faults=faults))
    if not per_ipo: sys.exit('no saved page found: nothing to score')
    never = sorted(k for k in fields if k not in seen)
    kinds = sorted(total)
    def rows(data, cols):
        allc = sum(data.values(), collections.Counter())
        return [[k, n[k]] + [data[k][c] for c in cols] for k in kinds] + [['All', sum(n.values())] + [allc[c] for c in cols]]
    old_cols = ['shown', 'reason', 'blank_no_reason', 'unmeasured']
    md = [f'# Page score, {len(per_ipo)} IPO pages', '',
          f'Document verdicts: {len(docs)} cells. Unread pages: {len(unread)}. '
          f'Chittorgarh page missing for {sum(not p["chittorgarh"] for p in per_ipo)}.', '']
    proven = proven_summary(total)
    md += table('Proven values (offer document, NSE/BSE or our own calculation), first', PROVEN_HEAD, proven_rows(proven, previous))
    md += lost_section(previous, dict(values=values, unread=unread))
    not_reached = unread + [r['slug'] for r in results if r.get('unread')]
    gone = G.gone_blank(previous, tonight, not_reached, dt.date.today())
    md += G.section(gone)
    md += unread_section(not_read, copied)
    md += table('Filled fields (old 61), second', ['Type', 'IPOs'] + old_cols, rows(old, old_cols))
    md += table('Full list (every printed value, table cells one by one)', ['Type', 'IPOs'] + COLUMNS, rows(total, COLUMNS))
    groups = collections.defaultdict(collections.Counter)
    for p in per_ipo:
        groups['opening ' + p['opens'] if p['opens'] > dt.date.today().isoformat() else 'open, closed or listed'] += p['counts']
    md += table('By opening date', ['Group'] + COLUMNS, [[g] + [c[x] for x in COLUMNS] for g, c in sorted(groups.items())])
    md += table('Each IPO, full list', ['IPO', 'Type'] + COLUMNS,
                [[p['slug'], p['type']] + [p['counts'][c] for c in COLUMNS] for p in per_ipo])
    md += [f'Listed fields shown on no page ({len(never)}): {", ".join(never)}', '',
           f'Cell types not in the field list: {", ".join(f"{k} {v}" for k, v in unlisted.most_common()) or "none"}']
    os.makedirs(args.out, exist_ok=True)
    json.dump(dict(method=METHOD, proven=proven, totals={k: total[k] for k in kinds}, old61={k: old[k] for k in kinds}, ipos=n, perIpo=per_ipo,
                   neverShown=never, unlisted=unlisted, unread=unread, goneBlank=gone, values=values), open(f'{args.out}/page-score.json', 'w'), indent=1, ensure_ascii=False)
    json.dump(evidence, open(f'{args.out}/page-proofs.json', 'w'), indent=1, ensure_ascii=False)
    json.dump(odd, open(f'{args.out}/page-differs.json', 'w'), indent=1, ensure_ascii=False)
    with open(f'{args.out}/page-unproven.csv', 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=['field', 'column', 'cause', 'count'] + TYPE_ORDER + ['example'], extrasaction='ignore')
        w.writeheader()
        w.writerows(unproven_groups(unproven))
    open(f'{args.out}/page-score.md', 'w').write('\n'.join(md) + '\n')
    print('\n'.join(md[:md.index('## Each IPO, full list')]))
    if len(unread) > len(per_ipo) * 0.05: sys.exit(2)

if __name__ == '__main__':
    main()
