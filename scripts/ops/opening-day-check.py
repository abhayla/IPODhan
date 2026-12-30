#!/usr/bin/env python3
"""Opening-day check (D183): the live page of each IPO opening within two days, against its price band advert.

    python3 opening-day-check.py [--date YYYY-MM-DD] [--slug S ...] [--work DIR] [--out FILE] [--base URL]
        [--page FILE --advert FILE]        replay one IPO from saved page text and advert text

The advert is read independently of the site's own reader: pdftotext, and scripts from scraper/scripts/ocr_pages.py
(beside this file, or --ocr) when the newspaper PDF has no readable text. OCR needs rapidocr-onnxruntime and
pypdfium2 in the Python that runs this.

An amount or a P/E is compared only with the figure the advert prints for it: the fresh issue, offer for sale or total
row of the offer table (or the '(the "Fresh Issue")' definition), and the P/E at the lower or upper end of the price
band; a date only with the first date after its own label.

--out writes the run record: every field of every IPO with its status, and why an advert was not read.
The nightly page check runs this (page-completeness.yml) and turns DIFFERS, BLANK and unread adverts into tracker rows.

A line says one of: OK; DIFFERS (the advert prints another figure for that label, another name or date, or something
the page lacks: read the advert before correcting anything, OCR can drop digits); BLANK (the page shows nothing though
the advert prints it); NOT CHECKED (with the reason; a figure whose label is not found lands here). The last line is the count:
    OPENING_DAY ipos=N differs=N blank=N not_checked=N
"""
import argparse, datetime, difflib, html, io, json, os, re, subprocess, sys, tempfile, urllib.parse, urllib.request, zipfile

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
SITE = "https://ipodhan.com"
MONTHS = "JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER".split()
REGIONAL = re.compile(r"jansatta|hindi|navshakti|marathi|gujarati|sandesh|loksatta|navakal|mumbai.?lakshadeep", re.I)
ENGLISH = re.compile(r"express|standard|mint|english|times", re.I)
# the next timetable entry: a date printed after it belongs to it, not to the label before
NEXT_LABEL = re.compile(r"OPENSON|CLOSESON|OPENINGDATE|CLOSINGDATE|BASISOFALLOTMENT|REFUNDS|CREDITOF|COMMENCEMENT")
AMOUNT_LABELS = {"fresh issue": r"FRESH ?ISSUE", "offer for sale": r"OFFER ?FOR ?SALE",
                 "issue size": r"TOTAL ?(?:OFFER|ISSUE)(?: ?SIZE)?"}
DEFINED_AS = {"fresh issue": r"FRESH ?ISSUE", "offer for sale": r"OFFER ?FOR ?SALE", "issue size": r"(?:OFFER|ISSUE)"}
UNITS = {"CRORE": 1, "LAKH": 100, "LAC": 100, "MILLION": 10}  # printed units in one crore
UNIT = r"(CRORE|LAKH|LAC|MILLION)S?"
# Indian or western digit grouping; OCR that moved a comma has usually lost a digit too
GROUPED = re.compile(r"\d+|\d{1,3}(,\d{3})+|\d{1,2}(,\d\d)*,\d{3}")
ENDS = {"FLOORPRICE": "floor", "LOWEREND": "floor", "CAPPRICE": "cap", "UPPEREND": "cap"}
END = "|".join(ENDS)
# a price is also quoted as "N times the face value" or "N times the weighted average cost": neither is a P/E
NOT_PE = r"(?!(?:OF{0,2})?THE(?:FACE|WEIGHTED|WACA))"


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (status-check)", "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return r.read()


def page_text(source):
    s = re.sub(r"<(script|style)\b.*?</\1>", "", source, flags=re.S)
    s = re.sub(r"<br\s*/?>|</(tr|div|p|li|h\d|dt|dd|table|section)>", "\n", s)
    s = html.unescape(re.sub(r"<[^>]+>", " ", s))
    return "\n".join(x for x in (re.sub(r"\s+", " ", line).strip() for line in s.split("\n")) if x)


def usable(text):
    return "PRICEBAND" in re.sub(r"\s+", "", text).upper()


def pdfs_of(url):
    """(name, bytes) of every PDF behind a document link; a '#member=' link names one file of a zip."""
    base, _, member = url.partition("#member=")
    data = fetch(base)
    if data[:2] != b"PK":
        return [(base.rsplit("/", 1)[-1], data)]
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = [n for n in z.namelist() if n.lower().endswith(".pdf")]
        wanted = urllib.parse.unquote(member)
        return [(n, z.read(n)) for n in names if not wanted or n == wanted] or [(n, z.read(n)) for n in names]


def advert_text(documents, work, ocr_script):
    """(text, how it was read) of the English price band advert, or (None, why not)."""
    links = [d["url"] for d in documents if d.get("isActive", True)
             and d.get("type") in ("PRICE_BAND_AD", "RATIOS_BASIS_ISSUE_PRICE")]
    if not links:
        return None, "no price band advert among the IPO's documents"
    found, problems = {}, []
    for url in links:
        try:
            for name, data in pdfs_of(url):
                short = name.rsplit("/", 1)[-1]
                if not REGIONAL.search(short):
                    found.setdefault(short, data)
        except Exception as e:  # one bad link must not hide the others
            problems.append(f"{url.rsplit('/', 1)[-1]}: {e}")
    ordered = sorted(found, key=lambda n: (not ENGLISH.search(n), -len(found[n])))
    paths = []
    for i, name in enumerate(ordered[:4]):
        path = os.path.join(work, f"advert-{i}.pdf")
        with open(path, "wb") as f:
            f.write(found[name])
        paths.append((name, path))
        run = subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True, text=True, errors="replace")
        if usable(run.stdout):
            return run.stdout, f"text of {name}"
    for name, path in paths[:2]:
        if not os.path.exists(ocr_script):
            problems.append("no OCR script")
            break
        run = subprocess.run([sys.executable, ocr_script, path, "--dpi", "220"], capture_output=True, text=True,
                             timeout=900, errors="replace")
        try:
            text = "\n".join(p.get("text") or "" for p in json.loads(run.stdout)["pages"])
        except (ValueError, KeyError, TypeError):
            problems.append(f"OCR failed on {name}: {(run.stderr or run.stdout).strip()[-200:]}")
            continue
        if usable(text):
            return text, f"OCR of {name}"
        problems.append(f"OCR of {name} shows no price band")
    return None, "; ".join(problems) or "the advert has no readable text"


class Advert:
    def __init__(self, text):
        joined = re.sub(r"(?<=\d) ?([.,]) ?(?=\d)", r"\1", text)
        self.text = joined.upper()
        self.tight = re.sub(r"\s+", "", self.text)
        self.numbers = [(float(m[1].replace(",", "")), m[2]) for m in
                        re.finditer(r"(?<![\d.])(\d[\d,]*(?:\.\d+)?)(\s*CRORE)?", self.text)
                        if "," in m[1] or "." in m[1] or m[2]]

    def amounts(self, field):
        """Rupee crore figures the advert prints for this label: its row of the offer table, or the sum it defines."""
        out = []
        for m in re.finditer(AMOUNT_LABELS[field] + r"(?: ?SIZE)?(?![A-Z])([^A-Z]{0,90})", self.text):
            row = re.findall(r"(?<![\d,.])\d[\d,]*\.\d{2}(?![\d.])", m[1])
            units = re.findall(UNIT, self.text[max(0, m.start() - 400):m.start()])
            # floor then cap: the page shows the figure at the cap price; a row read with one figure proves neither
            if len(row) >= 2 and units:
                out.append(float(row[-1].replace(",", "")) / UNITS[units[-1]])
        definition = (r"(\d[\d,]*(?:\.\d+)?) ?" + UNIT + r"[^()]{0,40}\( ?(?:THE ?)?[\"'\u201c]? ?" + DEFINED_AS[field]
                      + r"[\"'\u201d]? ?\)")
        out += [float(n.replace(",", "")) / UNITS[unit] for n, unit in re.findall(definition, self.text)]
        return out

    def pe(self):
        """{'floor': {..}, 'cap': {..}}: the P/E printed for each end of the price band."""
        out, text = {"floor": set(), "cap": set()}, self.tight
        both = (rf"(UPPER|LOWER)END(?:OFTHEPRICEBAND)?AND(?:THE)?(?:UPPER|LOWER)END[^\d]{{0,30}}?IS"
                rf"(\d+(?:\.\d+)?)TIMESAND(\d+(?:\.\d+)?)TIMES{NOT_PE}")
        single = (rf"({END})((?:(?!TIMES|{END}).){{0,80}}?)(?:IS|ASHIGHAS)(\d+(?:\.\d+)?)TIMES{NOT_PE}")

        def about_earnings(m):
            return re.search(r"PRICE(?:TO|/|-)?(?:TO)?EARNING|P/E", text[max(0, m.start() - 500):m.end() + 500])

        for m in re.finditer(both, text):
            if about_earnings(m):
                first, second = ("cap", "floor") if m[1] == "UPPER" else ("floor", "cap")
                out[first].add(float(m[2]))
                out[second].add(float(m[3]))
        text_left = re.sub(both, lambda m: "#" * len(m[0]), text)  # its second half would read as the wrong end
        for m in re.finditer(single, text_left):
            if about_earnings(m):
                out[ENDS[m[1]]].add(float(m[3]))
        return out

    def share_counts(self, pattern):
        """Whole numbers of equity shares printed in this wording (the pattern's one group)."""
        return {int(n.replace(",", "")) for n in re.findall(pattern, self.tight) if GROUPED.fullmatch(n)}

    def issue_prices(self):
        """The single price a fixed price advert prints."""
        label = r"(?:(?:ISSUE|OFFER)PRICE(?:OF|IS)?|PRICEOF)[^0-9\[\]]{0,4}(\d+(?:\.\d+)?)(?![\d,])"
        return {float(n) for n in re.findall(label + r"(?!TIMES)", self.tight)}

    def printed(self):
        return [n for n, _ in self.numbers]

    def name(self, name):
        core = re.sub(r"\b(PRIVATE|PVT|LIMITED|LTD)\b\.?", "", name.upper())
        core = re.sub(r"[^A-Z0-9]", "", core)
        letters = re.sub(r"[^A-Z0-9]", "", self.tight)
        if not core or core in letters:
            return bool(core)
        # OCR swaps a letter or two ("REGLSTRY"), so a 9 in 10 match beside the same first letters counts
        return any(difflib.SequenceMatcher(None, core, letters[m.start():m.start() + len(core)], autojunk=False).ratio() >= 0.9
                   for m in re.finditer(re.escape(core[:6]), letters))

    def dates_after(self, label):
        """(day, month) of the first date printed after each occurrence of a label."""
        out = set()
        for m in re.finditer(label, self.tight):
            if "ANCHOR" in self.tight[max(0, m.start() - 25):m.start()]:
                continue  # the anchor investors' day, not the public's
            window = self.tight[m.end():m.end() + 70]
            next_label = NEXT_LABEL.search(window)
            window = window[:next_label.start()] if next_label else window
            found = [(hit.start(), int(hit[1]), month_number)
                     for month_number, month in enumerate(MONTHS, 1)
                     for pattern in (month + r"(\d{1,2})(?!\d)", r"(?<!\d)(\d{1,2})(?:ST|ND|RD|TH)?" + month)
                     for hit in re.finditer(pattern, window)]
            if found:
                out.add(min(found)[1:])
        return out


def after(lines, label, offset=1):
    for i, line in enumerate(lines):
        if re.fullmatch(label, line) and i + offset < len(lines):
            return lines[i + offset]
    return None


def check(page, advert_source):
    """[(field, status, what the page shows, note)] for one IPO."""
    lines, a, out = page.split("\n"), Advert(advert_source), []
    joined = "\n".join(lines)
    blank = re.compile(r"not (confirmed|printed|announced)|not available", re.I)

    def add(field, ok, shown, note=""):
        out.append((field, "OK" if ok else "DIFFERS", shown, "" if ok else note or "not found in the advert"))

    def unchecked(field, shown, why):
        out.append((field, "NOT CHECKED", shown or "-", why))

    def labelled(field, value, candidates, shown):
        """OK or DIFFERS against the figures printed for this label alone; NOT CHECKED when none was found."""
        if not candidates:
            unchecked(field, shown, "no figure found beside its label in the advert")
        else:
            add(field, any(abs(c - value) <= 0.005 + 1e-9 for c in candidates), shown,
                "advert prints " + ", ".join(f"{c:g}" for c in sorted({round(c, 2) for c in candidates})[:3]))

    def missing(field, printed, why):
        """The site leaves out the row of a value it does not have: a blank when the advert prints it."""
        if printed:
            out.append((field, "BLANK", "-", "the advert prints it and the page does not show it"))
        else:
            unchecked(field, None, why)

    def value(field, label, printed=None, stated=False):
        """The page line under a label; records BLANK or NOT CHECKED itself and returns None then.
        printed: whether the advert prints the value (None: cannot tell); stated: it surely does when True."""
        shown = after(lines, label)
        if shown is None:
            missing(field, stated or printed, "not found on the page")
        elif blank.search(shown):
            if printed is None or printed:
                out.append((field, "BLANK", shown, "the advert may print it"))
            else:
                unchecked(field, shown, "the advert does not print it either")
        else:
            return shown
        return None

    def says(pattern):
        return bool(re.search(pattern, a.tight))

    fixed = after(lines, "Price band") is None and after(lines, "Issue price") is not None
    single = value("issue price", "Issue price") if fixed else None
    if single:
        n = re.search(r"₹\s*([\d,]+(?:\.\d+)?)", single)
        if n:
            labelled("issue price", float(n[1].replace(",", "")), sorted(a.issue_prices()), single)
        else:
            unchecked("issue price", single, "not a rupee price")
    band = None if fixed else value("price band", "Price band", stated=says(r"PRICEBAND[^0-9]{0,15}\d+TO"))
    if band:
        n = [x.replace(",", "") for x in re.findall(r"₹\s*([\d,]+)", band)]
        add("price band", len(n) == 2 and re.search(rf"(?<!\d){n[0]}(\.00)?TO[^0-9]{{0,4}}{n[1]}(?!\d)", a.tight), band)
    lot = value("lot size", "Lot size", stated=says(r"(?:MINIMUMOF|MULTIPLESOF)[\d,]*\dEQUITY"))
    if lot and re.match(r"[\d,]+", lot):
        n = re.match(r"[\d,]+", lot)[0]
        printed = {x.replace(",", "") for x in re.findall(r"(?:MINIMUMOF|MULTIPLESOF)([\d,]+\d)EQUITY", a.tight)}
        if re.search(rf"(?<![\d,]){n}EQUITY", a.tight):
            add("lot size", True, lot)
        elif printed:
            add("lot size", n.replace(",", "") in printed, lot, "advert prints " + ", ".join(sorted(printed)))
        else:
            unchecked("lot size", lot, "no lot size read from the advert")

    # "Opens Mon 28 Dec" lines of the timetable
    for field, prefix, label in (("open date", "Opens", r"(?:BID|OFFER|ISSUE)OPENSON"), ("close date", "Closes", r"(?:BID|OFFER|ISSUE)CLOSESON"),
                                 ("allotment date", "Allotment", r"BASISOFALLOTMENT"), ("refund date", "Refunds", r"REFUNDS"),
                                 ("credit date", "Shares credited", r"CREDITOF"),
                                 ("listing date", "Listing", r"COMMENCEMENTOFTRADING")):
        m = re.search(rf"^{prefix} \w{{3}} (\d{{1,2}}) (\w{{3}})", joined, re.M)
        printed = a.dates_after(label)
        if not m:
            missing(field, printed, "no date on the page")
            continue
        month = next((i for i, name in enumerate(MONTHS, 1) if name.startswith(m[2].upper())), 0)
        if not printed:
            unchecked(field, f"{m[1]} {m[2]}", "no date found beside its label in the advert")
        else:
            add(field, (int(m[1]), month) in printed, f"{m[1]} {m[2]}",
                "advert prints " + ", ".join(f"{d} {MONTHS[mo - 1].title()[:3]}" for d, mo in sorted(printed)))

    for field, label in (("fresh issue", "Fresh issue"), ("offer for sale", "Offer for sale"), ("issue size", "Issue size")):
        printed = a.amounts(field)
        if field == "issue size" and not printed:
            # no total row: the whole issue is its one part, or the sum of the two
            if re.search(r"NOFRESHISSUE", a.tight):
                printed = a.amounts("offer for sale")
            elif re.search(r"NOOFFERFORSALE|ENTIRE(?:ISSUE|OFFER)CONSTITUTESFRESHISSUE", a.tight):
                printed = a.amounts("fresh issue")
            else:
                fresh, sale = a.amounts("fresh issue"), a.amounts("offer for sale")
                printed = [f + o for f in fresh for o in sale]
        # one part read alone is never the figure to compare with, but it does show that the advert prints an issue size
        stated = bool(printed) or (field == "issue size" and bool(a.amounts("fresh issue") or a.amounts("offer for sale")))
        shown = value(field, label, printed=True if stated else None, stated=stated)
        m = shown and re.fullmatch(r"₹\s*([\d,.]+) Cr", shown)
        if not m:
            if shown:
                unchecked(field, shown, "not a crore amount")
            continue
        labelled(field, float(m[1].replace(",", "")), printed, shown)

    def counted(field, count, printed, shown):
        if not printed:
            unchecked(field, shown, "no share count found beside its label in the advert")
        else:
            add(field, count in printed, shown, "advert prints " + ", ".join(str(n) for n in sorted(printed)[:3]))

    in_shares = r"INITIALPUBLIC(?:OFFER|ISSUE|OFFERING)O?F(?:UPTO)?([\d,]*\d)EQUITYSHARES"
    issue_shares = a.share_counts(in_shares)
    line = after(lines, "Issue size in shares")
    m = line and re.match(r"([\d,]+) shares", line)
    if m:
        counted("issue size in shares", int(m[1].replace(",", "")), issue_shares, line)
    elif issue_shares:
        out.append(("issue size in shares", "BLANK", line or "-", "the advert prints it"))
    selling = re.search(r"(?:^|\n)Who is selling shares\n(.*?)\n(?:From |Objects of the Issue)", joined, re.S)
    for name, count in re.findall(r"^(.+?)(?: (?:Promoter group|Promoter|Investor|Corporate|Individual|Other))? ([\d,]+) shares$",
                                  selling[1] if selling else "", re.M):
        who = re.escape(re.sub(r"\s+", "", name.upper()))
        printed = a.share_counts(who + r"[A-Z()\"'“”]{0,60}?(?:UPTO)?([\d,]*\d)EQUITYSHARES")
        printed |= a.share_counts(r"OFFERFORSALEOF(?:UPTO)?([\d,]*\d)EQUITYSHARES(?:(?!OFFERFORSALE).){0,160}?BY" + who)
        counted("selling shareholder", int(count.replace(",", "")), printed, f"{name} {count}")

    reservation = re.search(r"\nIssue reservation\n(.*?)\nIPO lot size(?:\n|$)", joined, re.S)
    reservation = reservation[1] if reservation else ""
    for field, row, word in (("QIB share", r"Qualified Institutional Buyers \(QIB\)", "QIB"),
                             ("NII share", r"Non-Institutional Investors \(NII\)", "NON-?INSTITUTIONAL"),
                             ("retail share", r"(?<![\w-])(?:Retail )?Individual Investors(?: \(RII\))?", "(?:RETAIL|INDIVIDUAL)")):
        limit = re.search(r"^" + row + r" (?:At least|Up to|Not (?:more|less) than) ([\d.]+) ?%", reservation, re.M | re.I)
        actual = re.search(r"^" + row + r"\n(?:[^\n%]*\n)?([\d.]+) ?%", reservation, re.M) or \
            re.search(r"^" + row + r" ([\d.]+) ?%", reservation, re.M)
        m = limit or actual
        printed = {(way, float(x)) for way, x in re.findall(
            word + r"[A-Z()]{0,40}(?:PORTION|CATEGORY):?(?:[A-Z]{0,20})?NOT(MORE|LESS)THAN(\d+(?:\.\d+)?)%", a.tight)}
        if not m:
            missing(field, printed, "no percentage on the page")
            continue
        share, shown = float(m[1]), m[1] + "%"
        note = "advert prints " + ", ".join(f"not {way.lower()} than {x:g}%" for way, x in sorted(printed))
        if not printed:
            unchecked(field, shown, "category share not found in the advert")
        elif limit:
            add(field, share in {x for _, x in printed}, shown, note)
        elif all(share <= x + 0.01 if way == "MORE" else share >= x - 0.01 for way, x in printed):
            add(field, True, shown)
        elif "EMPLOYEERESERVATIONPORTION" in a.tight and share < max(x for _, x in printed):
            unchecked(field, shown, "a share of the whole issue, the advert's limit is of the issue less the employee portion")
        else:
            add(field, False, shown, note)
    if "EMPLOYEERESERVATIONPORTION" in a.tight:
        add("employee reservation", re.search(r"employee", reservation, re.I), "listed" if re.search(r"employee", reservation, re.I) else "not listed",
            "the advert has an employee reservation portion")

    ratios = {}  # (page figure, the ends of the price band it may be for), in page order
    for pattern, lone in ((r"Price-to-Earnings \(P/E\)[^\n]*\n([^\n]*x[^\n]*)", ("floor", "cap")),
                          (r"\nP/E ratio, FY\d{4}[^\n]*?((?:[\d.]+x\*?\s*)+)", ("floor", "cap")),
                          (r"is priced at ([\d.]+x) earnings", ("cap",))):
        for found in re.findall(pattern, joined):
            shown = re.findall(r"(\d+(?:\.\d+)?)x", found)
            # two figures side by side are floor then cap, as the page prints the price band
            for i, r in enumerate(shown):
                ratios[r, (("floor", "cap")[i],) if len(shown) == 2 else lone] = None
    by_end = a.pe()
    if not ratios:
        missing("P/E", by_end["floor"] | by_end["cap"], "no P/E on the page")
    for r, ends in ratios:
        labelled("P/E", float(r), sorted(set().union(*(by_end[e] for e in ends))), r + "x")

    registrar = value("registrar", "Registrar to the issue", stated=says(r"REGISTRARTOTHE(?:OFFER|ISSUE)"))
    registrar = registrar and re.sub(r"^M/s\.? *| · SEBI reg.*$", "", registrar)
    if registrar:
        add("registrar", a.name(registrar), registrar)
    managers = re.search(r"\nMerchant bankers managing the IPO process\n(.*?)\n\d+ Lead Managers? appointed", joined, re.S)
    names = [x for x in (managers[1].split("\n") if managers else []) if not re.fullmatch(r"\d+|Track record.*", x)]
    if not names:
        missing("lead managers", says(r"LEADMANAGER"), "none on the page")
    for name in names:
        add("lead manager", a.name(name), name)

    for field, label in (("holding before the issue", r"Promoter and Promoter Group , Pre Issue|Promoter Holding , Pre Issue"),
                         ("holding after the issue", r"Promoter Holding , Post Issue \(expected\)")):
        # a promoter row with a share count and a percentage under the post-issue table, not its heading alone
        table = bool(re.search(r"POST-? ?(?:OFFER|ISSUE):? ?SHARE ?HOLDING[\s\S]{0,1500}?PROMOTER[\s\S]{0,400}?\d,\d{3} ?\d{1,2}\.\d{2}", a.text))
        shown = value(field, label, printed=table)
        m = shown and re.match(r"([\d.]+) ?%", shown)
        if m:
            # an advert is full of percentages, so a different one proves nothing about this one
            if any(abs(n - float(m[1])) <= 1e-9 for n in a.printed()):
                add(field, True, shown)
            else:
                unchecked(field, shown, "the advert does not print this figure")
    at = [m.end() for m in re.finditer(r"MARKETCAPITALI[SZ]ATION", a.tight)]
    cap = value("market cap", "Market cap", printed=bool(at))
    m = cap and re.match(r"₹\s*([\d,.]+) Cr", cap)
    if cap:
        near = {float(n.replace(",", "")) for i in at for n in re.findall(r"\d[\d,]*\.\d+", a.tight[i:i + 200])}
        # the advert prints it in crore, lakh or million; only a match proves anything
        if m and any(abs(n / unit - float(m[1].replace(",", ""))) <= 0.01 for n in near for unit in set(UNITS.values())):
            add("market cap", True, cap)
        else:
            unchecked("market cap", cap, "no market cap figure matched beside its label in the advert")
    return out


def opening(today, site):
    rows, page = [], 1
    while True:
        # the list is in the order rows were created, so an IPO opening soon can be on any page of it
        body = json.loads(fetch(f"{site}/api/ipos?limit=100&page={page}"))
        data = body["data"]
        rows += data if isinstance(data, list) else data.get("ipos") or data.get("items") or []
        meta = body.get("meta") or body.get("pagination") or (data.get("pagination") if isinstance(data, dict) else None) or {}
        if not meta.get("hasMore"):
            break
        page += 1
    if not rows:
        raise SystemExit(f"the IPO list of {site} is empty: nothing was checked")
    days = {(today + datetime.timedelta(days=n)).isoformat() for n in range(3)}
    return [r["slug"] for r in rows if str(r.get("openDate") or "")[:10] in days and not r.get("postponedAt")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date")
    ap.add_argument("--slug", action="append")
    ap.add_argument("--page")
    ap.add_argument("--advert")
    ap.add_argument("--work")
    ap.add_argument("--out")
    ap.add_argument("--base", default=SITE)
    ap.add_argument("--ocr", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "ocr_pages.py"))
    args = ap.parse_args()
    today = datetime.date.fromisoformat(args.date) if args.date else datetime.datetime.now(IST).date()
    if not os.path.exists(args.ocr):
        args.ocr = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "scraper", "scripts", "ocr_pages.py")
    work_root = args.work or tempfile.mkdtemp(prefix="opening-day-")
    slugs = args.slug or (["replay"] if args.page else opening(today, args.base))
    record = []
    totals = {"DIFFERS": 0, "BLANK": 0, "NOT CHECKED": 0, "OK": 0}

    def save(complete):
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                json.dump({"date": today.isoformat(), "complete": complete, "ipos": record,
                           "counts": {"differs": totals["DIFFERS"], "blank": totals["BLANK"], "notChecked": totals["NOT CHECKED"]}}, f, indent=1)

    save(False)
    print(f"Opening-day check {datetime.datetime.now(IST):%d %b %Y %H:%M IST}; bidding opens {today} to two days on: {len(slugs)} IPOs")
    for slug in slugs:
        save(False)
        print(f"\n== {slug}")
        entry = {"slug": slug, "advert": None, "unread": None, "fields": []}
        record.append(entry)
        try:
            if args.page:
                with open(args.page, encoding="utf-8") as f:
                    page = f.read()
                with open(args.advert, encoding="utf-8") as f:
                    text, how = f.read(), args.advert
            else:
                work = os.path.join(work_root, slug)
                os.makedirs(work, exist_ok=True)
                api = json.loads(fetch(f"{args.base}/api/ipos/{slug}"))
                page = page_text(fetch(f"{args.base}/ipos/{slug}").decode("utf-8", "replace"))
                text, how = advert_text((api.get("data", api)).get("documents") or [], work, args.ocr)
                with open(os.path.join(work, "page.txt"), "w", encoding="utf-8") as f:
                    f.write(page)
                if text:
                    with open(os.path.join(work, "advert.txt"), "w", encoding="utf-8") as f:
                        f.write(text)
            if not text:
                totals["NOT CHECKED"] += 1
                print(f"NOT CHECKED  the whole page: {how}")
                entry["unread"] = how
                continue
            print(f"advert read from {how}")
            entry["advert"] = how
            results = check(page, text)
        except Exception as e:  # one IPO's failure is reported, never skipped silently
            totals["NOT CHECKED"] += 1
            entry["unread"] = f"{type(e).__name__}: {e}"
            print(f"NOT CHECKED  the whole page: {entry['unread']}")
            continue
        entry["fields"] = [{"field": f, "status": s, "shown": shown, "note": note if s != "OK" else ""}
                           for f, s, shown, note in results]
        for field, status, shown, note in results:
            totals[status] += 1
            if status != "OK":
                print(f"{status:12} {field}: page shows {shown}" + (f" ({note})" if note else ""))
        print("OK: " + ", ".join(dict.fromkeys(f for f, s, _, _ in results if s == "OK")))
    print(f"\nOPENING_DAY ipos={len(slugs)} differs={totals['DIFFERS']} blank={totals['BLANK']} "
          f"not_checked={totals['NOT CHECKED']}")
    print(f"page and advert text kept in {work_root}")
    save(True)


if __name__ == "__main__":
    main()
