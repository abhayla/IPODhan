"""Requirement 14.9: a value the site showed at the last nightly reading and shows blank now, named with its cause.
The last reading is the previous page-score.json. Nothing to compare with is said, never counted as "nothing lost".
A new loss goes into the night's result.json, which the 07:30 IST routine reads, and turns the run red."""
import collections, datetime as dt, json, sys

import page_cells as E

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NO_WORDS = {'', '—', '-', '–', 'not available', 'not available yet'}
# The page withholding a value for a proven reason. "Not confirmed yet" and "Not stated" are not here: a value
# shown last night that now reads so is a loss.
ON_PURPOSE = {'NOT_ANNOUNCED_YET': 'Not announced yet', 'NOT_APPLICABLE': 'Not applicable to this IPO',
              'FILING_DISAGREES': "The offer document's own figures do not agree"}
PLANTED = 'planted_test_value'
CURRENT_DAYS = 30  # the page count's own window (audit-page-completeness.mjs --days)

def ist_today(now=None):
    return (now or dt.datetime.now(dt.timezone.utc)).astimezone(IST).date()

def last_reading(previous):
    """{slug: {cell: [value shown, night it was first missed or None, night it was reported or None]}}. A value
    already listed as gone, and the reading of a page not reached since, are carried forward, so one missed report
    does not lose them."""
    before = previous.get('goneBlank', {})
    out = {slug: {k: [shown, None, None] for k, (_, shown) in v['cells'].items()} for slug, v in previous.get('values', {}).items()}
    for slug, cells in before.get('carried', {}).items():
        out.setdefault(slug, {}).update({k: (list(v) + [None, None])[:3] for k, v in cells.items()})
    for x in before.get('gone', []): out.setdefault(x['slug'], {})[x['cell']] = [x['was'], x['since'], x.get('reported')]
    return out

def page_date(cell, today):
    """The page prints "Thu 10 Dec": the year is the one that puts the date nearest today."""
    found = E.day(cell[0]) if cell else None
    if not found: return None
    month, day = (int(x) for x in found[-5:].split('-'))
    years = [found[:4]] if len(found) == 10 else [today.year - 1, today.year, today.year + 1]
    dates = []
    for y in years:
        try: dates.append(dt.date(int(y), month, day))
        except ValueError: pass
    return min(dates, key=lambda d: abs((d - today).days), default=None)

def still_current(cells, today):
    """Would the page count still read this IPO? Open and upcoming always; closed or listed for 30 days."""
    close, listing = page_date(cells.get('close'), today), page_date(cells.get('listing'), today)
    cutoff = today - dt.timedelta(days=CURRENT_DAYS)
    if listing and listing <= today: return listing >= cutoff
    return close >= cutoff if close and close < today else True

def note_words(ipo, key):
    """A whole block the page moved into "Not shown on this page" is recorded under its parent cell."""
    parts = key.split('.')
    for i in range(len(parts) - 1, 0, -1):
        cell = ipo['cells'].get('.'.join(parts[:i]))
        if cell and cell[0] == 'blank': return str(cell[1] or '').strip()
    return ''

def cause(ipo, key):
    cell, code = ipo['cells'].get(key), ipo.get('reasons', {}).get(key)
    words = str(cell[1] or '').strip() if cell else ''
    if code: why = f'recorded reason {code}'
    elif not cell and note_words(ipo, key): why = f'the page moved it to "Not shown on this page": {note_words(ipo, key)}'
    elif not cell: why = 'no reason recorded: the row, table or block is no longer on the page'
    elif words.lower() in NO_WORDS: why = f'no reason recorded: the page says "{words}"'
    else: why = f'the page says "{words}"'
    unread = ipo.get('document_not_read')
    return why + (f'; offer document not read tonight: {", ".join(unread)}' if unread else '')

def on_purpose(ipo, key):
    cell = ipo['cells'].get(key)
    words = str(cell[1] or '').strip() if cell else note_words(ipo, key)
    return ipo.get('reasons', {}).get(key) in ON_PURPOSE or words in ON_PURPOSE.values()

def replaced(key, printed):
    """Not a loss: the "Recently listed in" table holds the five newest other IPOs, so its rows roll over; the
    reservation limits give way to the real split once the page prints it."""
    if key.startswith('ind.'): return True
    return key.startswith('rsvlimit.') and any(k.startswith('rsv.') for k in printed)

def gone_blank(previous, tonight, unread, today):
    """tonight: {slug: {type, cells (page_compare), printed (the score's record), reasons,
    document_not_read}} for every page read, all of them compared (no closing-date window: Mother Agri lost a value
    22 days after it closed); unread: the slugs that could not be read; today: the IST day."""
    why = ('no earlier result' if not previous else
           'the earlier result has no list of single values' if 'values' not in previous else None)
    before = {} if why else last_reading(previous)
    gone, compared, fresh = [], [], []
    for slug, ipo in sorted(tonight.items()):
        if slug not in before:
            fresh.append(slug); continue
        compared.append(slug)
        for key, (was, since, reported) in sorted(before[slug].items()):
            if key not in ipo['printed'] and not replaced(key, ipo['printed']):
                gone.append(dict(slug=slug, type=ipo['type'], cell=key, was=was, since=since or today.isoformat(),
                                 cause=cause(ipo, key), moved=on_purpose(ipo, key), reported=reported))
    not_read = sorted(set(unread))
    earlier = {x['slug']: x for x in previous.get('goneBlank', {}).get('missing', [])}
    missing = [earlier.get(slug) or dict(slug=slug, since=today.isoformat(), reported=None)
               for slug, cells in sorted(before.items())
               if slug not in tonight and slug not in not_read and still_current(cells, today)]
    return dict(why=why, gone=gone, missing=missing, compared=compared, noLastReading=[] if why else fresh, notRead=not_read,
                carried={slug: before[slug] for slug in not_read + [x['slug'] for x in missing] if slug in before})

def ist_words(iso):
    d = dt.date.fromisoformat(iso)
    return f'{d.day} {d:%b %Y} IST'

def report(out, result, today, mark):
    """Put the new losses into the night's result: one row per IPO and day (so a later loss gets its own text), ids and titles the 07:30 routine writes to the
    tracker, and a problem line that makes the run red. A loss stays new until a scheduled night has reported it
    (mark), and on that same day, so a manual run never uses the alert up. Returns the lines to print."""
    day = today.isoformat()
    new = lambda x: x.get('reported') in (None, day)
    items = collections.defaultdict(list)
    for x in out.get('gone', []):
        if new(x) and not x.get('moved'):
            items[x['slug'], x['cell'] == PLANTED].append((x, f'{x["cell"]} was "{x["was"]}", blank since {ist_words(x["since"])} ({x["cause"]})'))
    for x in out.get('missing', []):
        if new(x):
            items[x['slug'], False].append((x, f'missing from the page list since {ist_words(x["since"])} although still current'))
    lines = []
    for (slug, test), found in sorted(items.items()):
        more = f'; and {len(found) - 5} more' if len(found) > 5 else ''
        title = ('TEST (planted, do not file): ' if test else '') + f'{slug}: value gone blank: ' + '; '.join(w for _, w in found[:5]) + more
        result['newRows'].append(dict(id=f'E-npc-{"TEST-" if test else ""}gone-blank-{slug}-{today:%Y%m%d}', field='gone-blank', title=title,
                                      cause='a value shown at the last nightly reading is blank', ipos=[slug],
                                      newIpos=[slug], allIpos=[slug], count=1))
        result['problems'].append(title)
        result['ok'] = False
        lines.append(title)
        if mark:
            for x, _ in found: x['reported'] = day
    return lines

def plant(previous, slugs):
    """Test only: add to one IPO's last reading a value its page does not print. Returns the slug."""
    slug = next((s for s in slugs if s in previous.get('values', {})), None)
    if slug: previous['values'][slug]['cells'][PLANTED] = ['right_document', '123.45']
    return slug

def section(out):
    md = ['## Shown at the last reading and blank now', '']
    if out['why']: md.append(f'NOT COMPARED: {out["why"]}. The next night is compared with this one.')
    if out['notRead']: md.append(f'NOT READ tonight, so not compared: {", ".join(out["notRead"])}.')
    if out['missing']: md.append(f'MISSING from tonight\'s list although still current: {", ".join(x["slug"] for x in out["missing"])}.')
    if out['noLastReading']: md.append(f'No last reading, so not compared: {", ".join(out["noLastReading"])}.')
    if out['gone']:
        md += ['', '| IPO | Type | Field | Was shown | Blank since | Cause |', '|---|---|---|---|---|---|']
        md += ['| ' + ' | '.join(str(x[k]).replace('|', '/') for k in ('slug', 'type', 'cell', 'was', 'since', 'cause')) + ' |' for x in out['gone']]
    elif out['compared']:
        md.append(f'No value shown at the last reading is blank now ({len(out["compared"])} IPOs compared).')
    elif not out['why']:
        md.append('No IPO page was compared.')
    return md + ['']

def main(argv):
    """plant <previous page-score.json> <pages/ipos.json> | report <page-score.json> <result.json> [--mark]"""
    load = lambda p: json.load(open(p, encoding='utf-8'))
    save = lambda p, data: json.dump(data, open(p, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    command, first, second = argv[:3]
    if command == 'plant':
        previous = load(first)
        slug = plant(previous, [x['slug'] for x in load(second)])
        if not slug: sys.exit('nothing to plant into: no IPO read tonight has a last reading')
        save(first, previous)
        print(f'TEST: planted a value into the last reading of {slug}')
        return 0
    score, result = load(first), load(second)
    lines = report(score['goneBlank'], result, ist_today(), '--mark' in argv)
    save(first, score)
    save(second, result)
    for line in lines: print(f'::error::{line}')
    return 1 if lines else 0

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
