#!/usr/bin/env python3
"""Opening-day check (D183): the live page of each IPO opening within two days, against its price band advert.

    python3 opening-day-check.py [--date YYYY-MM-DD] [--slug S ...] [--work DIR]
        [--page FILE --advert FILE]        replay one IPO from saved page text and advert text

The advert is read independently of the site's own reader: pdftotext, and scripts from scraper/scripts/ocr_pages.py
(beside this file, or --ocr) when the newspaper PDF has no readable text. OCR needs rapidocr-onnxruntime and
pypdfium2 in the Python that runs this.

A line says one of: OK; DIFFERS (the advert prints a close but different figure, another name or date, or something
the page lacks: read the advert before correcting anything, OCR can drop digits); BLANK (the page shows nothing though
the advert prints it); NOT CHECKED (with the reason; a figure the advert does not print at all lands here). The last line is the count:
    OPENING_DAY ipos=N differs=N blank=N not_checked=N
"""
import argparse, datetime, difflib, html, io, json, os, re, subprocess, sys, tempfile, urllib.parse, urllib.request, zipfile

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
SITE = "https://ipodhan.com"
MONTHS = "JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER".split()
REGIONAL = re.compile(r"jansatta|hindi|navshakti|marathi|gujarati|sandesh|loksatta|navakal|mumbai.?lakshadeep", re.I)
ENGLISH = re.compile(r"express|standard|mint|english|times", re.I)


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

    def crores(self):
        """Every printed number read as a rupee crore amount: as crore, lakh or million."""
        return [n / scale for n, crore in self.numbers for scale in ((1,) if crore else (10, 100))]

    def size_crores(self):
        """The crore readings printed beside the words for the offer's size: only these can be a near miss."""
        near = " ".join(self.text[max(0, m.start() - 100):m.end() + 400] for m in
                        re.finditer(r"FRESH ?ISSUE|OFFER ?FOR ?SALE|(?:ISSUE|OFFER) ?SIZE", self.text))
        return Advert(near).crores() if near and near != self.text else []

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
        """(day, month) pairs printed shortly after a label."""
        out = set()
        for m in re.finditer(label, self.tight):
            window = self.tight[m.end():m.end() + 70]
            for month_number, month in enumerate(MONTHS, 1):
                out |= {(int(d), month_number) for d in re.findall(month + r"(\d{1,2})(?!\d)", window)}
                out |= {(int(d), month_number) for d in re.findall(r"(?<!\d)(\d{1,2})(?:ST|ND|RD|TH)?" + month, window)}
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

    def figure(field, value, candidates, shown, exact=0.0, close=None, within=0.02):
        """OK on an exact match; DIFFERS on a near miss among `close`, which is what a wrong value looks like."""
        if any(abs(c - value) <= exact + 1e-9 for c in candidates):
            add(field, True, shown)
            return
        near = sorted({round(c, 2) for c in (candidates if close is None else close)
                       if value and abs(c - value) <= abs(value) * within},
                      key=lambda c: abs(c - value))
        if near:
            add(field, False, shown, "advert prints " + ", ".join(f"{c:g}" for c in near[:3]))
        else:
            unchecked(field, shown, "the advert does not print this figure")

    def value(field, label, printed=None):
        """The page line under a label; records BLANK or NOT CHECKED itself and returns None then."""
        shown = after(lines, label)
        if shown is None:
            unchecked(field, None, "not found on the page")
        elif blank.search(shown):
            if printed is None or re.search(printed, a.tight):
                out.append((field, "BLANK", shown, "the advert may print it"))
            else:
                unchecked(field, shown, "the advert does not print it either")
        else:
            return shown
        return None

    band = value("price band", "Price band")
    if band:
        n = [x.replace(",", "") for x in re.findall(r"₹\s*([\d,]+)", band)]
        add("price band", len(n) == 2 and re.search(rf"(?<!\d){n[0]}(\.00)?TO[^0-9]{{0,4}}{n[1]}(?!\d)", a.tight), band)
    lot = value("lot size", "Lot size")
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
    for field, prefix, label in (("open date", "Opens", r"(?<!AND)OPENSON"), ("close date", "Closes", r"(?<!AND)CLOSESON"),
                                 ("allotment date", "Allotment", r"BASISOFALLOTMENT"), ("refund date", "Refunds", r"REFUNDS"),
                                 ("credit date", "Shares credited", r"CREDITOF"),
                                 ("listing date", "Listing", r"COMMENCEMENTOFTRADING")):
        m = re.search(rf"^{prefix} \w{{3}} (\d{{1,2}}) (\w{{3}})", joined, re.M)
        if not m:
            unchecked(field, None, "no date on the page")
            continue
        month = next((i for i, name in enumerate(MONTHS, 1) if name.startswith(m[2].upper())), 0)
        printed = a.dates_after(label)
        if not printed:
            unchecked(field, f"{m[1]} {m[2]}", "no date found beside its label in the advert")
        else:
            add(field, (int(m[1]), month) in printed, f"{m[1]} {m[2]}",
                "advert prints " + ", ".join(f"{d} {MONTHS[mo - 1].title()[:3]}" for d, mo in sorted(printed)))

    amounts = {}
    for field, label in (("fresh issue", "Fresh issue"), ("offer for sale", "Offer for sale"), ("issue size", "Issue size")):
        shown = value(field, label)
        m = shown and re.fullmatch(r"₹\s*([\d,.]+) Cr", shown)
        if not m:
            if shown:
                unchecked(field, shown, "not a crore amount")
            continue
        v = amounts[field] = float(m[1].replace(",", ""))
        crores = a.crores()
        parts = [amounts.get(k) for k in ("fresh issue", "offer for sale")]
        if field == "issue size" and None not in parts and abs(sum(parts) - v) < 0.011 \
                and all(any(abs(c - p) <= 0.005 + 1e-9 for c in crores) for p in parts):
            add(field, True, shown)  # the advert prints both parts, and they add up
        else:
            figure(field, v, crores, shown, exact=0.005, close=a.size_crores(), within=0.005)

    reservation = re.search(r"\nIssue reservation\n(.*?)\nIPO lot size(?:\n|$)", joined, re.S)
    reservation = reservation[1] if reservation else ""
    for field, row, word in (("QIB share", r"Qualified Institutional Buyers \(QIB\)", "QIB"),
                             ("NII share", r"Non-Institutional Investors \(NII\)", "NON-?INSTITUTIONAL"),
                             ("retail share", r"Retail Individual Investors \(RII\)", "RETAIL")):
        m = re.search(row + r"[^\n%]*?([\d.]+)%", reservation)
        printed = {float(x) for x in re.findall(word + r"[A-Z()]{0,40}(?:PORTION|CATEGORY):?(?:[A-Z]{0,20})?NOT(?:MORE|LESS)THAN(\d+(?:\.\d+)?)%", a.tight)}
        if not m:
            unchecked(field, None, "no percentage on the page")
        elif not printed:
            unchecked(field, m[1] + "%", "category share not found in the advert")
        else:
            add(field, float(m[1]) in printed, m[1] + "%", f"advert prints {sorted(printed)}")
    if "EMPLOYEERESERVATIONPORTION" in a.tight:
        add("employee reservation", re.search(r"employee", reservation, re.I), "listed" if re.search(r"employee", reservation, re.I) else "not listed",
            "the advert has an employee reservation portion")

    ratios = set()
    for pattern in (r"Price-to-Earnings \(P/E\)[^\n]*\n([^\n]*x[^\n]*)", r"\nP/E ratio, FY\d{4}[^\n]*?((?:[\d.]+x\*?\s*)+)",
                    r"is priced at ([\d.]+x) earnings"):
        for found in re.findall(pattern, joined):
            ratios |= set(re.findall(r"(\d+(?:\.\d+)?)x", found))
    if not ratios:
        unchecked("P/E", None, "no P/E on the page")
    for r in sorted(ratios, key=float):
        figure("P/E", float(r), a.printed(), r + "x")

    registrar = value("registrar", "Registrar to the issue")
    registrar = registrar and re.sub(r"^M/s\.? *| · SEBI reg.*$", "", registrar)
    if registrar:
        add("registrar", a.name(registrar), registrar)
    managers = re.search(r"\nMerchant bankers managing the IPO process\n(.*?)\n\d+ Lead Managers? appointed", joined, re.S)
    names = [x for x in (managers[1].split("\n") if managers else []) if not re.fullmatch(r"\d+|Track record.*", x)]
    if not names:
        unchecked("lead managers", None, "none on the page")
    for name in names:
        add("lead manager", a.name(name), name)

    for field, label in (("holding before the issue", r"Promoter and Promoter Group , Pre Issue|Promoter Holding , Pre Issue"),
                         ("holding after the issue", r"Promoter Holding , Post Issue \(expected\)")):
        shown = value(field, label, printed=r"POST-?(OFFER|ISSUE)SHAREHOLDING")
        m = shown and re.match(r"([\d.]+) ?%", shown)
        if m:
            # an advert is full of percentages, so a close one proves nothing about this one
            figure(field, float(m[1]), a.printed(), shown, close=[])
    value("market cap", "Market cap", printed=r"MARKETCAPITALI[SZ]ATION")
    return out


def opening(today):
    body = json.loads(fetch(f"{SITE}/api/ipos?limit=100"))
    rows = body.get("data", body) if isinstance(body, dict) else body
    rows = rows if isinstance(rows, list) else rows.get("ipos") or rows.get("items") or []
    days = {(today + datetime.timedelta(days=n)).isoformat() for n in range(3)}
    return [r["slug"] for r in rows if str(r.get("openDate") or "")[:10] in days and not r.get("postponedAt")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date")
    ap.add_argument("--slug", action="append")
    ap.add_argument("--page")
    ap.add_argument("--advert")
    ap.add_argument("--work")
    ap.add_argument("--ocr", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "ocr_pages.py"))
    args = ap.parse_args()
    today = datetime.date.fromisoformat(args.date) if args.date else datetime.datetime.now(IST).date()
    if not os.path.exists(args.ocr):
        args.ocr = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "scraper", "scripts", "ocr_pages.py")
    work_root = args.work or tempfile.mkdtemp(prefix="opening-day-")
    slugs = args.slug or (["replay"] if args.page else opening(today))
    totals = {"DIFFERS": 0, "BLANK": 0, "NOT CHECKED": 0, "OK": 0}
    print(f"Opening-day check {datetime.datetime.now(IST):%d %b %Y %H:%M IST}; bidding opens {today} to two days on: {len(slugs)} IPOs")
    for slug in slugs:
        print(f"\n== {slug}")
        try:
            if args.page:
                with open(args.page, encoding="utf-8") as f:
                    page = f.read()
                with open(args.advert, encoding="utf-8") as f:
                    text, how = f.read(), args.advert
            else:
                work = os.path.join(work_root, slug)
                os.makedirs(work, exist_ok=True)
                api = json.loads(fetch(f"{SITE}/api/ipos/{slug}"))
                page = page_text(fetch(f"{SITE}/ipos/{slug}").decode("utf-8", "replace"))
                text, how = advert_text((api.get("data", api)).get("documents") or [], work, args.ocr)
                with open(os.path.join(work, "page.txt"), "w", encoding="utf-8") as f:
                    f.write(page)
                if text:
                    with open(os.path.join(work, "advert.txt"), "w", encoding="utf-8") as f:
                        f.write(text)
            if not text:
                totals["NOT CHECKED"] += 1
                print(f"NOT CHECKED  the whole page: {how}")
                continue
            print(f"advert read from {how}")
            results = check(page, text)
        except Exception as e:  # one IPO's failure is reported, never skipped silently
            totals["NOT CHECKED"] += 1
            print(f"NOT CHECKED  the whole page: {type(e).__name__}: {e}")
            continue
        for field, status, shown, note in results:
            totals[status] += 1
            if status != "OK":
                print(f"{status:12} {field}: page shows {shown}" + (f" ({note})" if note else ""))
        print("OK: " + ", ".join(dict.fromkeys(f for f, s, _, _ in results if s == "OK")))
    print(f"\nOPENING_DAY ipos={len(slugs)} differs={totals['DIFFERS']} blank={totals['BLANK']} "
          f"not_checked={totals['NOT CHECKED']}")
    print(f"page and advert text kept in {work_root}")


if __name__ == "__main__":
    main()
