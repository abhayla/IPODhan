#!/usr/bin/env python3
"""Full page score: every printed value counted once, table cells one by one, checked where a source allows it.

  node scripts/audit-page-completeness.mjs --out tonight --save /tmp/pages
  python3 scripts/page_score.py --pages /tmp/pages --checker tonight/page-completeness.json --out tonight \\
      [--values tonight/values/release-values.json] [--filings dir ...] [--fields scripts/data/page-fields.csv]
      [--api dir of /api/ipos/<slug> answers, or one {slug: answer} file] [--anchors dir of <slug>.anchor.txt] [--bhav cache dir]

Verdicts, in order: the release value check (--values) decides; else Chittorgarh agreeing is "right", disagreeing
is "differs" and never "wrong"; what neither settles is proven, where it can be, by the exchange's daily file, by
arithmetic on proven inputs, or by the document's own row and column (lib/page_proofs.py). The field list is data: edit the CSV, not this file."""
import argparse, collections, csv, datetime as dt, glob, gzip, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'lib'))
import page_compare as C
import page_proofs as P

COLUMNS = ['right_document', 'right_exchange', 'right_calculation', 'right_chittorgarh', 'wrong', 'differs', 'our_reading_only', 'not_compared', 'blank_reason', 'blank_no_reason', 'not_shown']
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
    """{(slug, cell key): 'matches'|'wrong'|'disputed'}; a value the page does not print is not judged."""
    out = {}
    rank = {'matches': 1, 'disputed': 2, 'wrong': 3}
    for r in rows:
        key, v = cell_key(r['key']), r.get('verdict')
        if not key or v not in rank or r.get('storedOnly'): continue
        if rank[v] > rank.get(out.get((r['slug'], key)), 0): out[(r['slug'], key)] = v
    return out

def verdict(state, shown, other, doc, not_applicable, proof=None):
    """One cell -> one column. state is page_compare's, doc the document verdict for this exact cell,
    proof a page_proofs result, used only where nothing else compared the value."""
    if state == 'blank':
        if not_applicable or (shown in PROVEN_WORDS and other is None): return 'blank_reason'
        return 'blank_no_reason'
    if doc == 'wrong' or state == 'wrong_rule': return 'wrong'
    if doc == 'matches': return 'right_document'
    if doc == 'disputed' or state.startswith('differs'): return 'differs'
    if state == 'match_cg': return 'right_chittorgarh'
    if state == 'in_document' or not proof: return 'not_compared'   # "in_document" is only "appears somewhere"
    if proof[0] == 'differs': return 'differs'
    return 'our_reading_only' if proof[0] == 'ours' else 'right_' + proof[1]

def bhav_reader(cache):
    """(exchange, date) -> {symbol or ISIN: prices}; files are fetched once and kept."""
    memo = {}
    def read(exchange, date):
        if (exchange, date) in memo: return memo[exchange, date]
        url = (f'https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{date:%d%m%Y}.csv' if exchange == 'NSE' else
               f'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{date:%Y%m%d}_F_0000.CSV')
        path = f'{cache}/{exchange}-{date:%Y%m%d}.csv'
        if not os.path.exists(path) and date.weekday() < 6 and date <= dt.date.today():
            os.makedirs(cache, exist_ok=True)
            subprocess.run(['curl', '-sS', '-f', '-m', '60', '-A', 'Mozilla/5.0', '-o', path, url], capture_output=True)
        memo[exchange, date] = P.bhav_rows(exchange, open(path, errors='replace').read()) if os.path.exists(path) else {}
        return memo[exchange, date]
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
            parts.append(f'=== {kind} cached ===\n' + open(path, errors='replace').read())
    return '\n'.join(parts) or None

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
        if docs.get((slug, k)) == 'matches' or cells.get(k, ('',))[0] == 'match_cg': return True
        return out.get(k, ('',))[0] == 'matches'
    for k, v in P.calculation_proofs(cells, proven).items():
        if k not in out or out[k][0] != 'matches': out[k] = v
    stored = P.stored_values(api)
    for k, (state, shown, _) in cells.items():
        if state in ('unconfirmed', 'in_document') and k not in out and api and P.matches_stored(shown, stored):
            out[k] = ('ours', 'stored', 'agrees with our own API only')
    return out

def score_ipo(slug, cells, absent, docs, checker_fields, fields, proofs=None, odd=None):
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
        if odd is not None and column in ('wrong', 'differs'):
            odd.append(dict(slug=slug, cell=k, page=str(shown)[:120], other=str(other)[:120], column=column))
    count['not_shown'] += len(absent)
    return count, unlisted, faults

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
    args = a.parse_args()
    C.FILING_DIRS[:] = args.filings
    fields = {r['key']: r for r in csv.DictReader(open(args.fields, newline=''))}
    checker = {r['slug']: r.get('fields', {}) for r in json.load(open(args.checker))['results']}
    docs = document_verdicts(json.load(open(args.values))['rows']) if args.values else {}
    total, old = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
    n, per_ipo, unlisted, unread, seen = collections.Counter(), [], collections.Counter(), [], set()
    day_file = bhav_reader(args.bhav) if args.bhav else None
    evidence, odd = {}, []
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
        proofs = proofs_for(slug, shown_page, cells, api, read_text(args.filings, slug, '.txt'),
                            read_text(args.anchors, slug, '.anchor.txt'), day_file, docs)
        count, extra, faults = score_ipo(slug, cells, absent, docs, checker.get(slug, {}), fields, proofs, odd)
        evidence[slug] = {k: dict(verdict=p[0], source=p[1], where=p[2], shown=cells[k][1]) for k, p in proofs.items()
                          if k in cells and cells[k][0] == 'unconfirmed' or k in cells and cells[k][0] == 'in_document'}
        kind = ipo_type(ipo)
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
    md += table('Full list (every printed value, table cells one by one)', ['Type', 'IPOs'] + COLUMNS, rows(total, COLUMNS))
    md += table(f'Old 61 fields', ['Type', 'IPOs'] + old_cols, rows(old, old_cols))
    groups = collections.defaultdict(collections.Counter)
    for p in per_ipo:
        groups['opening ' + p['opens'] if p['opens'] > dt.date.today().isoformat() else 'open, closed or listed'] += p['counts']
    md += table('By opening date', ['Group'] + COLUMNS, [[g] + [c[x] for x in COLUMNS] for g, c in sorted(groups.items())])
    md += table('Each IPO, full list', ['IPO', 'Type'] + COLUMNS,
                [[p['slug'], p['type']] + [p['counts'][c] for c in COLUMNS] for p in per_ipo])
    md += [f'Listed fields shown on no page ({len(never)}): {", ".join(never)}', '',
           f'Cell types not in the field list: {", ".join(f"{k} {v}" for k, v in unlisted.most_common()) or "none"}']
    os.makedirs(args.out, exist_ok=True)
    json.dump(dict(totals={k: total[k] for k in kinds}, old61={k: old[k] for k in kinds}, ipos=n, perIpo=per_ipo,
                   neverShown=never, unlisted=unlisted, unread=unread), open(f'{args.out}/page-score.json', 'w'), indent=1, ensure_ascii=False)
    json.dump(evidence, open(f'{args.out}/page-proofs.json', 'w'), indent=1, ensure_ascii=False)
    json.dump(odd, open(f'{args.out}/page-differs.json', 'w'), indent=1, ensure_ascii=False)
    open(f'{args.out}/page-score.md', 'w').write('\n'.join(md) + '\n')
    print('\n'.join(md[:md.index('## Each IPO, full list')]))
    if len(unread) > len(per_ipo) * 0.05: sys.exit(2)

if __name__ == '__main__':
    main()
