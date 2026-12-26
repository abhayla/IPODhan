"""Proofs for page values Chittorgarh cannot settle: exchange end-of-day files, arithmetic, and the printed
row and column of the offer document. A number merely appearing somewhere in a document is never a proof.

A proof is (verdict, source, where); verdict is matches | differs | ours ("ours" = agrees with our own
stored reading or uses unproven inputs, so it proves nothing)."""
import collections, csv, datetime as dt, io, re

MONTHS = {m: i for i, m in enumerate('jan feb mar apr may jun jul aug sep oct nov dec'.split(), 1)}

def nums(v):
    return [float(x) for x in re.findall(r'\d+(?:\.\d+)?', str(v).replace(',', ''))]

def signed(v):
    n = nums(v)
    return -n[0] if n and re.match(r'\s*[₹(]*\s*[−-]', str(v)) else (n[0] if n else None)

def near(a, b, tol=0.0105):
    return abs(a - b) <= tol

def squash(s):
    return re.sub(r'[^a-z0-9]', '', str(s).lower())

def day_of(text):
    m = re.search(r'(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})', str(text))
    return dt.date(int(m[3]), MONTHS[m[2].lower()], int(m[1])) if m and m[2].lower() in MONTHS else None

# ---------------------------------------------------------------- exchange end-of-day files

def bhav_rows(exchange, text):
    """An exchange's daily file -> {symbol or ISIN: prices}."""
    out = {}
    if not text or text.lstrip().startswith('<'): return out
    rows = [[c.strip() for c in r] for r in csv.reader(io.StringIO(text))]
    if not rows: return out
    if exchange == 'NSE':
        keys, cols = [0], dict(prev=3, open=4, high=5, low=6, last=7, close=8, volume=10)
    else:
        head = rows[0]
        if 'ISIN' not in head: return out
        keys = [head.index('ISIN')]
        cols = {k: head.index(n) for k, n in dict(prev='PrvsClsgPric', open='OpnPric', high='HghPric', low='LwPric', last='LastPric', close='ClsPric', volume='TtlTradgVol').items()}
    for r in rows[1:]:
        try: out[r[keys[0]]] = {k: float(r[i]) for k, i in cols.items()}
        except (ValueError, IndexError): continue
    return out

def price_block(page):
    """The 'End-of-day X price, D Mon YYYY' block and the values the field list did not parse before."""
    m = re.search(r'End-of-day (NSE|BSE) price, (\d{1,2} \w{3} \d{4})', page)
    if not m: return None, {}
    block = page[m.end():m.end() + 900]
    extra = {}
    c = re.search(r'\n\s*([−+-]?₹[\d,.]+ \([−+-]?[\d.]+%\)) that day', block)
    if c: extra['day_change'] = c[1]
    v = re.search(r'Volume ([\d,]+) shares', page[m.end():m.end() + 1600])
    if v: extra['volume'] = v[1]
    return (m[1], day_of(m[2])), extra

def exchange_proofs(cells, when, ident, day_file, listing_date):
    """day_file(exchange, date) -> parsed rows or {}. ident: {'NSE': symbol, 'BSE': isin}."""
    out = {}
    def row(exchange, date):
        return day_file(exchange, date).get(ident.get(exchange) or '\0')
    def put(key, ok, source, where):
        if key in cells: out[key] = ('matches' if ok else 'differs', 'exchange', f'{source} {where}')
    if when:
        ex, date = when
        r = row(ex, date)
        if r:
            src = f'{ex} daily file {date:%d %b %Y}:'
            shown = lambda k: nums(cells[k][1]) if k in cells else []
            if shown('last_price'):
                x = shown('last_price')[0]
                put('last_price', near(x, r['last']) or near(x, r['close']), src, f'last {r["last"]}, close {r["close"]}')
            if 'day_change' in cells:
                got = signed(cells['day_change'][1])
                want = [r[k] - r['prev'] for k in ('last', 'close')]
                put('day_change', any(near(got, w, 0.011) for w in want), src, f'previous {r["prev"]}, last {r["last"]}')
            if len(shown('day_range')) == 2:
                put('day_range', near(shown('day_range')[0], r['low']) and near(shown('day_range')[1], r['high']), src, f'{r["low"]} to {r["high"]}')
            if shown('volume'):
                put('volume', shown('volume')[0] == r['volume'], src, f'{r["volume"]:.0f} shares')
            if listing_date and len(shown('since_listing')) == 2:
                lows, highs = [], []
                for other in ('NSE', 'BSE'):
                    rows, d = [], listing_date
                    while d <= date:
                        x = row(other, d)
                        if x: rows.append(x)
                        d += dt.timedelta(days=1)
                    if rows: lows.append(min(x['low'] for x in rows)); highs.append(max(x['high'] for x in rows))
                if lows:   # the page takes each end from whichever exchange it read
                    put('since_listing', any(near(shown('since_listing')[0], x) for x in lows) and any(near(shown('since_listing')[1], x) for x in highs),
                        'NSE and BSE daily files', f'low {lows}, high {highs}')
    if listing_date:
        days = {ex: row(ex, listing_date) for ex in ('NSE', 'BSE')}
        days = {k: v for k, v in days.items() if v}
        if days:
            where = f'{"/".join(days)} {listing_date:%d %b %Y}'
            pairs = {'listing_price': 'open', 'listing_close': 'close', 'listing_day.open': 'open',
                     'listing_day.high': 'high', 'listing_day.low': 'low', 'listing_day.close': 'close'}
            for key, col in pairs.items():
                if key in cells and nums(cells[key][1]):
                    put(key, any(near(nums(cells[key][1])[0], r[col]) for r in days.values()), where,
                        ', '.join(f'{col} {r[col]}' for r in days.values()))
            def earlier_file(ex):   # a holiday or a failed download has no rows: it says nothing about trading
                for back in range(1, 11):
                    rows = day_file(ex, listing_date - dt.timedelta(days=back))
                    if rows: return rows
            earlier = {ex: earlier_file(ex) for ex in ('NSE', 'BSE') if ident.get(ex)}
            shown = re.search(r'(\d{1,2})\s+([A-Za-z]{3})', str(cells.get('listing', ('', ''))[1]))
            if shown:
                same_day = (int(shown[1]), MONTHS.get(shown[2].lower())) == (listing_date.day, listing_date.month)
                traded_before = any(rows and ident[ex] in rows for ex, rows in earlier.items())
                if not same_day or traded_before or all(earlier.values()):
                    put('listing', same_day and not traded_before, where, 'first session in the daily files')
        if 'symbol' in cells and row('NSE', listing_date):
            out['symbol'] = ('matches' if squash(cells['symbol'][1]) == squash(ident.get('NSE')) else 'differs', 'exchange', f'NSE daily file {listing_date:%d %b %Y}')
    return out

# ---------------------------------------------------------------- arithmetic

def calculation_proofs(cells, proven):
    """proven(key) -> True when that cell was confirmed by a second source. A sum on unproven inputs is 'ours'."""
    out = {}
    one = lambda k: (nums(cells[k][1]) or [None])[0] if k in cells and cells[k][0] != 'blank' else None
    price = (nums(cells.get('price_band', ('', ''))[1]) or [0])[-1]
    lot = one('lot')
    def put(key, ok, inputs, rule, source='calculation'):
        if key in cells: out[key] = (('matches' if inputs else 'ours') if ok else 'differs', source, rule)
    base = proven('price_band') and proven('lot')
    if price and lot:
        per = price * lot
        lots = {'retailmin': None, 'retailmax': int(200000 // per), 'shnimin': int(200000 // per) + 1,
                'shnimax': int(1000000 // per), 'bhnimin': int(1000000 // per) + 1}
        sme = one('lot.retailmin.lots') == 2
        if sme: lots.update(retailmin=2, retailmax=2, shnimin=3)
        else: lots['retailmin'] = 1
        for row, n in lots.items():
            want = dict(lots=n, shares=n * lot, amount=n * per)
            for col, w in want.items():
                key = f'lot.{row}.{col}'
                if key in cells: put(key, one(key) == w, base, f'{n} lots x {lot:.0f} shares x ₹{price:g}')
    for key, text in (('bidlimit.retail', 'up to 2 lakh'), ('bidlimit.snii', '2 lakh to 10 lakh'), ('bidlimit.bnii', 'above 10 lakh')):
        if key in cells:
            put(key, squash(cells[key][1]) == squash(text), True, 'SEBI application-size limits', 'fixed_limit')
    if 'max_retail' in cells:
        put('max_retail', one('max_retail') == 200000, True, 'SEBI retail limit', 'fixed_limit')
    total = one('anchor_shares')
    for key in cells:
        m = re.match(r'anchor\.([^.]+)\.(amount|pct)$', key)
        if not m: continue
        shares = one(f'anchor.{m[1]}.shares')
        if shares is None: continue
        ok_in = proven(f'anchor.{m[1]}.shares')
        if m[2] == 'amount' and price:
            unit = 1e7 if 'Cr' in cells[key][1] or one(key) < 10000 else 1
            put(key, near(one(key), shares * price / unit, 0.011 if unit > 1 else 1), ok_in and proven('price_band'), f'{shares:.0f} shares x ₹{price:g}')
        elif m[2] == 'pct' and total:
            put(key, near(one(key), shares * 100 / total, 0.011), ok_in and proven('anchor_shares'), f'{shares:.0f} of {total:.0f} anchor shares')
    listing, last = one('listing_price'), one('last_price')
    issue = price
    for key, top in (('listing_gain', listing), ('change_since_issue', last)):
        if key in cells and top and issue:
            src = 'listing_price' if key == 'listing_gain' else 'last_price'
            put(key, near(signed(cells[key][1]), (top - issue) * 100 / issue, 0.011), proven(src) and proven('price_band'), f'({top:g} - {issue:g}) / {issue:g}')
    for key in cells:
        m = re.match(r'sub\.(.+)\.times$', key)
        if not m: continue
        bid, offered = one(f'sub.{m[1]}.bid'), one(f'sub.{m[1]}.offered')
        if bid is not None and offered:
            put(key, near(one(key), bid / offered, 0.011), proven(f'sub.{m[1]}.bid') and proven(f'sub.{m[1]}.offered'), 'shares bid / shares offered')
    if price:
        band = nums(cells['price_band'][1])
        for end, x in (('floor', band[0]), ('cap', band[-1])):
            put(f'val.pricepershare.{end}', one(f'val.pricepershare.{end}') == x, proven('price_band'), 'the price band')
    return out

# ---------------------------------------------------------------- offer document: row, column and page

METRICS = {'revenue': r'revenue from operations', 'total_income': r'total (income|revenue)', 'ebitda': r'ebitda(?!\s*margin)',
           'pat': r'(restated )?(net )?profit\s*(/\s*\(?loss\)?)?\s*(after tax|for the (year|period)|for the period/ ?year)|\bpat\b(?!\s*margin)',
           'net_worth': r'net\s?worth(?!.{0,8}(%|return))', 'eps': r'(basic.{0,30}(eps|earnings per)|(eps|earnings per).{0,40}basic|- basic)',
           'ronw': r'(return on net\s?worth|\bronw\b)', 'roce': r'(return on capital employed|\broce\b)', 'roe': r'(return on equity|\broe\b)',
           'de': r'debt.{0,6}equity', 'nav': r'net asset value', 'assets': r'total assets', 'borrowings': r'total borrowings?', 'reserves': r'reserves'}
YEAR = re.compile(r'(?:march\s*31,?\s*|31(?:st)?\s+march,?\s*|fiscal\s*|fy\s*)(20\d\d|\d\d)|(20\d\d)\s*[-–]\s*(\d\d)\b|\b(20[12]\d)\b', re.I)
SHORT = re.compile(r'(september|june|december|sept?|jun|dec)\s*(?:30|31)?,?\s*(20\d\d)', re.I)
NUMBER = re.compile(r'\(?-?\d[\d,]*(?:\.\d+)?\)?%?')

def pages_of(text):
    text = re.sub(r'(?<=\d) (?=,\d{2,3}\b|\.\d)', '', text)   # filings pad digits: "7 ,716.07"
    return [p.split('\n') for p in text.split('\f')]

def periods(line):
    """Column periods named on one heading line, left to right: ['FY2026', 'Sep2025', ...]."""
    out, taken = [], []
    for m in SHORT.finditer(line):
        out.append((m.start(), m[1][:3].title() + m[2])); taken.append((m.start(), m.end()))
    for m in YEAR.finditer(line):
        if any(a <= m.start() < b or a < m.end() <= b for a, b in taken): continue
        y = m[1] or (str(int(m[2]) + 1) if m[2] else m[4])
        out.append((m.start(), 'FY' + (y if len(y) == 4 else '20' + y)))
    return [p for _, p in sorted(out)]

def table_rows(pages, metric):
    """Every printed row of a metric with a column heading above it: {period: number}, document page."""
    label = re.compile(r'^\s*(?:[\dIVXa-z]{1,4}[.)]\s*)?(?:' + METRICS[metric] + r')', re.I)
    for no, lines in enumerate(pages, 1):
        for i, line in enumerate(lines):
            m = label.search(line)
            if not m: continue
            rest = line[m.end():]
            values = [t for t in NUMBER.findall(rest) if re.search(r'\d[.,]\d|%|\d{3}', t)]
            if len(values) < 2: continue
            head = None
            for j in range(i - 1, max(-1, i - 45), -1):
                found = periods(lines[j])
                if len(found) >= 2 and len(set(found)) == len(found): head = found; break
            if re.search(r'%\s*change|variance', ' '.join(lines[max(0, i - 15):i]), re.I): continue
            if not head or len(values) != len(head): continue   # a column we could not name: skip the table
            cols = {}
            for period, token in zip(head, values):
                x = float(re.sub(r'[(),%]', '', token))
                cols[period] = -x if token.startswith('(') or token.startswith('-') else x
            yield cols, no

def on_any_row(pages, metric, x, scales):
    """True when some row of this metric prints the value at all: then our column reading may be the wrong one."""
    label = re.compile(r'^\s*(?:[\dIVXa-z]{1,4}[.)]\s*)?(?:' + METRICS[metric] + r')', re.I)
    for lines in pages:
        for line in lines:
            if label.search(line):
                for t in NUMBER.findall(line):
                    y = float(re.sub(r'[(),%]', '', t))
                    if any(near(y * k, abs(x), 0.0105) for k in scales): return True
    return False

def statement_proofs(cells, pages):
    out = {}
    wanted = collections.defaultdict(dict)
    for k, v in cells.items():
        m = re.match(r'fin\.([a-z_]+)\.(FY\d{4}|[A-Z][a-z]{2}\d{4})$', k)
        if m and m[1] in METRICS and v[0] != 'blank' and nums(v[1]): wanted[m[1]][m[2]] = (k, signed(v[1]))
    for metric, by_period in wanted.items():
        ratio = metric in ('eps', 'ronw', 'roce', 'roe', 'de', 'nav')
        best = None
        for cols, page in table_rows(pages, metric):
            for scale in ((1,) if ratio else (1, 0.01, 0.1)):   # crore on the page; lakh or million in print
                hits = {p for p, (_, x) in by_period.items() if p in cols and near(cols[p] * scale, x, 0.0105 if scale == 1 else 0.0051 + abs(x) * 1e-5)}
                if hits and (best is None or len(hits) > len(best[0])): best = (hits, cols, scale, page)
        if not best: continue
        hits, cols, scale, page = best
        for period, (key, x) in by_period.items():
            if period in hits: out[key] = ('matches', 'document', f'page {page}, {metric} row, {period} column')
            elif period in cols and not on_any_row(pages, metric, x, (1,) if ratio else (1, 0.01, 0.1)):
                out[key] = ('differs', 'document', f'page {page}, {metric} row, {period} column prints {cols[period] * scale:g}')
    return out

def peer_proofs(cells, pages):
    out = {}
    peers = collections.defaultdict(dict)
    for k, v in cells.items():
        m = re.match(r'peer\.([^.]+)\.(eps|pe|ronw|nav|pb)$', k)
        if m and v[0] != 'blank' and nums(v[1]): peers[m[1]][m[2]] = (k, signed(v[1]))
    for name, cols in peers.items():
        stem = name[:8]
        best = None
        for no, lines in enumerate(pages, 1):
            for i, line in enumerate(lines):
                if stem not in squash(line + (lines[i + 1] if i + 1 < len(lines) else '')): continue
                for row in (line, line + ' ' + ' '.join(lines[i + 1:i + 3])):
                    printed = [float(t.replace(',', '')) for t in re.findall(r'\d[\d,]*(?:\.\d+)?', row)]
                    at, found = 0, []
                    for col in ('eps', 'pe', 'ronw', 'nav'):   # the Basis for Issue Price column order
                        if col not in cols: continue
                        for j in range(at, len(printed)):
                            if near(printed[j], abs(cols[col][1]), 0.0051): found.append(col); at = j + 1; break
                    if len(found) >= 2 and (best is None or len(found) > len(best[0])): best = (found, no)
        if best:
            for col in best[0]: out[cols[col][0]] = ('matches', 'document', f'page {best[1]}, peer row, {col} column')
    return out

def anchor_proofs(cells, pages):
    out = {}
    for k, v in cells.items():
        m = re.match(r'anchor\.([^.]+)\.shares$', k)
        if not m or v[0] == 'blank' or not nums(v[1]): continue
        want, stem = int(nums(v[1])[0]), m[1][:6]
        for no, lines in enumerate(pages, 1):
            hit = False
            for i, line in enumerate(lines):
                if want in [int(t.replace(',', '')) for t in re.findall(r'\d[\d,]{2,}', line)] and stem in squash(' '.join(lines[max(0, i - 2):i + 3])):
                    out[k] = ('matches', 'document', f'anchor list page {no}, investor row'); hit = True; break
            if hit: break
    return out

LABELS = {'address': r'registered (and corporate )?office|corporate office', 'cin': r'\bcin\b|corporate identity number',
          'co_email': r'e-?mail', 'co_phone': r'tel(ephone)?\b|tel\.?\s*(no)?', 'website': r'website', 'co_name': r'compliance officer|contact person',
          'syndicate': r'syndicate member', 'subsyndicate': r'sub[- ]syndicate', 'sponsor': r'sponsor bank'}

EXCHANGE_NAMES = {'NSE': r'(?:National Stock Exchange of India(?: Limited| Ltd\.?)?|NSE)\b', 'BSE': r'(?:BSE|Bombay Stock Exchange)\b'}
DESIGNATED = r'designated stock exchange'
VERB = r'\s*(?:shall be|is|will be|means)\s+'

def designating_clause(value, text):
    """True when a sentence of this page names the value as the designated exchange. "NSE" is inside "consent",
    and benchmark-index footnotes say "where NSE is the designated stock exchange": neither designates anything."""
    name = EXCHANGE_NAMES.get(str(value).strip().upper())
    if not name: return False
    platform = r'(?:the\s+)?(?:(?:SME|EMERGE)(?:\s+Platform)?\s+of\s+(?:the\s+)?)?'
    after = DESIGNATED + r'["”\')]{0,3}(?:\s+for (?:the|this) (?:issue|offer))?' + VERB + platform + name
    if re.search(after, text, re.I): return True
    before = r'\b' + name + r'(?:\s+Limited)?(?:\s*\([^)]{0,30}\))?' + VERB + r'(?:the\s+)?["“]?' + DESIGNATED
    return any(not re.search(r'\bwhere\s+(?:the\s+)?$', text[:m.start()], re.I) for m in re.finditer(before, text, re.I))

def labelled_proofs(cells, pages):
    """Text and contact fields: the value printed beside its own label."""
    out = {}
    flat = [' '.join(' '.join(lines).split()) for lines in pages]
    for key, label in LABELS.items():
        if key not in cells or cells[key][0] == 'blank': continue
        v = str(cells[key][1])
        if key == 'co_phone': want = re.sub(r'\D', '', v)[-8:]
        elif key == 'address': want = squash(v)[:40]
        elif key == 'website': want = squash(re.sub(r'^https?://|^www\.|/$', '', v))
        else: want = squash(v)
        wants = [want]
        if key in ('syndicate', 'subsyndicate', 'sponsor'):   # a list: every whole name, not the start of the first
            wants = [squash(re.sub(r'^\s*\d+[.)]\s*', '', line)) for line in v.split('\n') if line.strip()]
        if not wants or min(map(len, wants)) < 3: continue
        plain = (lambda s: re.sub(r'\D', '', s)) if key == 'co_phone' else squash
        for no, text in enumerate(flat, 1):
            body = plain(text)
            if not all(w in body for w in wants): continue
            near_label = [plain(text[max(0, m.start() - 250):m.end() + 450]) for m in re.finditer(label, text, re.I)]
            if all(any(w in window for window in near_label) for w in wants):
                out[key] = ('matches', 'document', f'page {no}, beside its label'); break
    if 'desig_exch' in cells and cells['desig_exch'][0] != 'blank':
        for no, text in enumerate(flat, 1):
            if designating_clause(cells['desig_exch'][1], text):
                out['desig_exch'] = ('matches', 'document', f'page {no}, designating clause'); break
    return out

def clause_proofs(cells, pages, rhp_pages=()):
    """Reservation limits, offer document date, UPI time and the valuation table rows."""
    out = {}
    flat = [' '.join(' '.join(lines).split()) for lines in pages]
    words = {'qib': r'qualified institutional|qib', 'nii': r'non[- ]institutional', 'retail': r'retail|individual (investor|bidder)'}
    for cat, word in words.items():
        key = f'rsvlimit.{cat}'
        if key not in cells or cells[key][0] == 'blank' or not nums(cells[key][1]): continue
        x, more = nums(cells[key][1])[0], str(cells[key][1]).lower().startswith('at least')
        for no, text in enumerate(flat, 1):
            hit = False
            for m in re.finditer(r'not (more|less) than (\d+(?:\.\d+)?)\s*%', text, re.I):
                if float(m[2]) != x or (m[1].lower() == 'less') != more: continue
                before = [(w.start(), c) for c, pat in words.items() for w in re.finditer(pat, text[max(0, m.start() - 160):m.start()], re.I)]
                after = [(w.start(), c) for c, pat in words.items() for w in re.finditer(pat, text[m.end():m.end() + 160], re.I)]
                got = min(after)[1] if after else (max(before)[1] if before else None)
                if got == cat: out[key] = ('matches', 'document', f'page {no}, reservation clause'); hit = True; break
            if hit: break
    if 'rhp_date' in cells and day_of(cells['rhp_date'][1]) and rhp_pages:
        want = day_of(cells['rhp_date'][1])
        for no, text in rhp_pages:
            m = re.search(r'dated:?\s+(\w+ \d{1,2},? \d{4}|\d{1,2}(?:st|nd|rd|th)? \w+,? \d{4})', text, re.I)
            if not m: continue
            s = re.sub(r'(?<=\d)(st|nd|rd|th)', '', m[1])
            n = re.match(r'([A-Za-z]+) (\d{1,2}),? (\d{4})', s)
            got = day_of(f'{n[2]} {n[1]} {n[3]}' if n else s)
            if got:
                out['rhp_date'] = ('matches' if got == want else 'differs', 'document', f'RHP cover {no}, cover date {got:%d %b %Y}'); break
    if 'upi' in cells and cells['upi'][0] != 'blank' and re.search(r'17:00|5:00', str(cells['upi'][1])):
        for no, text in enumerate(flat, 1):
            if re.search(r'UPI mandate.{0,160}\b(5[.:]00 ?p\.?m|17:00)', text, re.I):
                out['upi'] = ('matches', 'document', f'page {no}, UPI mandate clause'); break
    out.update(price_and_lot_proofs(cells, flat))
    rows = {'pricepershare': r'price per (equity )?share', 'peratiofy': r'p\s*/\s*e|price[- /]+(to[- ])?earnings', 'marketcapitali': r'market cap',
            'offerforsalesh': r'offer(ed)? for sale', 'freshissueshar': r'fresh issue', 'totaloffershar': r'total (offer|issue)',
            'priceasamultip': r'(multiple|times) of (the )?face value', 'peratio': r'p\s*/\s*e'}
    for row, label in rows.items():
        keys = {end: f'val.{row}.{end}' for end in ('floor', 'cap')}
        want = {end: (nums(cells[k][1]) or [None])[0] for end, k in keys.items() if k in cells and cells[k][0] != 'blank'}
        if len(want) != 2 or not want['cap']: continue
        for no, lines in enumerate(pages, 1):
            hit = False
            for i, line in enumerate(lines):
                got = [float(t.replace(',', '')) for t in re.findall(r'\d[\d,]*(?:\.\d+)?', line)]
                if not re.search(label, ' '.join(lines[max(0, i - 2):i + 1]), re.I): continue
                at = [j for j, g in enumerate(got) if near(g, want['floor'], 0.0051)]
                if at and any(near(g, want['cap'], 0.0051) for g in got[at[0] + 1:]):
                    for k in keys.values(): out[k] = ('matches', 'document', f'page {no}, floor and cap on one row')
                    hit = True; break
            if hit: break
    return out

RUPEE = r'(?:₹|`|rs\.?|inr)\s*'
BAND = re.compile(r'price band\s*(?:of|from|is|:)?\s*' + RUPEE + r'([\d,]+(?:\.\d+)?)\s*(?:/-)?\s*(?:per (?:equity )?share\s*)?(?:to|-|–|and)\s*(?:' + RUPEE + r')?([\d,]+(?:\.\d+)?)', re.I)
FIXED = re.compile(r'(?:issue|offer) price (?:of|is)?\s*' + RUPEE + r'([\d,]+(?:\.\d+)?)\s*(?:/-)?\s*(?:\([^)]*\)\s*)?per (?:equity )?share', re.I)
LOT = re.compile(r'(?:minimum (?:bid |application )?(?:lot )?(?:of |size of )?|bid lot[^.]{0,40}?|lot size[^.]{0,30}?)([\d,]{2,7})\s*(?:\([^)]*\)\s*)?equity shares', re.I)

def price_and_lot_proofs(cells, flat):
    """The band (both ends, in one phrase) and the bid lot as the document prints them. Only a match is a proof:
    a document can also print an earlier band, so a different number here says nothing."""
    out = {}
    def shown(key):
        return nums(cells[key][1]) if key in cells and cells[key][0] != 'blank' else []
    band, lot = shown('price_band'), shown('lot')
    for no, text in enumerate(flat, 1):
        if band and 'price_band' not in out:
            found = BAND.finditer(text) if len(band) == 2 else FIXED.finditer(text)
            if any([float(g.replace(',', '')) for g in m.groups()] == band for m in found):
                out['price_band'] = ('matches', 'document', f'page {no}, price band clause')
        if lot and 'lot' not in out and any(float(m[1].replace(',', '')) == lot[0] for m in LOT.finditer(text)):
            out['lot'] = ('matches', 'document', f'page {no}, bid lot clause')
    return out

def rhp_cover(text):
    """The first two pages of the RHP itself, never of a later prospectus or an advertisement."""
    m = re.search(r'^=== RHP \S.*?===$', text, re.M)
    if not m: return []
    body = text[m.end():].split('\n=== ')[0].lstrip('\n').split('\f')[:2]
    return [(no, ' '.join(p.split())) for no, p in enumerate(body, 1)]

def document_proofs(cells, text, anchor_text):
    out = {}
    if text:
        pages = pages_of(text)
        for f in (statement_proofs, peer_proofs, labelled_proofs, anchor_proofs):
            out.update(f(cells, pages))
        out.update(clause_proofs(cells, pages, rhp_cover(text)))
    if text: out = named_pages(out, text)
    if anchor_text: out.update(anchor_proofs(cells, pages_of(anchor_text)))
    return out

def named_pages(proofs, text):
    """Several documents joined under '=== KIND ... ===' headers: 'page 7' becomes that document and its own page."""
    names, kind, own = {}, None, 0
    for no, page in enumerate(text.split('\f'), 1):
        head = re.search(r'^=== (\S+)[^\n]*===$', page, re.M)
        if head: kind, own = head[1], 0
        own += 1
        if kind: names[no] = f'{kind} page {own}'
    rename = lambda where: re.sub(r'\bpage (\d+)', lambda m: names.get(int(m[1]), m[0]), where)
    return {k: (v, source, rename(where)) for k, (v, source, where) in proofs.items()}

# ---------------------------------------------------------------- our own stored reading

def stored_values(api):
    """Every leaf of our own API answer, as number set and text blob."""
    numbers, text = set(), []
    def walk(x):
        if isinstance(x, dict): [walk(v) for v in x.values()]
        elif isinstance(x, list): [walk(v) for v in x]
        elif x is not None and not isinstance(x, bool):
            s = str(x); text.append(squash(s))
            if re.fullmatch(r'-?\d+(\.\d+)?', s): numbers.add(round(abs(float(s)), 2))
    walk(api)
    return numbers, ' '.join(text)

def matches_stored(value, stored):
    numbers, blob = stored
    n = nums(value)
    if n and not re.search(r'[A-Za-z]{4}', str(value).replace('shares', '')):
        return all(any(round(x * s, 2) in numbers for s in (1, 1e7, 1e5)) for x in n)
    return len(squash(value)) > 3 and squash(value)[:20] in blob
