"""The second table: what the values that differ from a source turned out to be, by IPO type.

Reads page_score.py's output folder and, optionally, a CSV of verdicts someone already settled by reading the filing
(columns slug, cell, page, other, verdict, cause, fixed_by). A settled verdict holds only while both the page value
and the other value are unchanged; anything else is listed as undecided, so a new difference is never passed silently.
"""
import argparse, collections, csv, hashlib, json, os

OPEN = ['not_wrong', 'undecided', 'wrong']
HEAD = ['Type', 'Proven', 'Matches Chittorgarh only', 'Fixed limit only', 'Not proven', 'Differs, not wrong', 'Undecided', 'Wrong']

def fingerprint(value):
    """A value of the other site, kept only as enough to tell whether it has changed."""
    if value in ('', 'None') or value.startswith('has a value #'): return value
    return 'has a value #' + hashlib.sha256(value.encode()).hexdigest()[:12]

def judge(cells, settled):
    """Each differing cell with a verdict; a cell the scorer itself calls wrong stays wrong unless settled."""
    known = {(r['slug'], r['cell'], r['page'], fingerprint(r['other'])): r for r in settled}
    out = []
    for c in cells:
        old = known.get((c['slug'], c['cell'], c['page'], fingerprint(c['other'])))
        verdict = old['verdict'] if old else 'wrong' if c['column'] == 'wrong' else 'undecided'
        out.append(dict(c, verdict=verdict, cause=old['cause'] if old else 'new: not yet read',
                        fixed_by=old['fixed_by'] if old else ''))
    return out

def rows(per_ipo, judged):
    by_type = collections.defaultdict(collections.Counter)
    kind = {}
    for p in per_ipo:
        kind[p['slug']] = p['type']
        c, t = p['counts'], by_type[p['type']]
        t['proven'] += sum(c.get(k, 0) for k in ('right_document', 'right_exchange', 'right_calculation'))
        t['cg'] += c.get('right_chittorgarh', 0)
        t['limit'] += c.get('right_fixed_limit', 0)
        t['unproven'] += c.get('our_reading_only', 0) + c.get('not_compared', 0)
    for j in judged:
        by_type[kind[j['slug']]][j['verdict']] += 1
    total = sum(by_type.values(), collections.Counter())
    cols = ['proven', 'cg', 'limit', 'unproven'] + OPEN
    return [[k] + [v[c] for c in cols] for k, v in sorted(by_type.items()) + [('All', total)]]

def main():
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument('--out', required=True, help="page_score.py's output folder")
    a.add_argument('--verdicts', help='CSV of verdicts already settled')
    args = a.parse_args()
    with open(os.path.join(args.out, 'page-differs.json')) as f: cells = json.load(f)
    with open(os.path.join(args.out, 'page-score.json')) as f: score = json.load(f)
    settled = []
    if args.verdicts:
        with open(args.verdicts, newline='') as f: settled = list(csv.DictReader(f))
    judged = judge(cells, settled)
    md = ['## Differences settled, by type', '', '| ' + ' | '.join(HEAD) + ' |', '|' + '---|' * len(HEAD)]
    md += ['| ' + ' | '.join(str(c) for c in r) + ' |' for r in rows(score['perIpo'], judged)]
    with open(os.path.join(args.out, 'differs-sorted.csv'), 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=['slug', 'cell', 'page', 'other', 'column', 'verdict', 'cause', 'fixed_by'],
                           extrasaction='ignore')
        w.writeheader()
        w.writerows(judged)
    with open(os.path.join(args.out, 'page-score.md'), 'a') as f: f.write('\n' + '\n'.join(md) + '\n')
    print('\n'.join(md))

if __name__ == '__main__':
    main()
