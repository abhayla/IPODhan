"""One cell per printed value: a page's text (pageText in page-completeness.mjs) into {cell key: value}.
Ours and Chittorgarh's are read into the same keys so page_compare.py can compare them."""
import re, html

BLANK = re.compile(r'^(₹\s*)?(\[\.?●?\]\s*(cr)?|not (yet )?(available|announced|declared|confirmed|printed|stated|applicable).*|date awaited|awaited|to be (declared|announced)|n/?a|tba|tbd|unknown|[-–—]+)?$', re.I)
MON = {m: i for i, m in enumerate('jan feb mar apr may jun jul aug sep oct nov dec'.split(), 1)}

def blank(v):
    return v is None or bool(BLANK.match(html.unescape(str(v)).strip()))

def clean(s):
    return html.unescape(s).replace('\xa0', ' ')

def body(t, start, end):
    m = re.search(start, t)
    t = t[m.start():] if m else t
    m = re.search(end, t)
    return t[:m.start()] if m else t

def section(t, head, stop=r'\n## '):
    m = re.search(head, t)
    if not m: return ''
    rest = t[m.end():]
    e = re.search(stop, rest)
    return rest[:e.start()] if e else rest

def tables(t):
    """[(line index, header cells, rows)] for pipe tables."""
    L = [l.strip() for l in t.split('\n')]
    out, i = [], 0
    while i < len(L):
        if '|' in L[i]:
            block, j = [], i
            while j < len(L) and '|' in L[j]:
                block.append([c.strip() for c in L[j].rstrip('|').split('|')]); j += 1
            out.append((i, block[0], block[1:])); i = j
        else: i += 1
    return out

def after(t, label):
    m = re.search(r'(?:^|\n)[ \t]*' + label + r'[ \t]*\n[ \t]*([^\n]*)', t, re.I)
    return m.group(1).strip() if m else None

def day(s, year=None):
    if not s: return None
    m = re.search(r'(\d{1,2})[ -]?([A-Z][a-z]{2})[a-z]*[ ,-]*(\d{4})?', s) or None
    n = re.search(r'([A-Z][a-z]{2})[a-z]* (\d{1,2}),? (\d{4})', s)
    if n and n.group(1).lower() in MON: return f'{n.group(3)}-{MON[n.group(1).lower()]:02d}-{int(n.group(2)):02d}'
    if m and m.group(2).lower() in MON:
        y = m.group(3) or year
        return f'{y}-{MON[m.group(2).lower()]:02d}-{int(m.group(1)):02d}' if y else f'{MON[m.group(2).lower()]:02d}-{int(m.group(1)):02d}'
    return None

CAT = [('qib ex', r'qib.*ex'), ('anchor', r'anchor'), ('bnii', r'b[- ]?nii|b-hni|above ?₹? ?10'), ('snii', r's[- ]?nii|s-hni'),
       ('qib', r'qib|qualified'), ('nii', r'\bnii\b|non.?institutional|^hni|other than retail'), ('retail', r'retail|\brii\b|individual'),
       ('employee', r'employee'), ('shareholder', r'shareholder'), ('mm', r'market maker'), ('total', r'total')]
def cat(name):
    n = name.lower().replace('−', '').strip()
    return next((k for k, r in CAT if re.search(r, n)), None)

def period(s):
    s = s.strip()
    m = re.fullmatch(r'FY ?(\d{2}|\d{4})', s)
    if m: return 'FY20' + m.group(1)[-2:]
    m = re.fullmatch(r'(\d+M) (\w{3}) (\d{4})', s)
    if m: return f'{m.group(2)}{m.group(3)}'
    m = re.fullmatch(r'(?:(\d{1,2}) )?([A-Z][a-z]{2})[a-z]* (?:(\d{1,2}), )?(\d{4})', s)
    if m:
        d, mon, yr = m.group(1) or m.group(3), m.group(2), m.group(4)
        return 'FY' + yr if mon == 'Mar' else mon + yr
    return None

METRIC = [('revenue', r'^revenue'), ('total_income', r'^total income'), ('ebitda_margin', r'ebitda margin'), ('pat_margin', r'pat margin'),
          ('ebitda', r'^ebitda'), ('pat', r'^profit after tax'), ('net_worth', r'^net worth'), ('eps', r'eps'),
          ('roce', r'capital employed|^roce'), ('ronw', r'return on net|^ronw'), ('roe', r'^roe|return on equity'), ('de', r'debt.*equity'),
          ('nav', r'net asset value|^nav'), ('assets', r'^(total )?assets'), ('borrowings', r'borrowing'), ('reserves', r'^reserves')]
def metric(s):
    return next((k for k, r in METRIC if re.search(r, s.strip(), re.I)), None)

def company(n):
    n = re.sub(r'[^a-z0-9 ]', ' ', clean(n).lower().replace('&', ' and '))
    n = re.sub(r'\b(limited|ltd|the|pvt|private)\b', ' ', n)
    return ''.join(n.split())[:18]

def period_tables(t, out):
    for _, head, rows in tables(t):
        cols = [period(h) for h in head]
        if sum(c is not None for c in cols) < 2 and not (cols.count(None) == len(cols) - 1 and re.match(r'(KPI|Period Ended|.*Metric)', head[0])):
            continue
        for r in rows:
            k = metric(r[0]) if r else None
            if not k: continue
            for i in range(1, min(len(cols), len(r))):
                if cols[i]: out.setdefault(f'fin.{k}.{cols[i]}', r[i])

def ours(raw):
    o = {}
    t = clean(body(raw, r'\n## Summary', r'\n## Quick Links'))
    ci = body(t, r'\n## IPO details', r'\n## IPO timetable')
    for key, label in [('price_band', '(?:Price band|Issue price)'), ('lot', 'Lot size'), ('min_inv', 'Minimum investment'), ('issue_size', 'Issue size'),
                       ('mcap', 'Market cap'), ('face', 'Face value'), ('sale_type', 'Sale type'), ('issue_type', 'Issue type'), ('emp_disc', 'Employee discount'),
                       ('listing_at', 'Listing at'), ('fresh', 'Fresh issue'), ('ofs', 'Offer for sale'), ('issue_shares', 'Issue size in shares'),
                       ('shares_pre', 'Shares before the issue'), ('shares_post', 'Shares after the issue'), ('net_offer', 'Net offer to public'),
                       ('mm_name', 'Market maker'), ('mm_shares', 'Market maker shares')]:
        v = after(ci, label)
        if v is not None: o[key] = v
    m = re.search(r'\nMarket Maker(?=[A-Z])([^\n]+)', t)
    if m: o['mm_name'] = m.group(1).strip()
    tt = body(t, r'\n## IPO timetable', r'\nAll dates are tentative')
    yr = (re.search(r'Updated \d+ \w+ (\d{4})', t) or re.search(r' (20\d\d)', t))
    for key, label in [('open', 'Opens'), ('close', 'Closes'), ('allot', 'Allotment'), ('refund', 'Refunds'), ('credit', 'Shares credited'), ('listing', 'Listing')]:
        m = re.search(r'\n' + label + r'((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w+|[^\n]*)', tt)
        if m: o[key] = m.group(1)
    for key, label in [('fresh_shares', 'Fresh issue shares'), ('ofs_shares', 'Offer for sale shares'), ('symbol', 'Stock Symbol'),
                       ('listing_close', 'Listing Day Close'), ('listing_gain', 'Listing Gain/Loss'), ('change_since_issue', 'Change since issue'),
                       ('day_range', 'Day range'), ('since_listing', 'Since listing')]:
        v = after(t, label)
        if v is not None and '|' not in v: o[key] = v
    m = re.search(r'\nWeighted average RoNW \(3 years\)\n([^\n]+)', t)
    if m: o['wa_ronw'] = m.group(1).strip()
    for key, label in [('val.eps.post', 'EPS'), ('val.pe.post', 'P/E')]:
        m = re.search(r'\n' + label + r' after the issue[^\n]*\n([^\n]+)', t)
        if m: o[key] = m.group(1).strip()
    ohlc = section(t, r'\nListing-Day Trading \(OHLC\)\n', r'\nNote:|\n## ')
    for lab in ('Open', 'High', 'Low', 'Close'):
        v = after('\n' + ohlc, lab)
        if v: o['listing_day.' + lab.lower()] = v
    for key, label in [('rhp_date', 'RHP filed'), ('upi', 'UPI mandate cut-off'), ('listing_price', 'Listing Price'), ('last_price', 'Last price')]:
        v = after(t, label)
        if v is not None: o[key] = v
    s = section(t, r'\n## Business Model\n'); o['about'] = s.strip()[:60] if s.strip() else ''
    s = section(t, r'\n## (?:Company|Competitive) strengths\n'); o['strengths'] = 'yes' if len(s.strip()) > 60 else ''
    for col, word in (('pre', 'Pre'), ('post', 'Post')):
        v = after(t, r'Promoter(?: Holding| and Promoter Group), ' + word + r' Issue(?: \(expected\))?')
        if v and re.match(r'[\d.]+%', v): o[f'hold.promoter.{col}'] = v
    for _, head, rows in tables(t):
        h = ' | '.join(head)
        if h.startswith('Category | Reservation %') or h.startswith('Category | Limit'):
            for r in rows:
                c = cat(r[0])
                if not c or len(r) < 2: continue
                o[f'rsv.{c}.pct' if 'Reservation %' in h else f'rsvlimit.{c}'] = r[1]
                if 'Shares Offered' in h:
                    if len(r) > 2: o[f'rsv.{c}.shares'] = r[2]
                    if len(r) > 3 and c not in ('qib', 'total', 'anchor'): o[f'rsv.{c}.allottees'] = r[3]
        elif h.startswith('Category | Bid size'):
            for r in rows: o[f'bidlimit.{cat(r[0]) or r[0]}'] = r[1]
        elif h.startswith('Application | Lots'):
            for r in rows:
                k = re.sub(r'[^a-z]', '', r[0].lower().replace('individual investor', 'retail'))
                for i, col in ((1, 'lots'), (2, 'shares'), (3, 'amount')):
                    if len(r) > i: o.setdefault(f'lot.{k}.{col}', r[i])
        elif h.startswith('Category | Times'):
            for r in rows:
                for i, col in ((1, 'times'), (2, 'offered'), (3, 'bid')):
                    if len(r) > i: o[f'sub.{cat(r[0]) or r[0]}.{col}'] = r[i]
        elif h.startswith('Seller |'):
            for r in rows:
                if len(r) > 2: o[f'seller.{company(r[0])}.shares'] = r[2]; o[f'seller.{company(r[0])}.type'] = r[1]
        elif h.startswith('S.No | Description'):
            for r in rows:
                if len(r) > 2 and r[0].isdigit(): o[f'obj.{r[0]}.amount'] = r[2]
        elif h.startswith('Holder | Before'):
            for r in rows:
                k = 'promoter' if r[0].lower().startswith('promoter') else 'public'
                o[f'hold.{k}.pre'] = r[1]
                if len(r) > 2: o[f'hold.{k}.post'] = r[2]
        elif h.strip().startswith('| At floor'):
            for r in rows:
                k = re.sub(r'[^a-z]', '', r[0].lower())[:14]
                if len(r) > 2: o[f'val.{k}.floor'] = r[1]; o[f'val.{k}.cap'] = r[2]
        elif h.startswith('Name | Shares held'):
            for r in rows:
                if len(r) > 2: o[f'prom.{company(r[0])}.held'] = r[1]; o[f'prom.{company(r[0])}.cost'] = r[2]
        elif h.startswith('Period | Weighted'):
            for n, r in enumerate(rows):
                if len(r) > 2: o[f'wacc.{n}.cost'] = r[1]; o[f'wacc.{n}.multiple'] = r[2]
        elif h.startswith('Investor Name'):
            for r in rows:
                if len(r) > 4:
                    k = company(r[0])
                    for i, col in ((1, 'type'), (2, 'shares'), (3, 'amount'), (4, 'pct')): o[f'anchor.{k}.{col}'] = r[i]
    # reservation rows put the category name (and a description line) above the cells
    r = section(t, r'\nIssue reservation\n', r'\n## Bid limits|\nIPO lot size')
    for m in re.finditer(r'\n([^|\n]+)\n(?:[^|\n]+\n)?\s*\|\s*([\d.]+%)\s*\|\s*([\d,]+|Not confirmed yet|—)\s*\|([^|\n]*)\|', r):
        c = cat(m.group(1))
        if not c: continue
        o[f'rsv.{c}.pct'], o[f'rsv.{c}.shares'] = m.group(2), m.group(3)
        if c not in ('qib', 'total', 'anchor'): o[f'rsv.{c}.allottees'] = m.group(4).strip()
    a = section(t, r'\nAnchor investors\n', r'\n## ')
    for lab, k in [('Anchor Bid Date', 'anchor_date'), ('Shares Offered', 'anchor_shares'), ('Anchor Portion', 'anchor_amount'),
                   ('50% Lock-in Expires', 'lockin30'), ('Remaining 50% Lock-in Expires', 'lockin90')]:
        v = after(a, lab)
        if v: o[k] = v
    # peers and same-industry rows span lines (name, then cells)
    p = section(t, r'\n## Listed peers\n', r'\n## ')
    for m in re.finditer(r'\n([^|\n]+)\n\s*\|([^\n]*)\|', p):
        c = [x.strip() for x in m.group(2).split('|')]
        for i, col in enumerate(('pe', 'eps', 'ronw', 'nav', 'pb')):
            if len(c) > i: o[f'peer.{company(m.group(1))}.{col}'] = c[i]
    ind = section(t, r'\n## Recently listed in [^\n]*\n')
    for _, head, rows in tables(ind):
        for r in rows:
            if head[:2] == ['Company', 'Size'] and len(r) > 5:
                for i, col in ((1, 'size'), (2, 'price'), (3, 'pe'), (4, 'dayone'), (5, 'now')): o[f'ind.{company(r[0])}.{col}'] = r[i]
    period_tables(t, o)
    for label, key in [(r'Return on Net Worth \(RoNW\)', 'kpi_ronw'), (r'Price-to-Earnings \(P/E\)', 'pe'), (r'Price to book', 'pb'), (r'Return on Equity[^\n]*', 'kpi_roe')]:
        m = re.search(r'\n(?:' + label + r')[^\n]*\n\s*([^\n]+)', body(t, r'\nKey Performance Indicators', r'\nReported on|\nShareholding|$'))
        if m: o[key] = m.group(1).strip()
    m = re.search(r'\nPromoters\n(?:Total shares held[^\n]*\n)?([^\n|]+)\n', t)
    name = m.group(1).strip() if m else ''
    o['promoters'] = name if name and not re.match(r'(Note:|Pre-IPO|Name\b)', name) else ('yes' if re.search(r'Name \| Shares held', t) else '')
    for key, pat in [('registrar', r'\n## Registrar to the issue\n\s*([^\n·]+)'), ('reg_sebi', r'SEBI reg\. no\. (\S+)'),
                     ('lm', r'\n(?:Merchant bankers managing the IPO process|Lead Managers)\n(?:1\n)?([^\n#]+)'),
                     ('syndicate', r'\n## Syndicate members\n([^\n]+)'), ('subsyndicate', r'\n## Sub-syndicate members\n((?:[^\n#]+\n){1,4})'),
                     ('sponsor', r'\n## Sponsor banks?\n([^\n]+)'), ('issue_banks', r'\n## Public issue banks\n([^\n]+)'),
                     ('cin', r'Corporate Identity Number \(CIN\)\n([^\n]+)'), ('isin', r'ISIN:\s*(\S+)'), ('tick', r'Tick Size\s*([^\n]+)'),
                     ('timings', r'Market Timings\s*([^\n]+)'), ('desig_exch', r'Designated exchange for the basis of allotment\n([^\n]+)'),
                     ('pre_ipo_placement', r'Pre-IPO placement\n([^\n]+)'), ('risk_count', r'## Risk Factors \((\d+)\)'),
                     ('max_retail', r'Max Retail Subscription\s*([^\n]+)'), ('category_codes', r'Category Details\s*([^\n]+)')]:
        m = re.search(pat, t)
        if m: o[key] = m.group(1).strip()
    rc = section(t, r'\n## Registrar contact\n')
    for key, lab in (('reg_phone', 'Phone'), ('reg_email', 'Email')):
        m = re.search(lab + r': ([^\n]+)', rc)
        if m: o[key] = m.group(1)
    office = body(t, r'\n## Registered Office', r'\n## Compliance Officer')
    for key, lab in (('address', 'Address'), ('website', 'Website'), ('phone', 'Phone'), ('email', 'Email')):
        v = after(office, lab)
        if v: o[key] = v
    co = section(t, r'\n## Compliance Officer\n')
    for key, lab in (('co_name', 'Name'), ('co_phone', 'Phone'), ('co_email', 'Email')):
        v = after('\n' + co, lab)
        if v: o[key] = v
    m = re.search(r'\nSubscription by category\n|\n## Subscription by category\n\s*([\d,.]+x)', t)
    if m and m.group(1): o['sub_total'] = m.group(1)
    return o

def cg(raw):
    o = {}
    t = clean(body(raw, r'\n## [^\n]* IPO\n', r'\n## (IPO FAQs|IPO Message Board)|\n Quick Links'))
    flat = t
    def grab(key, pat):
        m = re.search(pat, flat)
        if m: o[key] = m.group(1).strip()
    grab('price_band', r'(?:Price Band|Issue Price) ?(₹[^\n]*?)(?: per share|\n)')
    grab('lot', r'Lot Size ?([\d,]+) Shares')
    grab('min_inv', r'Min\. Investment ?(₹[\d,]+?)(?=\d lots?| lots?|\n)')
    grab('issue_size', r'Issue Size ?(₹[\d,.]+ Cr)')
    grab('issue_shares', r'Issue Size ?₹[^\n]*?Cr\s*([\d,]+) shares')
    grab('mcap', r'Market Cap ?(₹[\d,.]+ Cr)')
    grab('face', r'Face Value\n\s*(₹[\d.]+)')
    grab('sale_type', r'Sale Type\n\s*([^\n]+)')
    grab('issue_type', r'Issue Type\n\s*([^\n]+)')
    grab('listing_at', r'Listing At\n\s*([^\n]+)')
    grab('emp_disc', r'Employee Discount ?(₹[\d.]+)')
    grab('mm_shares', r'Reserved for Market Maker\n\s*([\d,]+) shares')
    grab('mm_name', r'Reserved for Market Maker\n[^\n]*\)([^\n]+)')
    grab('fresh', r'Fresh Issue[^\n]*\n[^\n]*?agg\. up to (₹[\d,.]+ Cr)')
    grab('fresh_shares', r'Fresh Issue[^\n]*\n\s*([\d,]+) shares')
    grab('ofs', r'Offer for Sale[^\n]*\n[^\n]*?agg\. up to (₹[\d,.]+ Cr)')
    grab('ofs_shares', r'Offer for Sale[^\n]*\n\s*([\d,]+) shares')
    grab('net_offer', r'Net Offered to Public\n\s*([\d,]+) shares')
    grab('shares_pre', r'Share Holding Pre Issue\n\s*([\d,]+)')
    grab('shares_post', r'Share Holding Post Issue\n\s*([\d,]+)')
    for key, pat in [('open', r'IPO Opens ?([^\n]+)'), ('close', r'IPO Closes ?([^\n]+)'), ('allot', r'\nAllotment ?((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),[^\n]+)'),
                     ('refund', r'Refunds ?((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),[^\n]+)'), ('credit', r'Shares Credited ?((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),[^\n]+)'),
                     ('listing', r'\nListingT? ?(?:\(tentative\))?((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),[^\n]+)')]:
        grab(key, pat)
    if re.search(r'\n## About ', t): o['about'] = 'yes'
    if re.search(r'\n(Competitive )?Strengths\n', t): o['strengths'] = 'yes'
    for _, head, rows in tables(t):
        pass
    rsv = section(t, r'\n## Issue Reservation\n')
    for m in re.finditer(r'\n\s*([^|\n]*(?:QIB|NII|HNI|Retail|Employee|Shareholder|Market Maker|Anchor|Individual|Total)[^|\n]*?)\s*\|\s*\n?\s*([\d,]{3,})\s*\|\s*(?:([\d.]+%)\s*\|)?', rsv):
        c = cat(m.group(1))
        if c:
            o.setdefault(f'rsv.{c}.shares', m.group(2))
            if m.group(3): o.setdefault(f'rsv.{c}.pct', m.group(3))
    lot = section(t, r'\n## IPO Lot Size\n')
    for m in re.finditer(r'\n\s*((?:Retail|Individual|S-HNI|B-HNI|HNI|sNII|bNII|Employee|Shareholder)[^|\n]*?)\s*\|\s*\n?\s*([\d,]+)\s*\|\s*\n?\s*([\d,]+)\s*\|\s*\n?\s*(₹[\d,]+)', lot):
        k = m.group(1).lower().replace('individual investors (ind)', 'retail').replace('individual investor', 'retail')
        k = re.sub(r'[^a-z]', '', k)
        for col, v in zip(('lots', 'shares', 'amount'), m.groups()[1:]): o.setdefault(f'lot.{k}.{col}', v)
    period_tables(t, o)
    val = section(t, r'\n## IPO Valuation\n')
    for m in re.finditer(r'\n(EPS|P/E)[^|\n]*\|\s*(-?[\d.]*)\s*\|\s*(-?[\d.]*)', val):
        k = 'eps' if m.group(1) == 'EPS' else 'pe'
        o[f'val.{k}.pre'], o[f'val.{k}.post'] = m.group(2), m.group(3)
    for lab, k in [(r'P/E \(x\)', 'pe'), (r'P/B \(x\)', 'pb'), (r'EPS \(₹\)', 'eps')]:
        m = re.search(r'\n' + lab + r'\s*\|\s*(-?[\d.]*)\s*\|\s*(-?[\d.]*)', t)
        if m: o[f'val.{k}.pre'], o[f'val.{k}.post'] = m.group(1), m.group(2)
    sh = section(t, r'\n## Shareholding Structure\n')
    for lab, k in [('Promoter and Promoter Group', 'promoter'), ('Public', 'public')]:
        m = re.search(lab + r'\s*\|\s*([\d.]*%?)\s*\|\s*([\d.]*%?)', sh)
        if m: o[f'hold.{k}.pre'], o[f'hold.{k}.post'] = m.group(1), m.group(2)
    obj = section(t, r'\n## IPO Objects of the Issue\n')
    for m in re.finditer(r'\n\s*(\d+)\s*\|\s*\n?\s*([^|\n]+?)\s*\|\s*\n?\s*([\d,.]*)\s*\|', obj):
        o[f'obj.{m.group(1)}.amount'] = m.group(3); o[f'objname.{m.group(1)}'] = m.group(2)
    sel = section(t, r'\n## Offer For Sale - Selling Shareholders\n')
    for m in re.finditer(r'\n\s*([^|\n]+?)\s*\|\s*\n?\s*([A-Za-z][^|\n]*?)\s*\|\s*\n?\s*([\d,]+)\s*\|', sel):
        if m.group(1) != 'Total': o[f'seller.{company(m.group(1))}.shares'] = m.group(3); o[f'seller.{company(m.group(1))}.type'] = m.group(2)
    m = re.search(r'\nCompany Promoters: ([^\n]+)', t)
    if m: o['promoters'] = m.group(1)
    reg = section(t, r'\n## IPO Registrar\n')
    lines = [l.strip() for l in reg.split('\n') if l.strip()]
    if lines:
        o['registrar'] = lines[0]
        for l in lines[1:4]:
            if '@' in l: o['reg_email'] = l
            elif re.match(r'[+\d(]', l): o['reg_phone'] = l
    lm = section(t, r'\n## IPO Lead Manager(?:\(s\))?\n')
    if lm.strip(): o['lm'] = lm.strip().split('\n')[0]
    con = section(t, r'\n## Contact Details\n')
    for l in (x.strip() for x in con.split('\n')):
        if '@' in l: o.setdefault('email', l)
        elif re.fullmatch(r'[+\d][\d\s/()+-]{7,}', l): o.setdefault('phone', l)
    lines = [l.strip() for l in con.split('\n') if l.strip()]
    if lines: o['address'] = ' '.join(x for x in lines[1:6] if '@' not in x and x != 'Visit Website')[:120]; o['website'] = 'yes' if 'Visit Website' in con else ''
    grab('isin', r'ISIN\s*\|?\s*(IN[A-Z0-9]{10})')
    a = section(t, r'\n## IPO Anchor Investors\n')
    for lab, k in [('Bid Date', 'anchor_date'), ('Shares Offered', 'anchor_shares'), (r'Anchor Portion \(₹ Cr\.\)', 'anchor_amount'),
                   (r'Anchor lock-in period end date for 50% shares[^|]*', 'lockin30'), (r'Anchor lock-in period end date for remaining shares[^|]*', 'lockin90')]:
        m = re.search(lab + r'\s*\|\s*([^|\n]+)', a)
        if m: o[k] = m.group(1).strip()
    sub = section(t, r'\n## [^\n]*Subscription (?:Status|Details)[^\n]*\n', r'\n## ')
    m = re.search(r'subscribed ([\d,.]+) times', t)
    if m: o['sub_total'] = m.group(1)
    for _, head, rows in tables(t):
        if head and head[0] == 'Company' and 'Issue Size' in head:
            for r in rows:
                if len(r) > 8:
                    k = company(r[0])
                    for i, col in ((2, 'size'), (3, 'price'), (4, 'pe'), (6, 'dayone'), (8, 'now')): o[f'ind.{k}.{col}'] = r[i]
    m = re.search(r'(\d+) [^\n]*IPOs opened in the year up to', t)
    if m: o['ind_count'] = m.group(1)
    return o
