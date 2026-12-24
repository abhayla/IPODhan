"""Document reading PR 3b: offer_text_facts.py on real pages of the Appl Containers RHP."""
import copy
import json
import pathlib

import offer_text_facts as o

_FIXTURE = pathlib.Path(__file__).parents[1] / "tests/fixtures/extractor/appl-containers-ltd-rhp-offer-text-pages.json"
_PAGES = json.loads(_FIXTURE.read_text(encoding="utf-8"))


def _read(reader, pages=_PAGES):
    by_index = {p["index"]: p["lines"] for p in pages}
    return reader([(p["index"], p["text"]) for p in pages], lambda i: by_index.get(i, []))


def test_a_closing_page_reference_is_not_part_of_about():
    # Watrana Rentals RHP, page 160.
    text = ("We hold certification under ISO 9001:2015, ISO 45001:2018, and ISO 14001:2015. For details regarding the "
            "issuing authorities and validity of these certifications, see “Our History and Certain Corporate Matters "
            "– Our Certificates and Accreditations” on the beginning of page 186 of this Red Herring Prospectus.")
    assert o.without_closing_reference(text) == "We hold certification under ISO 9001:2015, ISO 45001:2018, and ISO 14001:2015."
    atomberg = "We are a deep-tech company. See “Industry Overview – Deep-tech engineering platforms” on page 217."
    assert o.without_closing_reference(atomberg) == "We are a deep-tech company."
    for mid in ("For a description of our business, see “Our Business” on page 100.", "Also see “Our Business” on page 100.",
                "Please see “Our Business” on page 100."):
        assert o.without_closing_reference("We make steel. " + mid) in ("We make steel.", "We make steel. " + mid), mid
        assert o.without_closing_reference(mid) == mid
    assert o.without_closing_reference("We make steel. For a list of plants, see “Plants” on page 100.") == (
        "We make steel. For a list of plants, see “Plants” on page 100.")
    kept = "We serve clients in India. For details see page 2. We also export."
    assert o.without_closing_reference(kept) == kept


def test_about_is_the_overview_paragraph_with_its_page():
    answer = _read(o.read_about)
    assert answer["value"].startswith("We are a manufacturing company with a primary focus on container manufacturing")
    assert answer["value"].endswith(".") and answer["page"] == 251 and answer["quote"] == answer["value"]


def test_strengths_are_each_heading_and_first_sentence():
    items = _read(o.read_strengths)["items"]
    assert len(items) >= 4
    assert items[0]["text"] == ("Experienced promoters and professional management with domain knowledge. "
                                "We are led by experienced Promoters in the fabrication and manufacturing industry.")
    assert all(i["quote"] == i["text"] and i["page"] >= 259 for i in items)


def test_a_strengths_list_whose_end_is_not_found_is_not_published():
    cut = [p for p in _PAGES if p["index"] <= 259]
    assert _read(o.read_strengths, cut)["items"] == []


def test_every_selling_shareholder_with_their_shares():
    answer = _read(o.read_selling_shareholders)
    assert answer["state"] == "TABLE" and len(answer["items"]) == 8
    first = answer["items"][0]
    assert (first["name"], first["holderType"], first["sharesOffered"]) == ("Hasmukhbhai Meghjibhai Viradiya", "PROMOTER", 522500)


def _cover_with(old, new):
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    for line in pages[0]["lines"]:
        for word in line["words"]:
            if word["text"] == old:
                word["text"] = new
    return pages


def test_one_unreadable_seller_row_refuses_the_whole_table():
    answer = _read(o.read_selling_shareholders, _cover_with("5,22,500", "5,22,5OO"))
    assert answer["items"] == []


def test_a_top_ten_only_cover_is_refused():
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    lines = pages[0]["lines"]
    n = next(i for i, l in enumerate(lines) if "DETAILS OF" in o._text(l).upper() and "SALE" in o._text(l).upper())
    lines[n]["words"] += [{"text": t, "x0": 500 + k, "x1": 501 + k, "bold": True} for k, t in enumerate(["TOP", "TEN"])]
    answer = _read(o.read_selling_shareholders, pages)
    assert answer["items"] == [] and answer["reason"] == "cover_lists_only_top_sellers"


def test_a_table_headed_top_ten_selling_shareholders_is_refused():
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    lines = pages[0]["lines"]
    n = next(i for i, l in enumerate(lines) if "DETAILS OF" in o._text(l).upper() and "SALE" in o._text(l).upper())
    head = {"words": [{"text": t, "x0": 200 + 9 * k, "x1": 208 + 9 * k, "bold": True}
                      for k, t in enumerate(["TOP", "TEN", "SELLING", "SHAREHOLDERS"])], "top": 0, "bottom": 1}
    lines.insert(n + 1, head)
    assert _read(o.read_selling_shareholders, pages)["reason"] == "cover_lists_only_top_sellers"


def _line(text, x0=72, bold=True, top=0):
    words = [{"text": t, "x0": x0 + 40 * k, "x1": x0 + 40 * k + 30, "bold": bold} for k, t in enumerate(text.split())]
    return {"words": words, "top": top, "bottom": top + 10}


def test_a_capitals_heading_right_under_the_strengths_heading_does_not_crash():
    lines = [_line("OUR COMPETITIVE STRENGTHS"), _line("EXPERIENCED PROMOTER TEAM", top=20),
             _line("Our promoters have run the business for years.", bold=False, top=40)]
    answer = o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda i: lines)
    assert answer["items"] == []


def _objects(rows, unit_line="(₹ in million)"):
    pages = [(9, "Utilisation of Net Proceeds\n%s\n" % unit_line)]
    return o.read_objects_table(pages, lambda i: [rows])


def test_objects_rows_with_wrapped_labels_keep_their_amounts():
    # Appl Containers RHP, page 128.
    got = _objects([["", "Particulars", "", "", "Amount (₹ in lakhs)", ""],
                    ["Funding of incremental working capital requirements", "", "", "5,500.00", "", ""],
                    ["Pre-payment or re-payment, in full or in part, of all\nborrowings", "", "", "1,600.00", "", ""],
                    ["General corporate purposes (1)", "", "", "[●]", "", ""],
                    ["Net Proceeds from the Fresh Issue", "", "", "[●]", "", ""]], "")
    assert [(i["printed_amount"], i["printed_unit"]) for i in got["items"]] == [(5500.0, "lakhs"), (1600.0, "lakhs"), (None, "lakhs")]
    assert got["items"][1]["label"].startswith("Pre-payment or re-payment") and "1,600.00" in got["items"][1]["quote"]


def test_lettered_sub_rows_are_the_objects_when_their_heading_has_no_amount():
    # Lalithaa Jewellery prospectus, page 127.
    got = _objects([["Particulars", "Estimated amount(2)"], ["Funding expenditure towards setting up new stores", ""],
                    ["(a) Capital expenditure for fit-outs", "345.50"], ["(b) Expenditure towards inventory", "9,986.81"],
                    ["Sub-Total", "10,332.31"], ["General corporate purposes", "845.82"], ["Net Proceeds(1)(2)", "11,178.13"]])
    assert [i["printed_amount"] for i in got["items"]] == [345.5, 9986.81, 845.82]


def test_a_split_first_letter_is_joined_only_when_the_document_prints_the_whole_word():
    # Sagar Defence RHP prints "F unding" and "I nvestment" inside the table.
    rows = [["Particulars", "Amount (₹ in million)"], ["F unding of working capital", "50.00"],
            ["A new plant at Nashik", "20.00"], ["General corporate purposes", "[●]"]]
    pages = [(9, "Utilisation of Net Proceeds\n(₹ in million)\nFunding of working capital. A new plant.")]
    got = o.read_objects_table(pages, lambda i: [rows])
    assert [i["label"] for i in got["items"]][:2] == ["Funding of working capital", "A new plant at Nashik"]


def test_a_ruled_amount_that_the_running_text_table_prints_slightly_differently_is_refused(monkeypatch):
    # Jayesh Logistics: the summary table says 71.37, the Objects chapter says 71.50.
    rows = [["Particulars", "Amount (₹ in lakhs)"], ["Smart Logistics Application", "71.37"],
            ["General corporate purposes", "[●]"]]
    other = {"state": "TABLE", "items": [{"serial": 1, "amount_cr": 0.715}]}
    monkeypatch.setattr(o.objects_of_offer, "read_objects_of_offer", lambda pages: other)
    got = _objects(rows, "(₹ in lakhs)")
    assert got["items"] == [] and got["reason"] == "objects_figures_differ_between_pages"
    # A wild difference is the text reader's misread, not the filing's conflict.
    other["items"][0]["amount_cr"] = 0.04
    assert _objects(rows, "(₹ in lakhs)")["items"]


def test_a_table_that_does_not_add_up_or_is_not_the_objects_table_is_refused():
    short = [["Particulars", "Amount"], ["Capital expenditure", "100.00"], ["Net Proceeds", "900.00"]]
    calculation = [["Particulars", "Amount"], ["Gross Proceeds", "900.00"], ["(Less) Offer expenses", "90.00"], ["Net Proceeds", "810.00"]]
    schedule = [["Particulars", "Amount", "Fiscal 2027"], ["Capital expenditure", "100.00", "100.00"], ["Total", "100.00", "100.00"]]
    no_end = [["Particulars", "Amount"], ["Capital expenditure", "100.00"]]
    for rows in (short, calculation, schedule, no_end):
        assert _objects(rows)["items"] == []
    assert _objects([["Particulars", "Amount"], ["General corporate purposes", "100.00"], ["Total", "100.00"]], "")["items"] == []


def test_a_header_reading_net_proceeds_is_not_the_end_of_the_table():
    # Annu Projects prospectus, page 107.
    got = _objects([["Sr. No.", "Particulars", "Amount (in ₹ million)", "Percentage of"], ["Net Proceeds"], ["(%)"],
                    ["1.", "Funding capital expenditure requirements", "154.08", "9.97"],
                    ["2.", "Funding working capital requirements", "1,150.00", "74.40"],
                    ["3.", "General corporate purposes", "241.60", "15.63"], ["Net Proceeds", "1,545.68", "100.00"]])
    assert [i["printed_amount"] for i in got["items"]] == [154.08, 1150.0, 241.6]


def test_a_liabilities_table_and_the_tail_of_a_split_table_are_refused():
    # Fusion CX DRHP contingent liabilities; Gaja DRHP second page.
    liabilities = [["Particulars", "Amount"], ["Income tax demand (under dispute)", "34.89"], ["Total", "34.89"]]
    tail = [["S. No.", "Particulars", "Amount"], ["2.", "Pre-payment of borrowings", "249.09"], ["3.", "General corporate purposes", "[●]"]]
    assert _objects(liabilities)["items"] == [] and _objects(tail)["items"] == []


def test_of_which_rows_are_not_counted_twice():
    # Hotel Polo Towers RHP, page 129.
    got = _objects([["S. No.", "Particulars", "Estimated amount"], ["1.", "Expansion of existing properties", "628.83"], ["Of which:"],
                    ["a.", "Lakeside Resort Project", "85.00"], ["b.", "Dimapur Project", "543.83"],
                    ["2.", "Capital expenditure requirements", "284.07"], ["3.", "General corporate purposes", "[●]"]])
    assert [i["printed_amount"] for i in got["items"]] == [628.83, 284.07, None]


def test_a_project_cost_table_is_not_read_and_an_unlabelled_total_is_not_a_heading():
    # Govindah Nutrition RHP page 115; Apar Advertisers RHP page 86.
    cost = [["Particulars", "Total Estimated Cost", "Amount to be funded from Net Proceeds"], ["General Corporate Purposes", "3,330.00", "3,300.00"]]
    assert _objects(cost)["items"] == []
    got = _objects([["Sr. No", "Particulars", "Amount"], ["Capital expenditure", "1,020.00"],
                    ["Inorganic growth and General corporate purposes", "370.70"], ["[●]"]])
    assert [i["printed_amount"] for i in got["items"]] == [1020.0, 370.7]


def test_percentage_column_headings_letter_serials_and_upto_amounts_are_read():
    # Western Overseas DRHP page 74; Shipwaves DRHP page 73.
    got = _objects([["S.No.", "Particulars", "Amounts", "% of Gross Proceeds"], ["A", "Advertisement expenses", "Upto 392.50", "[●]"],
                    ["B", "General corporate purposes", "[●]", "[●]"]])
    assert [(i["label"], i["printed_amount"]) for i in got["items"]] == [("Advertisement expenses", 392.5), ("General corporate purposes", None)]


def test_a_deployment_schedule_is_read_only_when_each_row_adds_up_and_expenses_are_not_an_object():
    # Armee Infotech DRHP page 96; Shipwaves DRHP page 73.
    head = ["Sr. No.", "Particulars", "Total estimated amount", "Fiscal 2027", "Fiscal 2028"]
    good = [head, ["1.", "Expansion of business", "15,500", "9,000", "6,500"], ["2.", "Issue related expenses", "697.32", "697.32"],
            ["3.", "Funding working capital", "6,000", "6,000", "-"], ["4.", "General corporate purposes", "[●]", "[●]"]]
    assert [i["printed_amount"] for i in _objects(good)["items"]] == [15500.0, 6000.0, None]
    bad = [head, ["1.", "Expansion of business", "15,500", "9,000", "5,000"], ["2.", "General corporate purposes", "[●]"]]
    assert _objects(bad)["items"] == []


def test_the_wrapped_second_line_of_a_heading_does_not_end_the_list():
    # Hotel Polo Towers RHP, pages 243-244.
    lines = [_line("OUR COMPETITIVE STRENGTHS"), _line("Largest hotel group in the region", top=20),
             _line("Our hotels serve guests across the region.", bold=False, top=40),
             _line("Focused management approach resulting in efficient", top=60), _line("operations", top=72),
             _line("We manage every property with one central team.", bold=False, top=90),
             _line("OUR BUSINESS STRATEGIES", top=120)]
    got = o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda i: lines)
    assert [i["text"].split(".")[0] for i in got["items"]] == ["Largest hotel group in the region",
                                                            "Focused management approach resulting in efficient operations"]


def test_a_stray_nil_below_an_unread_seller_table_is_not_a_stated_none():
    rows = [_line("Name of selling shareholder Type Quantity", top=0), _line("A B Promoter 25,00,000", top=12),
            _line("Some other holder", top=24), _line("Nil", top=36)]
    assert o._seller_table(rows, 0)["state"] == "UNREADABLE"
    assert o._seller_table([_line("Not Applicable")], 0)["state"] == "STATED_NONE"


def _cover(*rows):
    return [(0, "\n".join(rows))], lambda i: [_line(t, top=k * 12) for k, t in enumerate(rows)]


def test_a_cover_that_shows_no_offer_for_sale_and_names_no_seller_is_a_stated_none():
    # Mehta Hitech DRHP cover.
    pages, lines = _cover("DETAILS OF THE ISSUE TO THE PUBLIC", "TYPE FRESH ISSUE OFFER FOR SALE SIZE",
                          "Fresh Issue Up to 6,200,000 Not applicable The Issue is being made")
    assert o.read_selling_shareholders(pages, lines)["state"] == "STATED_NONE"


def test_a_not_applicable_on_a_mixed_offers_cover_is_not_a_stated_none():
    pages, lines = _cover("DETAILS OF THE ISSUE TO THE PUBLIC", "Fresh Issue and Offer for Sale Not applicable",
                          "THE SELLING SHAREHOLDERS accept responsibility")
    assert o.read_selling_shareholders(pages, lines)["state"] == "NOT_FOUND"


def test_the_sellers_heading_may_name_the_kind_of_seller():
    # Hotel Polo Towers RHP cover.
    assert o._OFS_HEAD_RX.search("DETAILS OF THE PROMOTER SELLING SHAREHOLDERS, OFFER FOR SALE AND WEIGHTED AVERAGE")


def _word(text, x0, x1, top, sizes, raised=()):
    """One pdfplumber word with its characters; `raised` are the positions printed as superscript."""
    chars = [{"text": c, "size": s, "bottom": top + (7.5 if i in raised else 10.0)}
             for i, (c, s) in enumerate(zip(text, sizes))]
    return {"text": text, "x0": x0, "x1": x1, "top": top, "bottom": top + 10.0, "fontname": "Times", "chars": chars}


def test_a_superscript_footnote_number_is_not_part_of_the_word():
    # Carlsberg RHP page 197: "market share21)," with the marker at 8pt, raised, on a 10pt line.
    words = [_word("share21),", 0, 40, 100, [10] * 5 + [8, 8, 10, 10], raised=(5, 6)),
             _word("growing11", 45, 90, 100, [10] * 7 + [8, 8], raised=(7, 8)),
             _word("m2", 95, 105, 100, [10, 7], raised=(1,)),
             _word("FY2026.", 110, 140, 100, [10] * 7)]
    assert [w["text"] for w in o.lines_from_words(words)[0]["words"]] == ["share),", "growing", "m2", "FY2026."]


def _strengths_of(*headed):
    """Pages holding a strengths section: each (heading, sentence) pair, then the strategy heading."""
    def line(text, bold, top):
        return {"words": [{"text": text, "x0": 72, "x1": 300, "bold": bold}], "top": top, "bottom": top + 10}

    lines = [line("OUR COMPETITIVE STRENGTHS", True, 0)]
    for n, (heading, sentence) in enumerate(headed):
        lines += [line(heading, True, 20 + 40 * n), line(sentence, False, 30 + 40 * n)]
    lines.append(line("OUR BUSINESS STRATEGY", True, 500))
    return o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: lines)["items"]


def test_a_table_head_of_repeated_units_is_not_a_strength():
    # Krishna Buildspace RHP page 279.
    items = _strengths_of(
        ("Established track record with strong capabilities", "We have delivered many projects."),
        ("Type of Projects % of % of Order Order Book Book million) million) million) million)", "Institutional work."),
        ("Diversified Order Book and strong credentials", "Our Order Book covers several segments."))
    assert [i["text"].split(".")[0] for i in items] == [
        "Established track record with strong capabilities", "Diversified Order Book and strong credentials"]


def test_a_section_that_describes_processes_gives_no_strengths():
    # Eco Fuel Systems RHP page 141 prints how it works under the strengths heading.
    assert _strengths_of(
        ("Poised to capture growth in the CNG market", "We distribute conversion kits."),
        ("Process for procurement of our customers", "Institutional customers come first."),
        ("Diversified product portfolio", "We deal in many kits.")) == []


def test_a_seller_list_that_runs_onto_the_next_page_is_not_published_in_part():
    # Social Worth (Fibe) RHP: nine sellers are on the first page and "M/s Utkarsh" is on the second.
    pages = json.loads((_FIXTURE.parent / "social-worth-rhp-sellers-pages.json").read_text(encoding="utf-8"))
    answer = _read(o.read_selling_shareholders, pages)
    assert answer["items"] == [] and answer["reason"] == "seller_table_continues_on_next_page"


def test_a_footnote_symbol_is_not_part_of_a_sellers_name():
    # Atomberg RHP prints "JV4*".
    pages = copy.deepcopy([p for p in _PAGES if p["index"] == 0])
    for line in pages[0]["lines"]:
        for word in line["words"]:
            if word["text"] == "Viradiya":
                word["text"] = "Viradiya*"
    assert all("*" not in i["name"] for i in _read(o.read_selling_shareholders, pages)["items"])


def _font_word(text, x0, x1, font="TimesNewRomanPSMT", top=100, size=10.0):
    return {"text": text, "x0": x0, "x1": x1, "top": top, "bottom": top + size, "fontname": font,
            "chars": [{"text": c, "size": size, "bottom": top + size} for c in text]}


def test_a_word_printed_in_two_fonts_is_one_word():
    # Vishwas Refoils RHP page 147: "household" changes subset font after "ho".
    words = [_font_word("ho", 100, 110, "OE+Times"), _font_word("usehold", 110.5, 145), _font_word("demand.", 148, 180)]
    assert [w["text"] for w in o.lines_from_words(words)[0]["words"]] == ["household", "demand."]


def test_a_footnote_at_the_foot_of_the_page_is_not_part_of_about():
    # Atomberg RHP page 269: footnote 1, set smaller, sits between the paragraph's two halves.
    first = ("We are a research and development led company that builds consumer appliances for Indian households under "
             "our brand, with applications across")
    note = "The Redseer Report defines deep tech engineering platforms as businesses that spend on research."
    rest = "different industries, through one of our Subsidiaries."
    words = [_font_word("Overview", 54, 100, "Times-Bold", top=80)]
    words += [_font_word(first, 54, 500, top=100), _font_word(note, 54, 500, top=620, size=9.0),
              _font_word(rest, 54, 300, top=700)]
    pages = [(0, "OUR BUSINESS\nOverview")]
    answer = o.read_about(pages, lambda _i: o.lines_from_words(words))
    assert answer["value"] == first + " " + rest


def test_a_page_footer_is_not_part_of_a_strength():
    # Cloud Interiors RHP page 129: the heading ends one page, the footer follows, the sentence is overleaf.
    def line(text, top, bold=False):
        return {"words": [{"text": text, "x0": 72, "x1": 300, "bold": bold}], "top": top, "bottom": top + 10}

    lines = [line("OUR COMPETITIVE STRENGTHS", 0, True),
             line("Proficient workforce with specialized expertise", 20, True), line("Our team is experienced.", 30),
             line("Adhering quality standards", 60, True), line("Page | 129", 80),
             line("We are an ISO certified organization.", 100), line("OUR BUSINESS STRATEGY", 500, True)]
    got = [i["text"] for i in o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: lines)["items"]]
    assert got[1] == "Adhering quality standards. We are an ISO certified organization."


def test_i_e_does_not_end_the_first_sentence():
    items = _strengths_of(
        ("Long standing relationships with customers", "We have ties with our primary customer i.e. Tata Motors."),
        ("Experienced management team of promoters", "Our promoters lead the business."))
    assert items[0]["text"].endswith("primary customer i.e. Tata Motors.")


def test_a_chart_title_over_its_column_heads_is_not_a_strength():
    # Travelstack RHP page 220.
    items = _strengths_of(
        ("Strong client retention through embedding", "TravelPlus develops deep client relationships."),
        ("Demonstrated revenue growth and leverage", "We have grown our revenue."))
    assert len(items) == 2

    def line(text, bold, top, x0=72):
        return {"words": [{"text": text, "x0": x0, "x1": 300, "bold": bold}], "top": top, "bottom": top + 10}

    lines = [line("OUR COMPETITIVE STRENGTHS", True, 0),
             line("Strong client retention through embedding", True, 20),
             line("TravelPlus develops deep client relationships.", False, 30),
             line("Indexed GTV cohorts – half yearly", True, 60),
             line("Onboardin H1 H2 H3 H4 H5 H6 H7 H8", True, 80, x0=78),
             line("g period", True, 90, x0=83),
             line("Platform adoption is accelerating within enterprise clients.", False, 110),
             line("Demonstrated revenue growth and leverage", True, 140),
             line("We have grown our revenue.", False, 150),
             line("OUR BUSINESS STRATEGY", True, 500)]
    got = [i["text"] for i in o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: lines)["items"]]
    assert got == ["Strong client retention through embedding. TravelPlus develops deep client relationships.",
                   "Demonstrated revenue growth and leverage. We have grown our revenue."]


def test_an_italic_sub_heading_is_not_the_first_sentence():
    # Atomberg RHP page 285.
    def line(text, top, bold=False, italic=False):
        return {"words": [{"text": text, "x0": 54, "x1": 300, "bold": bold, "italic": italic}],
                "top": top, "bottom": top + 10}

    lines = [line("OUR COMPETITIVE STRENGTHS", 0, bold=True),
             line("Premium consumer brand with strong pricing power", 20, bold=True, italic=True),
             line("Our consumer-centric brand ethos and data-driven marketing engine", 40, italic=True),
             line("We have adopted a digital-first approach.", 60),
             line("Integrated manufacturing capabilities and vendors", 80, bold=True, italic=True),
             line("We have set up integrated plants.", 100),
             line("OUR BUSINESS STRATEGY", 500, bold=True)]
    got = [i["text"] for i in o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: lines)["items"]]
    assert got[0] == "Premium consumer brand with strong pricing power. We have adopted a digital-first approach."


def test_two_words_of_one_font_stay_two_words_however_narrow_the_space():
    # Gujarat Victory Forging prospectus page 192: "copper busbar" on a tight justified line.
    words = [_font_word("copper", 100, 130), _font_word("busbar", 130.6, 160)]
    assert [w["text"] for w in o.lines_from_words(words)[0]["words"]] == ["copper", "busbar"]


def _numbered_strengths(*rows):
    """Rows of (x0 of the first word, text, bold) under the strengths heading."""
    def line(x0, text, bold, top):
        words, x = [], x0
        for w in text.split():
            words.append({"text": w, "x0": x, "x1": x + 10, "bold": bold})
            x += 18 if words[-1]["text"][:-1].isdigit() else 14
        return {"words": words, "top": top, "bottom": top + 10}

    lines = [line(72, "OUR COMPETITIVE STRENGTHS", True, 0)]
    lines += [line(x0, text, bold, 20 * (n + 1)) for n, (x0, text, bold) in enumerate(rows)]
    lines.append(line(72, "OUR BUSINESS STRATEGY", True, 900))
    return [i["text"] for i in o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: lines)["items"]]


_TWO_NUMBERED = ((72, "1. Integrated manufacturing operations here", True), (90, "We make our own tape.", False),
                 (72, "2. Diversified product portfolio today", True), (90, "We sell many products.", False))


def test_a_numbered_two_word_strength_is_not_left_out():
    # Shree Balajee prospectus page 117, "4. Quality assurance".
    got = _numbered_strengths(*_TWO_NUMBERED, (72, "3. Quality assurance", True), (90, "We keep standards.", False))
    assert got[-1] == "Quality assurance. We keep standards."
    assert len(got) == 3


def test_an_unnumbered_heading_in_a_numbered_list_gives_no_list():
    # Dasra RHP page 139: "Experienced Promoters" is printed where the numbers start.
    assert _numbered_strengths(*_TWO_NUMBERED, (72, "Experienced Promoters", True),
                               (72, "Our team are qualified doctors.", False)) == []


def test_a_wrapped_heading_with_a_date_keeps_its_strength():
    got = _numbered_strengths(*_TWO_NUMBERED, (72, "3. Largest order book in our segment", True),
                              (90, "as of March 31, 2026", True), (90, "Our order book is large.", False))
    assert len(got) == 3 and got[-1].startswith("Largest order book in our segment")


def test_a_short_unnumbered_heading_with_prose_gives_no_list():
    assert _strengths_of(("Integrated manufacturing operations here", "We make our own tape."),
                         ("Diversified product portfolio today", "We sell many products."),
                         ("Quality assurance", "We keep standards.")) == []


def test_the_footnote_under_the_seller_table_is_not_read_into_the_last_name():
    # Lalbaba prints "(1) As certified by ..." and the text layer drops the digit: "() As certified by".
    path = _FIXTURE.parent / "lalbaba-engineering-ltd-rhp-cover-pages.json"
    items = _read(o.read_selling_shareholders, json.loads(path.read_text(encoding="utf-8")))["items"]
    assert [i["name"] for i in items][-1] == "Kishan Dhanuka & Sons HUF (through its karta Kishan Dhanuka)"
    assert len(items) == 6


# The cover sentences of the Oswal Cables and Lalbaba Engineering RHPs (Dec 2026), shortened.
_OSWAL_COVER = ("AND AN OFFER FOR SALE OF UP\nTO 12,736,000 EQUITY SHARES OF FACE VALUE OF ₹ 5/- EACH AGGREGATING UP TO ₹ [●] MILLION "
                "COMPRISING AN OFFER FOR SALE OF UP TO 4,933,766 EQUITY SHARES OF FACE VALUE OF ₹ 5/- EACH BY MANAK CHAND TALERA")
_LALBABA_COVER = ("AND AN OFFER FOR SALE OF EQUITY SHARES AGGREGATING UP TO ₹ 2,870.00 MILLION (THE \"OFFER FOR SALE\"), "
                  "COMPRISING AN OFFER FOR SALE AGGREGATING UP TO ₹ 1,080.00 MILLION BY ONE SELLER")


def test_offer_for_sale_total_is_the_largest_stated_on_the_cover():
    assert o.read_stated_offer_for_sale([(1, _OSWAL_COVER)])["shares"] == {"value": 12736000, "page": 1}
    assert o.read_stated_offer_for_sale([(1, _LALBABA_COVER)])["amount_rupees"] == {"value": 2870000000, "page": 1}


def test_offer_for_sale_total_is_refused_when_the_largest_figure_is_not_on_the_cover():
    pages = [(0, "an offer for sale of up to 1,434,234 equity shares by a seller"), (1, ""), (2, ""),
             (90, "Offer for Sale of up to 12,736,000 Equity Shares")]
    assert o.read_stated_offer_for_sale(pages) == {"shares": None, "amount_rupees": None}


def test_stated_total_with_a_mark_after_it_is_still_the_total():
    for mark in ("*", "^", "#", "(1)", " fully paid-up"):
        cover = ("AN OFFER FOR SALE OF UP TO 12,736,000%s EQUITY SHARES COMPRISING AN OFFER FOR SALE OF UP TO "
                 "4,933,766 EQUITY SHARES BY ONE SELLER" % mark)
        assert o.read_stated_offer_for_sale([(1, cover)])["shares"]["value"] == 12736000, mark


def test_stated_total_is_refused_when_the_cover_prints_dots_for_one():
    cover = ("AN OFFER FOR SALE OF UP TO [\u25cf] EQUITY SHARES COMPRISING AN OFFER FOR SALE OF UP TO 4,933,766 "
             "EQUITY SHARES BY ONE SELLER")
    assert o.read_stated_offer_for_sale([(1, cover)])["shares"] is None


def test_stated_amount_with_a_mark_is_the_total_and_dots_for_it_refuse_one_sellers_amount():
    part = " COMPRISING AN OFFER FOR SALE AGGREGATING UP TO ₹ 1,080.00 MILLION BY ONE SELLER"
    marked = "AN OFFER FOR SALE OF EQUITY SHARES AGGREGATING UP TO ₹ 2,870.00* MILLION" + part
    assert o.read_stated_offer_for_sale([(1, marked)])["amount_rupees"]["value"] == 2870000000
    dotted = "AN OFFER FOR SALE OF EQUITY SHARES AGGREGATING UP TO ₹ [●] MILLION" + part
    assert o.read_stated_offer_for_sale([(1, dotted)])["amount_rupees"] is None


def test_stated_total_is_found_when_words_come_between_the_offer_and_the_count():
    seller = " AN OFFER FOR SALE OF UP TO 4,933,766 EQUITY SHARES BY ONE SELLER"
    for head in ("AN OFFER FOR SALE BY THE SELLING SHAREHOLDERS OF UP TO 12,736,000 EQUITY SHARES",
                 "AN OFFER FOR SALE AGGREGATING UP TO 12,736,000 EQUITY SHARES"):
        assert o.read_stated_offer_for_sale([(1, head + seller)])["shares"]["value"] == 12736000, head


def test_a_table_header_beside_a_count_states_no_total():
    header = "OFFER FOR SALE TYPE FRESH ISSUE SIZE TOTAL ISSUE SIZE ELIGIBILITY SIZE Up to 28,64,000* Equity Shares"
    assert o.read_stated_offer_for_sale([(0, header)])["shares"] is None
