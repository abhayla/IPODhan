"""Compare one IPO's page cells with Chittorgarh and the offer document text (--filings).
A value is never called wrong only because Chittorgarh differs."""
import re, gzip, os, bisect
import page_cells as E

NOTE_KEYS = {'Shares before the issue': 'shares_pre', 'Shares after the issue': 'shares_post', 'Net offer to public': 'net_offer', 'Market maker': 'mm_name',
    'Market maker shares': 'mm_shares', 'About the company': 'about', 'Competitive strengths': 'strengths', 'Reservation': 'rsv', 'Anchor investors': 'anchor',
    'Selling shareholders': 'seller', 'Earnings per share': 'fin.eps', 'Return on equity': 'fin.ronw', 'Return on capital employed': 'fin.roce',
    'Debt to equity': 'fin.de', 'Price to book': 'pb', 'Objects of the issue': 'obj', 'Promoter holding': 'hold', 'Market cap': 'mcap', 'Listing price': 'listing_price',
    'Subscription': 'sub_total', 'P/E': 'pe', 'ISIN': 'isin', 'Issue size': 'issue_size', 'Fresh issue': 'fresh', 'Offer for sale': 'ofs', 'Company website': 'website',
    'Company address': 'address', 'Promoters': 'promoters', 'Risk factors': 'risk_count', 'Anchor investor list': 'anchor', 'Employee discount': 'emp_disc',
    'Lot size': 'lot', 'Price band': 'price_band', 'Minimum investment': 'min_inv', 'UPI mandate cut-off': 'upi', 'Lead managers': 'lm', 'Registrar': 'registrar',
    'P/E ratio': 'pe', 'UPI cut-off time': 'upi', 'Promoter names': 'promoters', 'Refund date': 'refund', 'Shares credit date': 'credit',
    'Allotment date': 'allot', 'Company phone': 'phone', 'Peer companies': 'peer', 'Company financials': 'fin', 'Company contact details': 'address', 'Issue type': 'issue_type'}
DATES = {'open', 'close', 'allot', 'refund', 'credit', 'listing', 'rhp_date', 'anchor_date', 'lockin30', 'lockin90'}
PRESENCE = {'about', 'strengths', 'website', 'address'}
NAMES = re.compile(r'^(lm|registrar|mm_name|co_name|syndicate|sponsor|promoters)$|\.type$')

# A name list is one value on the page; one bad entry makes it wrong.
LIST_SECTIONS = {'syndicate': 'Syndicate members', 'subsyndicate': 'Sub-syndicate members', 'sponsor': 'Sponsor banks?',
                 'issue_banks': 'Public issue banks', 'lm': '(?:Lead Managers|Merchant bankers managing the IPO process)'}
FIRM_END = re.compile(r'\b(?:Limited|Ltd|Itd|Lid|LLP|Securities|Broking|Brokers|Consultancy|Wealth|Bank)$|\bBank of [A-Z][a-z]+$', re.I)
FIRM_FIELDS = {'syndicate', 'subsyndicate', 'sponsor', 'issue_banks', 'lm', 'registrar', 'mm_name'}
NOT_A_NAME = re.compile(
    r'\bDate:|\.\s*Date\b|\bPlace:|\[●\]|\bSd\s*/|\bNot Applicable\b|'                      # signature block, placeholder
    r'\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s*\d|'
    r'\b(?:Company Secretary|Compliance Officer|Chairman|Managing Director|Board of)\b|'           # job title
    r'\b(?:shall|application|capitali[sz]ed|herein|therein|telephone|SCSBs?|on behal[ft])\b|\d{6,}', re.I)

def junk_name(field, entry):
    """True when one entry of a name field is sentence text, a date, a job title or a cut firm name."""
    v = re.sub(r'(?<=[a-z]{2})(?=Limited\b)', ' ', ' '.join(str(entry).split()))   # "PrivateLimited" is spacing only
    if NOT_A_NAME.search(v): return True
    if field in ('syndicate', 'subsyndicate') and re.search(r'\b(?:for|the|sponsor|escrow|refund|account bank)\b', re.sub(r'\([^()]*\)?', ' ', v), re.I): return True
    if field not in FIRM_FIELDS: return False
    if re.search(r'(?:Limited|Ltd)[.,]?\s+(?!and\b)[a-z]{2,}', v): return True   # a firm name running into body text
    bare = re.sub(r'\([^()]*\)?', ' ', v).rstrip(' .,;:')
    return not FIRM_END.search(bare)

def junk_peer(name):
    """A squashed peer company name that is really a table heading."""
    return bool(re.search(r'totalincome|inlakh|incrore|revenue|particulars|nameofthe|average|highest|lowest|ebitda|patmargin|networth|profitaftertax|debtto|^ro(?:e|ce)$', name))

def list_entries(page, field):
    """Every printed line of a name list, not only the first ones."""
    m = re.search(r'\n## ' + LIST_SECTIONS[field] + r'\n((?:(?!## |Role of|Company contact|Note:)[^\n]*\n){1,80})', page + '\n')
    return [l.strip() for l in (m.group(1).split('\n') if m else []) if l.strip() and l.strip() != '1']

def note(raw):
    m = re.search(r'\n## Not shown on this page\n(.*?)(?=\n## )', raw, re.S)
    out, why = [], None
    for l in (m.group(1).split('\n') if m else []):
        l = l.strip()
        if not l: continue
        if l in ('Not announced yet', 'Not confirmed yet', 'Not applicable to this IPO', 'Not stated in the offer document'): why = l; continue
        out += [(x.strip(), why) for x in l.split(',')]
    return out

def nums(v):
    return [float(x) for x in re.findall(r'\d+(?:\.\d+)?', str(v).replace(',', '').replace('−', '-'))]

def close(a, b):
    return abs(a - b) <= max(0.0105, abs(b) * 0.0001)

def same(k, a, b):
    if k in DATES:
        x, y = E.day(a), E.day(b)
        return bool(x and y and x[-5:] == y[-5:])
    if k == 'sale_type':
        f = lambda s: ('fresh' in s.lower(), 'sale' in s.lower() or 'ofs' in s.lower())
        return f(a) == f(b)
    if k == 'issue_type': return ('fixed' in a.lower()) == ('fixed' in b.lower())
    if k == 'listing_at': return set(re.findall('nse|bse|sme', a.lower())) == set(re.findall('nse|bse|sme', b.lower()))
    if 'email' in k: return a.lower().strip() in b.lower() or b.lower().strip() in a.lower()
    if 'phone' in k:
        d = lambda s: re.sub(r'\D', '', s)
        return d(b)[-8:] in d(a) or d(a)[-8:] in d(b)
    if NAMES.search(k):
        x, y = (E.company(re.sub(r'\b(mr|mrs|ms|dr)\b\.?', '', s, flags=re.I))[:8] for s in (a, b))
        return x == y
    x, y = nums(a), nums(b)
    if k == 'anchor_amount' and x and y: return abs(x[0] - y[0]) <= 0.02
    if k == 'price_band' and x and y and len(y) == 1: return close(x[-1], y[0])
    if k.startswith('seller.') and '₹' in a and x and y: return abs(y[0] * PRICE[0] / 1e7 - x[0]) <= 0.02
    if x and y: return close(x[0], y[0]) and (len(x) < 2 or len(y) < 2 or close(x[1], y[1]) or k.startswith('peer'))
    return E.company(a) == E.company(b)

CACHE = {}
FILING_DIRS = []

def filing(slug):
    if slug in CACHE: return CACHE[slug]
    txt = None
    base = re.sub(r'-ltd$', '', slug)
    for d in FILING_DIRS:
        for name in (slug, base + '-ltd', base):
            p = f'{d}/{name}.txt.gz'
            if txt is None and os.path.exists(p): txt = gzip.open(p, 'rt', errors='replace').read()
    if txt is not None:
        flat = re.sub(r'(?<=\d),(?=\d)', '', txt)
        nums_ = sorted({float(x) for x in re.findall(r'\d+(?:\.\d+)?', flat) if len(x) < 16})
        txt = (flat.lower(), nums_, re.sub(r'[\s\-()+/]', '', flat), ' '.join(flat.lower().split()))
    CACHE[slug] = txt
    return txt

def has_num(sorted_, x, tol):
    i = bisect.bisect_left(sorted_, x - tol)
    return i < len(sorted_) and sorted_[i] <= x + tol

def printed(k, v, doc):
    if doc is None or E.blank(v) or k in DATES: return False
    flat, numbers, digits, spaced = doc
    if 'phone' in k: return re.sub(r'\D', '', v)[-8:] in digits
    n = nums(v)
    if not n or re.search(r'email|website|name|cin|isin|registrar$|^lm$|address|sponsor|syndicate', k):
        t = ' '.join(str(v).strip().lower().replace(',', '').split())
        return len(t) > 2 and t in spaced
    x = n[0]
    if x < 100 and float(x).is_integer(): return False   # small whole numbers prove nothing
    if has_num(numbers, x, 0.0001): return True
    money = k.startswith(('fin.', 'obj.')) and not k.startswith(('fin.eps', 'fin.nav', 'fin.ro', 'fin.de')) or 'Cr' in str(v)
    if money and abs(x) >= 0.5:   # crore on the page; lakh or million in the document
        return has_num(numbers, abs(x) * 100, 0.5001) or has_num(numbers, abs(x) * 10, 0.0501)
    return False

def normalise(o, c):
    for k in list(o):
        if k.startswith('lot.retail.'):
            col = k.rsplit('.', 1)[1]; parts = str(o.pop(k)).split(' to ')
            o[f'lot.retailmin.{col}'] = parts[0]
            if len(parts) > 1 or 'lot.retailmax.' + col in c: o[f'lot.retailmax.{col}'] = parts[-1]
    for k in list(c):
        if k.startswith('lot.hni'): c['lot.shni' + k[len('lot.hni'):]] = c.pop(k)
        if k.startswith('lot.bhnimax') or k.startswith('lot.retailindividual'): c.pop(k, None)
    # Chittorgarh prints the fresh issue without the market maker part
    if 'fresh' in c and c.get('mm_shares') and nums(c.get('price_band', '')):
        extra = nums(c['mm_shares'])[0] * nums(c['price_band'])[-1] / 1e7
        o_ = nums(o.get('fresh', ''))
        if o_ and abs(o_[0] - (nums(c['fresh'])[0] + extra)) < 0.05: c['fresh'] = o['fresh']
    return o, c

PRICE = [0]
def compare(slug, page, cgtxt, meta):
    o = E.ours(page); c = E.cg(cgtxt) if cgtxt else {}
    o, c = normalise(o, c)
    PRICE[0] = (nums(o.get('price_band', '')) or [0])[-1]
    doc = filing(slug)
    n = note(page)
    cells = {}
    for k, v in o.items():
        if k in PRESENCE | {'strengths', 'promoters'} and v == '': continue
        cv = c.get(k)
        if E.blank(v):
            cells[k] = ('blank', v, cv if cv and not E.blank(cv) else None)
        elif k in PRESENCE or v == 'yes' or v.startswith('about '):   # "about 2.70 crore" is rounded
            cells[k] = ('unconfirmed', v, None)   # free text: that both sites have some is not a comparison
        elif k == 'sub_total':
            cells[k] = ('unconfirmed', v, None)   # the exchange counts the market maker part, the other site leaves it out
        elif cv is not None and not E.blank(cv):
            cells[k] = ('match_cg' if same(k, v, cv) else ('differs_doc_has_ours' if printed(k, v, doc) and not printed(k, cv, doc) else 'differs'), v, cv)
        else:
            cells[k] = ('in_document' if printed(k, v, doc) else 'unconfirmed', v, None)
    for label, why in n:
        key = NOTE_KEYS.get(label)
        if not key: cells['note.' + label] = ('blank', why, None); continue
        have = [k for k in cells if (k == key or k.startswith(key + '.') or k.startswith(key + 'limit')) and cells[k][0] != 'blank']
        if have: cells['notefault.' + key] = ('wrong_rule', f'note says "{label}: {why}" but the page shows it', None)
        elif not any(k == key or k.startswith(key + '.') for k in cells):
            cv = c.get(key) or next((c[k] for k in c if k.startswith(key + '.') and not E.blank(c[k])), None)
            cells[key] = ('blank', why, cv)
    # market cap is price times the shares after the issue; the other site's figure is often built on another count
    x = cells.get('mcap'); post = nums(o.get('shares_post', '')); price = PRICE[0]
    if x and x[0].startswith('differs') and post and price and abs(nums(x[1])[0] - post[0] * price / 1e7) <= 0.02:
        cells['mcap'] = ('in_document', x[1], x[2])
    seq = [(k, E.day(o.get(k))) for k in ('open', 'close', 'allot', 'refund', 'listing')]
    if str(meta.get('open') or '')[:4].isdigit():
        yr = int(meta['open'][:4]); got = {}
        for k, d in seq:
            if d and len(d) == 5: got[k] = f"{yr + (1 if d[:2] < meta['open'][5:7] else 0)}-{d}"
        for early, late in (('open', 'close'), ('close', 'allot'), ('allot', 'refund'), ('refund', 'listing')):
            if early in got and late in got and got[late] < got[early] and got[early][5:7] != '01':
                cells['rule.date_order'] = ('wrong_rule', f'{late} date {o[late]} is before {early} date {o[early]}', None)
    # rules the two sites cannot show
    fixed = meta.get('issueType') == 'FIXED_PRICE'
    def rule(name, msg): cells['rule.' + name] = ('wrong_rule', msg, None)
    if fixed and any(k.startswith('lot.bhni') for k in o): rule('fixed_lot_table', 'S-HNI and B-HNI rows on a fixed price offer')
    if fixed and re.search(r'at upper band|\| At floor \| At cap|upper end of the price band|Price band of the|the price band of', page): rule('fixed_wording', 'price band wording on a fixed price offer')
    if fixed and any(l == 'Anchor investors' for l, _ in n): rule('fixed_anchor', 'anchor shown as not confirmed on a fixed price offer')
    pct = [nums(v)[0] for k, v in o.items() if k.startswith('anchor.') and k.endswith('.pct') and nums(v)]
    if pct and sum(pct) > 60 and '% of Issue' in page: rule('anchor_heading', f'"% of Issue" column adds to {sum(pct):.0f}%: it is the share of the anchor portion')
    for k in ('subsyndicate', 'syndicate', 'sponsor', 'issue_banks', 'lm', 'registrar', 'mm_name', 'co_name', 'promoters', 'desig_exch', 'address'):
        v = str(o.get(k, ''))
        if not v or v == 'yes': continue
        entries = (list_entries(page, k) if k in LIST_SECTIONS else []) or [v]
        if k in ('desig_exch', 'address'):
            bad = [e for e in entries if re.search(r'Date:|Company Secretary|Compliance Officer|Place:|\.\s*Date\b|\[●\]', e.replace('\n', ' '))]
        else:
            bad = [e for e in entries if junk_name(k, e)]
        if bad: rule('junk_' + k, f'{k} carries document text that is not the value: {bad[0][:90]!r}')
    bad = sorted({k.split('.')[1] for k in o if k.startswith('peer.') and junk_peer(k.split('.')[1])})
    if bad:
        rule('junk_peer_row', f'a table heading is listed as a peer company: {bad}')
        cells['peer.names'] = ('wrong_rule', ', '.join(bad)[:120], None)   # the peer list counts as one wrong value
    if 'category_codes' in o: rule('raw_codes', 'exchange codes shown as text: ' + o['category_codes'][:60])
    if o.get('co_phone') and not o.get('co_name'): cells['co_name'] = ('blank', 'name missing beside phone and email', None)
    if o.get('face') and c.get('face') and nums(o['face']) != nums(c['face']):
        cells['face'] = ('differs', o['face'], c['face'])
    if 'ind_count' in c:
        m = re.search(r'\n(\d+) IPOs? in this industry listed', page)
        if m and int(m.group(1)) != int(c['ind_count']):
            cells['ind_count'] = ('differs', m.group(1), c['ind_count'])
    absent = {k: v for k, v in c.items() if k not in o and k not in cells and not E.blank(v) and not k.startswith(('objname', 'ind_count'))}
    # the valuation table prints these share counts as rows: shown, not missing
    for key, row in (('fresh_shares', 'val.freshissueshar.cap'), ('ofs_shares', 'val.offerforsalesh.cap')):
        if row in cells: absent.pop(key, None)
    return cells, absent
