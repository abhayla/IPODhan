"""Requirement 14.9: a value the site showed at the last nightly reading and shows blank now, named with its cause.
The last reading is the previous page-score.json. Nothing to compare with is said, never counted as "nothing lost"."""
import datetime as dt

NO_WORDS = {'', '—', '-', '–', 'not available', 'not available yet'}

def last_reading(previous):
    """{slug: {cell: [value shown, night it was first missed or None]}}. A value already listed as gone, and the
    reading of a page not reached since, are carried forward, so one missed report does not lose them."""
    before = previous.get('goneBlank', {})
    out = {slug: {k: [shown, None] for k, (_, shown) in v['cells'].items()} for slug, v in previous.get('values', {}).items()}
    for slug, cells in before.get('carried', {}).items(): out.setdefault(slug, {}).update(cells)
    for x in before.get('gone', []): out.setdefault(x['slug'], {})[x['cell']] = [x['was'], x['since']]
    return out

def cause(ipo, key):
    cell, code = ipo['cells'].get(key), ipo.get('reasons', {}).get(key)
    words = str(cell[1] or '').strip() if cell else ''
    if code: why = f'recorded reason {code}'
    elif not cell: why = 'no reason recorded: the row, table or block is no longer on the page'
    elif words.lower() in NO_WORDS: why = f'no reason recorded: the page says "{words}"'
    else: why = f'the page says "{words}"'
    unread = ipo.get('document_not_read')
    return why + (f'; offer document not read tonight: {", ".join(unread)}' if unread else '')

def gone_blank(previous, tonight, unread, today):
    """tonight: {slug: {type, cells (page_compare), printed (the score's record), reasons,
    document_not_read}} for every page read, all of them compared (no closing-date window: Mother Agri lost a value
    22 days after it closed); unread: the slugs that could not be read."""
    why = ('no earlier result' if not previous else
           'the earlier result has no list of single values' if 'values' not in previous else None)
    before = {} if why else last_reading(previous)
    gone, compared, fresh = [], [], []
    for slug, ipo in sorted(tonight.items()):
        if slug not in before:
            fresh.append(slug); continue
        compared.append(slug)
        for key, (was, since) in sorted(before[slug].items()):
            if key not in ipo['printed']:
                gone.append(dict(slug=slug, type=ipo['type'], cell=key, was=was, since=since or today.isoformat(), cause=cause(ipo, key)))
    not_read = sorted(set(unread))
    return dict(why=why, gone=gone, compared=compared, noLastReading=[] if why else fresh, notRead=not_read,
                carried={slug: before[slug] for slug in not_read if slug in before})

def section(out):
    md = ['## Shown at the last reading and blank now', '']
    if out['why']: md.append(f'NOT COMPARED: {out["why"]}. The next night is compared with this one.')
    if out['notRead']: md.append(f'NOT READ tonight, so not compared: {", ".join(out["notRead"])}.')
    if out['noLastReading']: md.append(f'No last reading, so not compared: {", ".join(out["noLastReading"])}.')
    if out['gone']:
        md += ['', '| IPO | Type | Field | Was shown | Blank since | Cause |', '|---|---|---|---|---|---|']
        md += ['| ' + ' | '.join(str(x[k]).replace('|', '/') for k in ('slug', 'type', 'cell', 'was', 'since', 'cause')) + ' |' for x in out['gone']]
    elif out['compared']:
        md.append(f'No value shown at the last reading is blank now ({len(out["compared"])} IPOs compared).')
    elif not out['why']:
        md.append('No IPO page was compared.')
    return md + ['']
