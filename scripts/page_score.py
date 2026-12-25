#!/usr/bin/env python3
"""Full page score: every printed value counted once, table cells one by one, checked where a source allows it.

  node scripts/audit-page-completeness.mjs --out tonight --save /tmp/pages
  python3 scripts/page_score.py --pages /tmp/pages --checker tonight/page-completeness.json --out tonight \\
      [--values tonight/values/release-values.json] [--filings dir ...] [--fields scripts/data/page-fields.csv]

Verdicts, in order: the offer document, exchange file or arithmetic (--values) decides; else Chittorgarh agreeing
is "right", disagreeing is "differs" and never "wrong". The field list is data: edit the CSV, not this file."""
import argparse, collections, csv, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'lib'))
import page_compare as C

COLUMNS = ['right_document', 'right_chittorgarh', 'wrong', 'differs', 'not_compared', 'blank_reason', 'blank_no_reason', 'not_shown']
PROVEN_WORDS = {'Not announced yet', 'Not applicable to this IPO', 'Not stated in the offer document'}

# release-values keys (public API and page statement table) -> page cell keys
VALUE_KEYS = {
    'ipo.priceRangeMax': 'price_band', 'ipo.lotSize': 'lot', 'ipo.issueSize': 'issue_size', 'ipo.faceValue': 'face',
    'ipoDetails.faceValue': 'face', 'ipo.isin': 'isin', 'ipo.openDate': 'open', 'ipo.closeDate': 'close',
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

def verdict(state, shown, other, doc, not_applicable):
    """One cell -> one column. state is page_compare's, doc the document verdict for this exact cell."""
    if state == 'blank':
        if not_applicable or (shown in PROVEN_WORDS and other is None): return 'blank_reason'
        return 'blank_no_reason'
    if doc == 'wrong' or state == 'wrong_rule': return 'wrong'
    if doc == 'matches': return 'right_document'
    if doc == 'disputed' or state.startswith('differs'): return 'differs'
    return 'right_chittorgarh' if state == 'match_cg' else 'not_compared'

def score_ipo(slug, cells, absent, docs, checker_fields, fields):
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
        count[verdict('wrong_rule' if k in junk else state, shown, other, docs.get((slug, k)), na)] += 1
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
    args = a.parse_args()
    C.FILING_DIRS[:] = args.filings
    fields = {r['key']: r for r in csv.DictReader(open(args.fields, newline=''))}
    checker = {r['slug']: r.get('fields', {}) for r in json.load(open(args.checker))['results']}
    docs = document_verdicts(json.load(open(args.values))['rows']) if args.values else {}
    total, old = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
    n, per_ipo, unlisted, unread, seen = collections.Counter(), [], collections.Counter(), [], set()
    for ipo in json.load(open(f'{args.pages}/ipos.json')):
        slug = ipo['slug']
        page = f'{args.pages}/pg/{slug}.txt'
        if not os.path.exists(page): unread.append(slug); continue
        cg = f'{args.pages}/cg/{slug}.txt'
        cells, absent = C.compare(slug, open(page).read(), open(cg).read() if os.path.exists(cg) else '', ipo)
        count, extra, faults = score_ipo(slug, cells, absent, docs, checker.get(slug, {}), fields)
        kind = ipo_type(ipo)
        total[kind] += count; old[kind] += old_61(checker.get(slug, {})); n[kind] += 1
        unlisted += extra
        seen |= {field_type(k) for k, v in cells.items() if v[0] != 'blank'}
        per_ipo.append(dict(slug=slug, type=kind, chittorgarh=os.path.exists(cg), counts=count, faults=faults))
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
    md += table('Each IPO, full list', ['IPO', 'Type'] + COLUMNS,
                [[p['slug'], p['type']] + [p['counts'][c] for c in COLUMNS] for p in per_ipo])
    md += [f'Listed fields shown on no page ({len(never)}): {", ".join(never)}', '',
           f'Cell types not in the field list: {", ".join(f"{k} {v}" for k, v in unlisted.most_common()) or "none"}']
    os.makedirs(args.out, exist_ok=True)
    json.dump(dict(totals={k: total[k] for k in kinds}, old61={k: old[k] for k in kinds}, ipos=n, perIpo=per_ipo,
                   neverShown=never, unlisted=unlisted, unread=unread), open(f'{args.out}/page-score.json', 'w'), indent=1, ensure_ascii=False)
    open(f'{args.out}/page-score.md', 'w').write('\n'.join(md) + '\n')
    print('\n'.join(md[:md.index('## Each IPO, full list')]))
    if len(unread) > len(per_ipo) * 0.05: sys.exit(2)

if __name__ == '__main__':
    main()
