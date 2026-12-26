"""Document reading PR 3b: offer_text_facts.py on real pages of the Appl Containers RHP."""
import copy
import json
import pathlib

import post_issue_holding
import pytest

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
    other = {"state": "TABLE", "page": 40, "items": [
        {"serial": 1, "quote": "Smart Logistics Application 71.50", "label": "Smart Logistics Application", "printed_amount": 71.5, "printed_unit": "lakhs", "amount_cr": 0.715},
        {"serial": 2, "label": "General corporate purposes", "printed_amount": None, "printed_unit": "lakhs", "amount_cr": None}]}
    monkeypatch.setattr(o.objects_of_offer, "read_objects_of_offer", lambda pages: other)
    got = _objects(rows, "(₹ in lakhs)")
    assert got["items"] == [] and got["reason"] == "objects_figures_differ_between_pages"
    # A difference that cannot be told apart from a misread is refused without blaming the filing.
    del other["items"][1]
    assert _objects(rows, "(₹ in lakhs)")["reason"] == "objects_tables_disagree"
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


@pytest.mark.parametrize("total, sellers", [("37,340,400", 10), ("37,340,401", 0)])
def test_the_table_carried_overleaf_is_published_only_when_it_adds_to_the_printed_offer_for_sale(total, sellers):
    pages = json.loads((_FIXTURE.parent / "social-worth-rhp-sellers-pages.json").read_text(encoding="utf-8"))
    pages = pages + [{"index": 2, "text": "an offer for sale of up to %s equity shares" % total, "lines": []}]
    answer = _read(o.read_selling_shareholders, pages)
    assert len(answer["items"]) == sellers
    if sellers:
        assert answer["items"][-1]["name"] == "M/s Utkarsh" and answer["items"][-1]["sharesOffered"] == 1256000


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


def _page_lines(*rows):
    """Rows of (x0, text, bold, italic, gap_before) as printed lines, top to bottom."""
    lines, top = [], 0
    for x0, text, bold, italic, gap in rows:
        top += 12 + gap
        words = [{"text": w, "x0": x0 + 20 * k, "x1": x0 + 20 * k + 16, "bold": bold, "italic": italic}
                 for k, w in enumerate(text.split())]
        lines.append({"words": words, "top": top, "bottom": top + 10})
    return lines


def _read_on(reader, *rows, head=None):
    lines = _page_lines(*rows)
    text = head if head is not None else "\n".join(o._text(l) for l in lines)
    return reader([(0, text)], lambda _i: lines)


def _B(x0, text, gap=8):
    return (x0, text, True, False, gap)


def _P(x0, text, gap=0):
    return (x0, text, False, False, gap)


def _I(x0, text, gap=0):
    return (x0, text, False, True, gap)


def _two_strengths(heading):
    got = _read_on(o.read_strengths, _B(72, heading),
                   _B(72, "Experienced promoter team here"), _P(72, "Our promoters lead the business."),
                   _B(72, "Diversified product portfolio today"), _P(72, "We sell many products."),
                   _B(72, "OUR BUSINESS STRATEGY"))
    return [i["text"] for i in got["items"]]


def test_the_strengths_heading_may_be_worded_as_the_filings_print_it():
    # A J Packaging (misspelt), Maharaja Polyfab, Meta Tech / Mother Agri, Sobo Films, Shreyas (split letters).
    for heading in ("OUR COMPETITVE STRENGTHS", "BUSINESS STRENGTH", "STRENGTHS OF THE COMPANY",
                    "KEY STRENGTHS OF OUR COMPANY", "OUR COMPETITIVE STRE NGTHS"):
        assert len(_two_strengths(heading)) == 2, heading


def test_a_peer_list_heading_is_still_not_the_companys_strengths():
    for heading in ("Strengths", "Business Strengths", "Strengths of peers"):
        assert _two_strengths(heading) == [], heading


def test_a_lead_in_sentence_printed_bold_is_not_a_heading():
    # SSMD Agrotech RHP page 173.
    got = _read_on(o.read_strengths, _B(36, "OUR STRENGTH"),
                   _B(37, "We consider our business strengths to be the following:"),
                   _B(25, "Comprehensive Manufacturing Network Here"), _P(43, "We run three units."),
                   _P(43, "169 | P age"),
                   _B(25, "Wide Range of Products Today"), _P(43, "We sell many products."),
                   _B(36, "OUR STRATERGIES"))
    assert [i["text"] for i in got["items"]] == ["Comprehensive Manufacturing Network Here. We run three units.",
                                                 "Wide Range of Products Today. We sell many products."]


def test_diagram_labels_above_the_headings_are_not_a_heading():
    # Alps Digital RHP page 156.
    got = _read_on(o.read_strengths, _B(54, "OUR STRENGTHS"), _B(279, "Established"), _B(278, "Distribution Network"),
                   _B(160, "Consistent performance"),
                   _B(54, "Established Distribution Rights and Network"), _P(54, "We distribute in three states."),
                   _B(54, "Asset Light business model"), _P(54, "We focus on marketing."),
                   _B(54, "OUR STRATEGIES"))
    assert [i["text"] for i in got["items"]] == ["Established Distribution Rights and Network. We distribute in three states.",
                                                 "Asset Light business model. We focus on marketing."]


def test_a_bulleted_person_under_a_lettered_strength_is_not_a_strength():
    # Sobo Films prospectus page 171.
    got = _read_on(o.read_strengths, _B(77, "KEY STRENGTHS OF OUR COMPANY"),
                   _B(72, "A) Strategic Location of Office"), _P(72, "We operate from Mumbai."),
                   _B(72, "B) Experienced Promoters of Ours"), _B(72, "• Visionary Leadership - Smruti Shinde"),
                   _P(72, "The founder leads us."),
                   _B(77, "BUSINESS STRATEGIES OF OUR COMPANY"))
    assert [i["text"].split(".")[0] for i in got["items"]] == ["Strategic Location of Office",
                                                              "Experienced Promoters of Ours"]
    assert "Visionary" not in got["items"][1]["text"]


def test_a_future_plan_heading_ends_the_strengths_section():
    # Game Changers RHP page 164: a strengths diagram, then the future plan in bold capitals.
    got = _read_on(o.read_strengths, _B(56, "OUR COMPETITIVE STRENGTHS"), _B(56, "OUR FUTURE PLAN"),
                   _B(56, "Sales expansion through new stores"), _P(56, "We will open stores."),
                   _B(56, "Augmentation of the supply chain"), _P(56, "We will add suppliers."),
                   _B(56, "OUR SWOT ANALYSIS"))
    assert got["items"] == []


_ABOUT_ONE = ("We are a manufacturer of technical fabrics with a plant in Gujarat, selling to industrial customers "
              "across India and overseas markets.")


def test_about_is_read_from_a_business_overview_chapter():
    # Eco Fuel RHP page 135, K K Silk RHP page 123.
    got = _read_on(o.read_about, _B(255, "BUSINESS OVERVIEW", 0), _B(56, "OVERVIEW"), _P(56, _ABOUT_ONE))
    assert got["value"] == _ABOUT_ONE


def test_about_skips_the_reading_disclaimer_under_a_repeated_heading():
    # Sobo Films prospectus page 166.
    disclaimer = ("Some of the information in the following section involves risks and uncertainties that you "
                  "should read in the section titled Risk Factors of this Prospectus.")
    got = _read_on(o.read_about, _B(245, "BUSINESS OVERVIEW", 0), _I(72, disclaimer), _B(72, "CORPORATE HISTORY"),
                   _B(72, "BUSINESS OVERVIEW"), _P(72, _ABOUT_ONE))
    assert got["value"] == _ABOUT_ONE


def test_about_reads_a_primary_business_heading():
    # Meta Tech prospectus page 118.
    got = _read_on(o.read_about, _B(265, "OUR BUSINESS", 0), _B(57, "a. PRIMARY BUSINESS:"), _P(75, _ABOUT_ONE))
    assert got["value"] == _ABOUT_ONE


def test_about_reads_a_heading_with_split_letters_and_skips_the_incorporation_paragraph():
    # Shreyas Fabtech RHP page 153.
    history = ("The Company was incorporated in 2022 under the name of Shreyas Fabtech Limited, and in 2023 we "
               "acquired the running business of a proprietorship concern.")
    got = _read_on(o.read_about, _B(261, "OUR BUSI NESS", 0), _B(56, "OVERVIEW OF OUR BUSI N ESS"),
                   _P(56, history), _P(56, _ABOUT_ONE, gap=10))
    assert got["value"] == _ABOUT_ONE


def test_a_lead_in_to_a_table_is_not_part_of_about():
    # Hotel Polo Towers RHP page 234.
    got = _read_on(o.read_about, _B(261, "OUR BUSINESS", 0), _B(72, "OVERVIEW"),
                   _P(72, _ABOUT_ONE + " Our occupancy is as detailed below:"), _B(337, "Average Occupancy"))
    assert got["value"] == _ABOUT_ONE


def test_about_reads_a_business_chapter_that_has_no_overview_sub_heading():
    # Workmates RHP page 113.
    disclaimer = ("Some of the information in the following section involves risks and uncertainties that you "
                  "should read in the section titled Risk Factors.")
    history = ("Our Company was incorporated on November 14, 2018 as a private limited company under the Companies "
               "Act, 2013, pursuant to a certificate of incorporation dated November 14, 2018.")
    got = _read_on(o.read_about, _B(270, "OUR BUSINESS", 0), _I(53, disclaimer), _P(53, history, gap=10),
                   _P(53, _ABOUT_ONE, gap=10))
    assert got["value"] == _ABOUT_ONE


def test_a_business_chapter_that_opens_with_a_sub_section_gives_no_about():
    got = _read_on(o.read_about, _B(270, "OUR BUSINESS", 0), _B(53, "OUR PRODUCTS"), _P(53, _ABOUT_ONE))
    assert got["value"] is None


def test_a_lettered_list_keeps_every_letter_though_the_letters_differ_in_width():
    # SSMD Agrotech RHP page 174: "C." and "D." start their words a little further in than "A.".
    def line(x0, text, bold, top):
        words = [{"text": w, "x0": x0 + 30 * k, "x1": x0 + 30 * k + 16, "bold": bold} for k, w in enumerate(text.split())]
        return {"words": words, "top": top, "bottom": top + 10}

    def head(letter, x0, text, top):
        row = line(x0, text, True, top)
        row["words"].insert(0, {"text": letter, "x0": 25, "x1": 35, "bold": True})
        return row

    lines = [line(36, "OUR STRENGTH", True, 0), head("A.", 52, "Comprehensive Manufacturing Network Here", 20),
             line(43, "We run three units.", False, 32), head("C.", 49, "Efficient Resource Utilization Here", 50),
             line(43, "We reuse by-products.", False, 62), line(36, "OUR STRATERGIES", True, 90)]
    got = o.read_strengths([(0, "OUR STRENGTH")], lambda _i: lines)["items"]
    assert [i["text"].split(".")[0] for i in got] == ["Comprehensive Manufacturing Network Here",
                                                     "Efficient Resource Utilization Here"]


def test_an_unlettered_bulleted_heading_in_a_lettered_list_gives_no_list():
    # Sobo Films prospectus page 172.
    got = _read_on(o.read_strengths, _B(77, "KEY STRENGTHS OF OUR COMPANY"),
                   _B(72, "A) Strategic Location of Office"), _P(72, "We operate from Mumbai."),
                   _B(72, "B) Experienced Promoters of Ours"), _P(72, "They lead."),
                   _B(79, "• Integrated Business Model and Capabilities"), _P(96, "We produce content."),
                   _B(77, "BUSINESS STRATEGIES OF OUR COMPANY"))
    assert got["items"] == []


def test_a_primary_business_heading_outside_the_business_chapter_is_not_read():
    got = _read_on(o.read_about, _B(72, "OUR GROUP COMPANIES", 0), _B(72, "a. PRIMARY BUSINESS:"),
                   _P(72, _ABOUT_ONE))
    assert got["value"] is None


def _list_with_third(third_heading, *after):
    return _read_on(o.read_strengths, _B(72, "OUR STRENGTHS"),
                    _B(72, "1. Experienced promoter team here"), _P(72, "Our promoters lead the business."),
                    _B(72, "2. Diversified product portfolio today"), _P(72, "We sell many products."),
                    _B(72, third_heading), *after,
                    _B(72, "OUR BUSINESS STRATEGY"))


def test_a_far_chart_title_never_removes_a_numbered_strength():
    got = _list_with_third("3. Strong growth in sales", _B(250, "Sales over the years"),
                           _P(72, "Our sales have grown steadily."))
    assert [i["text"][:25] for i in got["items"]][2] == "Strong growth in sales. O"
    assert len(got["items"]) == 3


def test_a_far_chart_title_in_an_unnumbered_list_leaves_no_short_list():
    got = _read_on(o.read_strengths, _B(72, "OUR STRENGTHS"),
                   _B(72, "Experienced promoter team here"), _P(72, "Our promoters lead the business."),
                   _B(72, "Diversified product portfolio today"), _P(72, "We sell many products."),
                   _B(72, "Strong growth in sales"), _B(250, "Sales over the years"),
                   _P(72, "Our sales have grown steadily."), _B(72, "OUR BUSINESS STRATEGY"))
    assert got["items"] == []


def test_a_numbered_strength_ending_in_a_lead_in_stays_in_the_list():
    got = _list_with_third("3. We hold the following certificates:", _P(72, "Our plant is certified."))
    assert len(got["items"]) == 3


def test_about_is_not_taken_from_another_companys_business_overview_page():
    got = _read_on(o.read_about, _B(72, "Acme Rival Limited", 0), _B(72, "BUSINESS OVERVIEW"),
                   _B(56, "OVERVIEW"), _P(56, _ABOUT_ONE))
    assert got["value"] is None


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


def test_the_proceeds_column_is_read_when_the_table_also_prints_the_total_need_and_accruals():
    # Conceptia Technologies RHP p86: each object wraps into a second ruled row.
    rows = [["Sr.\nNo.", "Particulars", "Amount\nRequired", "From IPO\nProceeds", "Internal\nAccruals", "% of Net\nProceeds"],
            ["1.", "Funding working capital requirements of our", "Upto", "Upto", "Upto", "[●]"],
            ["", "company", "4679.76", "990.00", "3689.76", ""],
            ["2.", "Repayment/prepayment of all or certain of our", "Upto", "Upto", "-", "[●]"],
            ["", "borrowings availed of by our Company", "650.00", "650.00", "", ""],
            ["3.", "General Corporate Purposes#", "[●]", "[●]", "[●]", "[●]"]]
    got = _objects(rows, "(₹ in Lakhs)")
    assert [(i["label"], i["printed_amount"]) for i in got["items"]] == [
        ("Funding working capital requirements of our company", 990.0),
        ("Repayment/prepayment of all or certain of our borrowings availed of by our Company", 650.0),
        ("General Corporate Purposes", None)]
    rows[2][3] = "980.00"  # total need no longer equals proceeds plus accruals: refused, not guessed
    assert _objects(rows, "(₹ in Lakhs)")["items"] == []


def test_a_schedule_that_repeats_the_total_estimated_and_funded_amounts_is_read():
    # Anjali Labtech RHP p135.
    rows = [["Particulars", "Total estimated amount", "Amount funded from Net Proceeds", "Fiscal 2027", "Fiscal 2028"],
            ["Funding capital expenditure for machines", "5,149.69", "5,149.69", "2,961.07", "2,188.62"],
            ["General corporate purposes", "[●]", "[●]", "[●]", "[●]"]]
    assert [i["printed_amount"] for i in _objects(rows, "(₹ in million)")["items"]] == [5149.69, None]


def test_amounts_in_thousands_are_read():
    # Neptune Holidays RHP p128.
    rows = [["Particulars", "Amount"], ["Repayment of borrowings", "65,628.00"], ["General Corporate Purpose#", "[●]"]]
    got = _objects(rows, "(₹ in Thousands)")
    assert got["items"][0]["amount_cr"] == 6.5628


_PRINTED_TWICE = [
    (9, "Utilisation of Net Proceeds\n(in ₹ lakhs)\nParticulars Amount\nRepayment of certain borrowings 7,000.00\n"
        "General corporate purposes [●]\nTotal [●]\n"),
    (10, "(in ₹ lakhs)\nParticulars Amount to be funded Fiscal 2027\nRepayment of certain borrowings 7,000.00 7,000.00\n"
         "General corporate purposes [●] [●]\n"),
]


def test_a_table_without_row_lines_is_read_when_a_second_printing_agrees(monkeypatch):
    # Shriram Food Industry RHP p117: only the header row is ruled.
    text = {"state": "TABLE", "page": 9, "items": [
        {"serial": 1, "label": "Repayment of certain borrowings", "printed_amount": 7000.0, "printed_unit": "lakhs",
         "amount_cr": 70.0, "check": "priced", "quote": "x"},
        {"serial": 2, "label": "General corporate purposes", "printed_amount": None, "printed_unit": "lakhs",
         "amount_cr": None, "check": "not_priced_yet", "quote": "y"}]}
    monkeypatch.setattr(o.objects_of_offer, "read_objects_of_offer", lambda pages: text)
    got = o.read_objects_table(_PRINTED_TWICE, lambda i: [])
    assert [i["printed_amount"] for i in got["items"]] == [7000.0, None] and got["page"] == 9
    # Printed once only, a second printing with another row, or a label that swallowed a header: refused.
    assert o.read_objects_table(_PRINTED_TWICE[:1], lambda i: [])["items"] == []
    other = [_PRINTED_TWICE[0], (10, _PRINTED_TWICE[1][1].replace("General", "Working capital 500.00\nGeneral"))]
    assert o.read_objects_table(other, lambda i: [])["items"] == []
    text["items"][0]["label"] = "Repayment of borrowings availed by"
    assert o.read_objects_table(_PRINTED_TWICE, lambda i: [])["items"] == []


def test_the_issue_column_is_read_by_its_header_not_its_position():
    rows = [["Sr.\nNo.", "Particulars", "Amount\nRequired", "Internal\nAccruals", "From IPO\nProceeds"],
            ["1.", "Working capital", "4,679.76", "3,689.76", "990.00"],
            ["2.", "General Corporate Purposes", "[●]", "[●]", "[●]"]]
    assert _objects(rows, "(₹ in Lakhs)")["items"][0]["printed_amount"] == 990.0
    rows[1][2:] = ["990.00", "990.00", "-"]  # nothing is paid from the issue: refused
    assert _objects(rows, "(₹ in Lakhs)")["items"] == []


def test_a_schedule_that_could_mean_two_amounts_is_refused():
    rows = [["Particulars", "Total estimated amount", "From Net Proceeds", "Fiscal 2027"],
            ["Plant", "1,000.00", "500.00", "500.00"], ["General corporate purposes", "[●]", "[●]", "[●]"]]
    assert _objects(rows, "(₹ in million)")["items"] == []


def test_the_text_fallback_refuses_a_cut_first_label_and_one_printing_counted_twice(monkeypatch):
    item = lambda n, label, amount: {"serial": n, "label": label, "printed_amount": amount, "printed_unit": "lakhs",
                                     "amount_cr": None if amount is None else amount / 100,
                                     "check": "not_priced_yet" if amount is None else "priced", "quote": "q"}
    text = {"state": "TABLE", "page": 9, "items": [item(1, "Company towards purchase of plant", 500.0),
                                                     item(2, "General corporate purposes", None)]}
    monkeypatch.setattr(o.objects_of_offer, "read_objects_of_offer", lambda pages: text)
    table = ("Particulars Amount\nFunding capital expenditure requirements of our\nCompany towards purchase of plant 500.00\n"
             "General corporate purposes [●]\n")
    assert o.read_objects_table([(9, table), (10, table)], lambda i: [])["items"] == []
    text["items"][0] = item(1, "Purchase of plant", 500.0)
    once = [(9, "Particulars Amount\nPurchase of plant 500.00\nGeneral corporate purposes [●]\n"
                "General corporate purposes [●] shall not exceed 25%\n")]
    assert o.read_objects_table(once, lambda i: [])["items"] == []


def test_two_different_amounts_on_a_row_are_never_told_apart_by_position():
    gcp = ["General corporate purposes", "[●]", "[●]"]
    rows = [["Particulars", "Amount Required", "From IPO Proceeds"], ["Working capital", "4,679.76", "990.00"], gcp]
    assert _objects(rows, "(₹ in Lakhs)")["items"] == []
    rows[1][2] = "4,679.76"  # the two columns agree (Jayesh Logistics p95)
    assert _objects(rows, "(₹ in Lakhs)")["items"][0]["printed_amount"] == 4679.76
    funded = [["Particulars", "Total estimated amount", "Term loan", "From Net Proceeds to be deployed"],
              ["Plant", "1,000.00", "400.00", "600.00"], ["General corporate purposes", "[●]", "[●]", "[●]"]]
    assert _objects(funded, "(₹ in Lakhs)")["items"][0]["printed_amount"] == 600.0


def test_an_issue_column_beside_a_total_column_is_always_read_by_heading():
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]"]
    rows = [["Particulars", "Amount Required", "From IPO Proceeds", "% of Net Proceeds"],
            ["Plant", "120.00", "90.00", "75.00%"], gcp]
    assert _objects(rows, "(₹ in crore)")["items"] == []  # 90 of 120 with no other source printed
    rows = [["Particulars", "Amount Required", "From IPO Proceeds to be deployed", "Own funds"],
            ["Plant", "1,000.00", "600.00", "400.00"], gcp]
    assert _objects(rows, "(₹ in Lakhs)")["items"][0]["printed_amount"] == 600.0


def test_the_issue_column_is_read_whatever_the_other_columns_are_called():
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]"]
    for first, other, paid in [("Estimated Fund Requirement", "Term Loan", "Amount to be deployed from Net Proceeds"),
                               ("Amount", "Bank borrowings", "To be deployed out of Net Proceeds"),
                               ("Fund Requirement", "Own funds", "To be funded from the Net Proceeds")]:
        rows = [["Particulars", first, paid, other], ["Plant", "1,000.00", "600.00", "400.00"], gcp]
        assert _objects(rows, "(₹ in Lakhs)")["items"][0]["printed_amount"] == 600.0, first
        rows[1][3] = "100.00"  # nothing proves which figure is which
        assert _objects(rows, "(₹ in Lakhs)")["items"] == []


def test_a_total_column_heading_may_name_the_object_or_purpose():
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]"]
    for total, paid in [("Total amount required for the Object", "Amount to be deployed from Net Proceeds"),
                        ("Estimated amount for the purpose", "To be deployed from the Net Issue Proceeds"),
                        ("Total Cost", "To be deployed from the proceeds of the Issue")]:
        rows = [["Particulars", total, paid, "Term loan"], ["Plant", "1,000.00", "600.00", "400.00"], gcp]
        assert _objects(rows, "(₹ in Lakhs)")["items"][0]["printed_amount"] == 600.0, total


def test_a_text_table_with_an_unnumbered_line_after_a_priced_row_is_refused():
    # A vertically centred serial and amount: the second object's first line reads as the first one's tail.
    page = ("Utilisation of Net Proceeds\n(₹ in lakhs)\nSr. No. Particulars Amount\n"
            "1. Funding working capital requirements of our Company 1,314.73\n"
            "Funding capital expenditure requirements of our Company towards\n"
            "2. Purchase of Plant and Machinery for the existing manufacturing 1,786.42\n"
            "facility at Pune\n3. General Corporate Purposes [●]\n")
    assert o._confirmed_text_table([(1, page), (2, page)]) is None


def test_a_word_left_broken_is_refused_and_the_quote_is_joined_with_the_label():
    gcp = ["General corporate purposes", "[●]"]
    head = ["Particulars", "Amount"]
    got = _objects([head, ["F unding of a plant at Unit B of the campus", "100.00"], gcp])
    assert got["items"] == []  # "funding" is printed nowhere whole, so the word cannot be joined
    pages = [(9, "Utilisation of Net Proceeds\n(₹ in million)\nThe funding plan\n")]
    got = o.read_objects_table(pages, lambda i: [[head, ["F unding of a plant at Unit B of the campus", "100.00"], gcp]])
    assert got["items"][0]["label"] == "Funding of a plant at Unit B of the campus"
    assert got["items"][0]["quote"].startswith("Funding")


def test_a_value_halfway_between_two_headings_is_never_given_to_one_of_them():
    # Shaded header cells: headings in columns 1, 3, 5, 7 and the values in 0, 2, 4, 6.
    rows = [["", "Particulars", "", "Amount Required", "", "From IPO Proceeds", "", "Internal Accruals", ""],
            ["Plant", "", "4,679.76", "", "990.00", "", "3,689.76", "", ""],
            ["General corporate purposes", "", "[●]", "", "[●]", "", "[●]", "", ""]]
    assert _objects(rows, "(₹ in Lakhs)")["items"] == []
def _obj(label, amount, unit="lakhs", quote=None):
    return {"label": label, "printed_amount": amount, "printed_unit": unit,
            "quote": quote or "%s %.2f" % (label, amount or 0)}


def test_a_conflict_is_told_to_readers_only_when_it_can_only_be_the_filing():
    ruled = [_obj("To fund purchase of side wall trailers", 884.75), _obj("Phase 2 of Smart Logistics Application", 71.37)]
    other = [_obj("Funding purchase of side wall trailers", 884.75), _obj("Phase 2 of Smart Up to Logistics Application", 71.5)]
    assert o.conflict_is_provable(ruled, other, 24, 94)
    assert not o.conflict_is_provable(ruled, other, 24, 24)
    assert not o.conflict_is_provable(ruled, other + [_obj("Working capital", 5.1)], 24, 94)
    assert not o.conflict_is_provable(ruled, [other[1], other[0]], 24, 94)
    assert not o.conflict_is_provable([_obj("Capex", 5.5, "crore")], [_obj("Capex", 549.67)], 1, 2)
    assert not o.conflict_is_provable([_obj("Capex", 885.0)], [_obj("Capex", 884.75)], 1, 2)
    cost = _obj("Capex", 1240.3, quote="Capex 1,240.30 40.10 1,200.20")
    assert not o.conflict_is_provable([_obj("Capex", 1200.2)], [cost], 24, 94)
    assert not o.conflict_is_provable([_obj("Capex", 1200.23)], [_obj("Capex", 1200.2)], 24, 94)
    assert not o.conflict_is_provable(ruled, other, 24, 25)


def test_a_share_count_whose_word_shares_wraps_under_it_is_read():
    # Krishna Buildspace RHP p3: "Up to 600,000 Equity" then "Shares of face value of ...".
    assert o._COUNT_RX.match("Up to 600,000 Equity 0.34").group(1) == "600,000"
    assert o._COUNT_RX.match("Up to 100 Equity").group(1) == "100"
    assert not o._COUNT_RX.match("Up to 100 Equity Linked Notes")


_ANNEXURE = """ANNEXURE A - DETAILS OF THE SHAREHOLDING OF THE SELLING SHAREHOLDERS
Promoter Selling Shareholders
1. Nik unj Parashar [●] Equity Shares aggregating up to ₹1,500.00 million 0.01 - November 12, 2026
TOTAL (A) [●] Equity Shares aggregating up to ₹1,500.00 million
Other Selling Shareholders
2. Um a Kollareddy [●] Equity Shares aggregating up to ₹75.00 million 15.29 - November 12, 2026
TOTAL (B) [●] Equity Shares aggregating up to ₹75.00 million
TOTAL (C = A + B) [●] Equity Shares aggregating up to ₹1,575.00
million"""
_ELSEWHERE = "Nikunj Parashar and Uma Kollareddy sell. Nikunj Parashar, Uma Kollareddy."


def test_the_annexure_gives_every_seller_as_the_document_spells_them():
    answer = o._annexure_sellers([(0, _ELSEWHERE), (538, _ANNEXURE)])
    assert [(r["name"], r["holderType"], r["amountInr"]) for r in answer["items"]] == [
        ("Nikunj Parashar", "PROMOTER", 1500000000.0), ("Uma Kollareddy", "OTHER", 75000000.0)]


@pytest.mark.parametrize("old, new", [
    ("2. Um a", "3. Um a"),  # a row is missing from the serial numbers
    ("₹75.00 million 15.29", "₹57.00 million 15.29"),  # a figure misread: the category total does not add up
    ("TOTAL (C = A + B)", "Subtotal"),  # the table's last total is not on the page
])
def test_an_annexure_its_totals_do_not_prove_publishes_no_seller(old, new):
    assert o._annexure_sellers([(0, _ELSEWHERE), (538, _ANNEXURE.replace(old, new))]) is None


def test_an_annexure_name_printed_nowhere_else_publishes_no_seller():
    assert o._annexure_sellers([(0, "Nikunj Parashar, Nikunj Parashar."), (538, _ANNEXURE)]) is None


# Monomark RHP p193-197: the titles alone, then each title again as a bulleted "Title:" with its text.
def _summarised(summary, bulleted, after=("OUR STRATEGIES",), between=()):
    rows = [_line("OUR COMPETITIVE STRENGTHS")] + [_line(t, x0=100 + 10 * n) for n, t in enumerate(summary)]
    rows += [_line(t, bold=False) for t in between]
    for title in bulleted:
        rows += [_line("• %s:" % title, x0=63), _line("We have built this over many years.", x0=77, bold=False)]
    rows += [_line(t, x0=63) for t in after]
    return o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: rows)["items"]


def test_a_list_printed_as_a_summary_and_again_with_its_text_is_read():
    titles = ["Experienced Promoters", "Diversified Sector Presence", "In-House Fabrication Facility"]
    squeezed = [titles[0], "DiversifiedSectorPresence", titles[2]]
    assert [i["text"] for i in _summarised(squeezed, titles)] == [
        "%s. We have built this over many years." % t for t in titles]


@pytest.mark.parametrize("bulleted", [
    ["Experienced Promoters", "Diversified Sector Presence"],  # one of the three never appears with its text
    ["Experienced Promoters", "Order Book", "In-House Fabrication Facility"],  # the lists disagree
])
def test_two_printings_that_disagree_publish_no_strength(bulleted):
    assert _summarised(["Experienced Promoters", "Diversified Sector Presence", "In-House Fabrication Facility"],
                       bulleted) == []


def test_a_lettered_table_row_under_the_last_strength_does_not_hide_the_list():
    titles = ["Experienced Promoters", "Diversified Sector Presence", "In-House Fabrication Facility"]
    after = ("A. HINDUSTAN ZINC LIMITED", "OUR BUSINESS STRATEGIES")  # Monomark's order book table
    assert len(_summarised(titles, titles, after=after)) == 3


@pytest.mark.parametrize("layout", [
    {"after": ("• Order Book:", "OUR STRATEGIES")},  # a fourth strength the summary left out
    {"after": ()},  # the list is never seen to close
    {"between": ("Strong Order Book",)},  # the summary stops on something that is not the first bulleted title
])
def test_a_summary_that_may_be_short_publishes_no_strength(layout):
    titles = ["Experienced Promoters", "Diversified Sector Presence", "In-House Fabrication Facility"]
    assert _summarised(titles, titles, **layout) == []


def test_a_seller_of_no_stated_class_is_not_counted_as_outside_the_promoter_group():
    # Airpro prospectus: "Deepak Jain HUF | Selling Shareholder" names no class of holder.
    sellers = [{"holderType": "PROMOTER", "sharesOffered": 260000, "quote": "Deepak Jain Promoter Selling Shareholder"},
               {"holderType": "OTHER", "sharesOffered": 80000, "classStated": False,
                "quote": "Jain Brothers HUF Selling Shareholder"}]
    offer = {"total": 340000, "fresh": 0, "ofs": 340000}
    assert post_issue_holding._sold_by_promoters(sellers, offer) is None
    assert post_issue_holding._sold_by_promoters(
        [sellers[0], {"holderType": "OTHER", "sharesOffered": 80000, "quote": "A Trust Other Selling Shareholder"}],
        offer) == 260000


def test_an_unnumbered_strength_ending_in_a_lead_in_is_not_dropped():
    got = _read_on(o.read_strengths, _B(72, "OUR STRENGTHS"),
                   _B(72, "Experienced promoter team here"), _P(72, "Our promoters lead the business."),
                   _B(72, "Diversified product portfolio today"), _P(72, "We sell many products."),
                   _B(72, "We hold the following certificates:"), _P(72, "Our plant is certified."),
                   _B(72, "OUR BUSINESS STRATEGY"))
    assert len(got["items"]) == 3


def test_two_chart_labels_after_the_first_strength_are_never_published_as_one():
    got = _read_on(o.read_strengths, _B(72, "OUR STRENGTHS"),
                   _B(72, "Strong growth in sales"), _B(250, "Sales over the years"),
                   _B(72, "Chart by year here"), _P(72, "Our sales have grown steadily."),
                   _B(72, "Experienced promoter team here"), _P(72, "Our promoters lead the business."),
                   _B(72, "Diversified product portfolio today"), _P(72, "We sell many products."),
                   _B(72, "OUR BUSINESS STRATEGY"))
    assert got["items"] == []


def _inline(x0, lead, rest):
    words = [{"text": w, "x0": x0 + 20 * k, "x1": x0 + 20 * k + 16, "bold": True, "italic": False}
             for k, w in enumerate(lead.split())]
    n = len(words)
    words += [{"text": w, "x0": x0 + 20 * (n + k), "x1": x0 + 20 * (n + k) + 16, "bold": False, "italic": False}
              for k, w in enumerate(rest.split())]
    return words


def _read_words(*rows):
    lines = []
    for top, row in enumerate(rows):
        words = row if isinstance(row, list) else [
            {"text": w, "x0": 58 + 20 * k, "x1": 74 + 20 * k, "bold": row[1], "italic": False}
            for k, w in enumerate(row[0].split())]
        lines.append({"words": words, "top": 20 * top, "bottom": 20 * top + 10})
    return o.read_strengths([(0, "\n".join(o._text(l) for l in lines))], lambda _i: lines)


def test_a_numbered_inline_title_list_under_strengths_is_read():
    # Yogiraj RHP page 138, Vishwas RHP page 148.
    got = _read_words(("SWOT ANALYSIS", True), ("STRENGTHS:", True),
                      _inline(58, "1. Experience in public projects:", "We work for government departments."),
                      ("This gives us a record.", False),
                      _inline(58, "2. Wide vendor base:", "We know our suppliers well."),
                      ("ACME LIMITED Page 137 of 325", False), ("WEAKENESS:", True))
    assert [i["text"] for i in got["items"]] == [
        "Experience in public projects. We work for government departments.",
        "Wide vendor base. We know our suppliers well."]


def test_a_numbered_inline_list_with_a_missing_number_gives_nothing():
    got = _read_words(("SWOT ANALYSIS", True), ("STRENGTHS:", True),
                      _inline(58, "1. Experience in public projects:", "We work for government departments."),
                      _inline(58, "3. Wide vendor base:", "We know our suppliers well."),
                      ("WEAKNESSES:", True))
    assert got["items"] == []


def test_an_unnumbered_inline_title_list_ends_at_the_future_plan():
    # Game Changers prospectus pages 163-164.
    got = _read_words(("OUR COMPETITIVE STRENGTHS", True),
                      _inline(58, "Deemed Manufacturing:", "We have six units making our fabrics."),
                      _inline(58, "International Tie-ups:", "We work with two global partners."),
                      ("OUR FUTURE PLAN", True))
    assert len(got["items"]) == 2


def test_an_inline_list_interrupted_by_another_bold_heading_gives_nothing():
    got = _read_words(("OUR COMPETITIVE STRENGTHS", True),
                      _inline(58, "Deemed Manufacturing:", "We have six units making our fabrics."),
                      _inline(58, "International Tie-ups:", "We work with two global partners."),
                      ("Skilled Management Team", True), ("Our people are experienced.", False),
                      ("OUR FUTURE PLAN", True))
    assert got["items"] == []


def test_a_numbered_inline_list_with_titles_not_in_bold_is_read():
    # Vishwas Refoils prospectus pages 148-149.
    got = _read_words(("Our Strength & Strategy", True), ("Strengths:", True),
                      ("1. Efficient supply network: The Company has a network.", False),
                      ("2. Strong regional presence: The Company is known locally.", False),
                      ("Strategy:", True))
    assert [i["text"] for i in got["items"]] == ["Efficient supply network. The Company has a network.",
                                                 "Strong regional presence. The Company is known locally."]


def test_a_last_numbered_item_in_another_form_leaves_no_short_list():
    got = _read_words(("SWOT ANALYSIS", True), ("STRENGTHS:", True),
                      _inline(58, "1. Experience in public projects:", "We work for government departments."),
                      _inline(58, "2. Wide vendor base:", "We know our suppliers well."),
                      ("3. Strong relations with our many", False), ("loyal customers: They buy again.", False),
                      ("WEAKNESSES:", True))
    assert got["items"] == []


def test_an_unnumbered_item_with_the_colon_outside_the_bold_leaves_no_short_list():
    got = _read_words(("OUR COMPETITIVE STRENGTHS", True),
                      _inline(58, "Deemed Manufacturing:", "We have six units making our fabrics."),
                      _inline(58, "International Tie-ups:", "We work with two global partners."),
                      _inline(58, "Skilled Team", ": Our people are experienced."),
                      ("OUR FUTURE PLAN", True))
    assert got["items"] == []


def test_a_bold_title_naming_opportunities_does_not_close_the_list():
    got = _read_words(("OUR COMPETITIVE STRENGTHS", True),
                      _inline(58, "Deemed Manufacturing:", "We have six units making our fabrics."),
                      _inline(58, "International Tie-ups:", "We work with two global partners."),
                      ("Growing Export Opportunities", True), ("We ship abroad.", False),
                      ("OUR FUTURE PLAN", True))
    assert got["items"] == []


def test_a_table_under_utilisation_proposed_schedule_of_net_proceeds_is_found():
    # Harit Industries RHP, page 129.
    pages = [(9, "UTILISATION, PROPOSED SCHEDULE OF IMPLEMENTATION AND DEPLOYMENT OF NET\nPROCEEDS\n(₹ in Lakhs)\n")]
    rows = [["Particulars", "Amount"], ["Repayment of certain loans", "4,878.00"], ["General corporate purposes", "[●]"]]
    assert o.read_objects_table(pages, lambda i: [rows])["items"][0]["printed_amount"] == 4878.0


def test_lettered_objects_lose_their_marker_and_breakdowns_of_a_priced_object_are_dropped():
    gcp = ["General corporate purposes", "[●]"]
    head = ["Particulars", "Amount"]
    # Aditya Creative: the lettered rows are the objects, under a heading that carries their first words.
    got = _objects([head, ["Funding working capital", "3,114.68"],
                    ["Funding the capital expenditure requirements for", ""],
                    ["a) the acquisition of machinery", "478.24"], ["b) acquisition of design software", "61.59"], gcp])
    assert [i["label"] for i in got["items"]][1:3] == [
        "Funding the capital expenditure requirements for the acquisition of machinery",
        "Funding the capital expenditure requirements for acquisition of design software"]
    # Excelsoft: "(A)" is a numbering, not part of the name.
    got = _objects([head, ["(A) Funding of a building", "617.66"], ["(B) Funding of upgrades", "395.11"], gcp])
    assert [i["label"] for i in got["items"]][:2] == ["Funding of a building", "Funding of upgrades"]
    # Integris: a. and b. split the object above them.
    rows = [head, ["1.", "Repayment of borrowings", "5,098.51"], ["a.", "Our wholly-owned Subsidiaries", "938.74"],
            ["b.", "Our step-down Subsidiaries", "4,159.77"], gcp]
    assert [i["printed_amount"] for i in _objects(rows)["items"]] == [5098.51, None]
    rows[1][1] = "Repayment of borrowings availed by:"
    assert _objects(rows)["items"][0]["label"] == ("Repayment of borrowings availed by: Our wholly-owned Subsidiaries; "
                                                   "Our step-down Subsidiaries")
    rows[3][2] = "4,000.00"  # the parts do not add up: what they are is unknown
    assert _objects(rows)["items"] == []


def test_after_a_refused_issue_column_a_plain_list_needs_each_amount_printed_twice_there():
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]", "[●]"]
    plain = [["Particulars", "Amount"], ["Plant", "4,679.76"], ["General corporate purposes", "[●]"]]
    pages = [(9, "Utilisation of Net Proceeds\n(₹ in Lakhs)\n")]
    columns = ["Particulars", "Amount Required", "From IPO Proceeds", "Internal Accruals", "Loan"]
    # 4,679.76 stands once, as the total cost: it may be what the object costs.
    cost = [columns, ["Plant", "4,679.76", "990.00", "3,000.00", "1.00"], gcp]
    got = o.read_objects_table(pages, lambda i: [cost, plain])
    assert got["items"] == [] and got["reason"] == "objects_issue_column_unreadable"
    # It stands as the total and again as the issue's part: the plain list states the issue amount.
    whole = [columns, ["Plant", "4,679.76", "4,679.76", "3,000.00", "1.00"], gcp]
    assert o.read_objects_table(pages, lambda i: [whole, plain])["items"][0]["printed_amount"] == 4679.76


def test_a_schedule_total_within_half_a_percent_of_the_issue_amount_counts_as_the_second_printing():
    # Airpro Technology RHP, page 90: 497.00 from the issue, 498.73 in the schedule.
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]", "[●]"]
    columns = ["Particulars", "Amount Required", "From IPO Proceeds", "Internal Accruals", "FY 2027"]
    plain = [["Particulars", "Amount"], ["Building", "497.00"], ["General corporate purposes", "[●]"]]
    pages = [(9, "Utilisation of Net Proceeds\n(₹ in Lakhs)\n")]
    near = [columns, ["Building", "498.73", "497.00", "1.58", "498.73"], gcp]
    assert o.read_objects_table(pages, lambda i: [near, plain])["items"][0]["printed_amount"] == 497.0
    far = [columns, ["Building", "501.00", "497.00", "3.00", "501.00"], gcp]  # 0.8%: two different figures
    assert o.read_objects_table(pages, lambda i: [far, plain])["items"] == []


def test_year_columns_that_add_up_to_the_figure_count_as_its_second_printing():
    # Airpro Technology RHP, page 90, object 4: 1,300.00 = 800.00 + 500.00.
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]", "[●]", "[●]"]
    columns = ["Particulars", "Amount Required", "From IPO Proceeds", "Internal Accruals", "FY 2026-27", "FY 2027-28"]
    plain = [["Particulars", "Amount"], ["Working capital", "1,300.00"], ["General corporate purposes", "[●]"]]
    pages = [(9, "Utilisation of Net Proceeds\n(₹ in Lakhs)\n")]
    row = [columns, ["Working capital", "3,471.62", "1,300.00", "2,171.62", "800.00", "500.00"], gcp]
    assert o.read_objects_table(pages, lambda i: [row, plain])["items"][0]["printed_amount"] == 1300.0
    plain[1][1] = "3,471.62"  # the total cost is printed once and no years add up to it
    assert o.read_objects_table(pages, lambda i: [row, plain])["items"] == []


def test_both_printings_must_stand_in_the_same_object_row():
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]", "[●]"]
    columns = ["Particulars", "Amount Required", "From IPO Proceeds", "Internal Accruals", "Loan"]
    refused = [columns, ["Plant", "4,679.76", "990.00", "3,000.00", "1.00"], gcp,
               ["Total", "4,679.76", "990.00", "3,000.00", "1.00"]]
    plain = [["Particulars", "Amount"], ["Plant", "4,679.76"], ["General corporate purposes", "[●]"]]
    head = "Utilisation of Net Proceeds\n(₹ in Lakhs)\n"
    # The total row repeats it, and the refused table is scanned from two heading pages.
    pages = [(9, head), (10, head), (11, head)]
    assert o.read_objects_table(pages, lambda i: {10: [refused], 11: [plain]}.get(i, []))["items"] == []


def test_a_refused_table_without_object_words_and_a_balance_column_do_not_vouch_for_a_total():
    gcp = ["General corporate purposes", "[●]", "[●]", "[●]", "[●]", "[●]"]
    head = "Utilisation of Net Proceeds\n(₹ in Lakhs)\n"
    pages = [(9, head)]
    plain = [["Particulars", "Amount"], ["Plant", "1,000.00"], ["General corporate purposes", "[●]"]]
    # "Balance to be incurred" repeats the cost; it is not the issue's share.
    columns = ["Particulars", "Total estimated cost", "Amount deployed till date", "Balance amount to be incurred",
               "Amount to be funded from Net Proceeds", "Internal accruals"]
    balance = [columns, ["Plant", "1,000.00", "-", "1,000.00", "600.00", "300.00"], gcp]
    assert o.read_objects_table(pages, lambda i: [balance, plain])["items"] == []
    # A table cut so that its figures have no words beside them still counts as refused.
    cut = [columns, ["1.", "Setting up plant", "", "", "", ""], ["", "", "1,000.00", "-", "600.00", "300.00"], gcp]
    assert o.read_objects_table(pages, lambda i: [cut, plain])["items"] == []


# Crystal Crop Protection, stored from its price band advert (OCR).
CRYSTAL = ("Our diversified portfolio includes () products for crop protection such as herbicides; and () seeds such "
           "as for field crops, vegetable crops and flowers THE EQUITY SHARES OF THE COMPANY WILL GET LISTED ON THE "
           "MAIN BOARDS OF BSE AND NSE.")


def test_lost_numerals_and_the_listing_banner_are_not_part_of_the_description():
    assert o._without_print_noise(CRYSTAL) == (
        "Our diversified portfolio includes products for crop protection such as herbicides; and seeds such "
        "as for field crops, vegetable crops and flowers.")


def test_the_price_band_advert_description_is_cleaned_too():
    import extract_filing as ef

    class Emit:
        fields = {}

        def put(self, name, value, *a, **k):
            self.fields[name] = value

        def __getattr__(self, _):
            return lambda *a, **k: None

    text = ("PRICE BAND ADVERTISEMENT\nOur Company manufactures () crop protection products and () seeds for field "
            "crops, vegetable crops and\nflowers THE EQUITY SHARES OF THE COMPANY WILL GET LISTED ON THE MAIN BOARDS "
            "OF BSE AND NSE.\nTHE OFFER IS BEING MADE THROUGH THE BOOK BUILDING PROCESS")
    emit = Emit()
    ef.extract_price_band_ad([(0, text)], emit)
    assert emit.fields["business_description"] == (
        "Our Company manufactures crop protection products and seeds for field crops, vegetable crops and flowers.")


@pytest.mark.parametrize("value", [
    "We are listed on NSE and BSE.",
    "We supply OEMs such as TATA, BHEL, NTPC and ONGC.",
    "Our three plants are each certified under ISO 9001, ISO 14001, ISO 45001.",
    "We serve customers such as TATA, BHEL, NTPC, ONGC, SAIL, GAIL.",
])
def test_capitals_in_a_sentence_are_kept(value):
    assert o._without_print_noise(value) == value


def _marked_strengths(*headings, marks=None):
    """A strengths section whose headings carry a number or bullet set left of the words."""
    def line(words, bold, top):
        return {"words": [{"text": t, "x0": x, "x1": x + 200, "bold": bold} for t, x in words], "top": top,
                "bottom": top + 10}

    lines = [line([("OUR COMPETITIVE STRENGTHS", 72)], True, 0)]
    for n, heading in enumerate(headings):
        mark = marks[n] if marks else "%d." % (n + 1)
        words = ([(mark, 72)] if mark else []) + [(heading, 90)]
        lines += [line(words, True, 20 + 40 * n), line([("We have built this over many years.", 90)], False, 30 + 40 * n)]
    lines.append(line([("OUR BUSINESS STRATEGY", 72)], True, 500))
    return [i["text"] for i in o.read_strengths([(0, "OUR COMPETITIVE STRENGTHS")], lambda _i: lines)["items"]]


@pytest.mark.parametrize("at", [0, 2, 3])
@pytest.mark.parametrize("bullet", [None, "•"])
def test_a_listed_strength_that_reads_as_a_table_head_refuses_the_whole_list(at, bullet):
    # E-strengths-table-like-heading: it used to be dropped, publishing the list one strength short.
    headings = ["A widely known consumer brand", "A wide distribution network", "An experienced management team",
                "A diversified product portfolio"]
    headings[at] = "Leadership as of today in our segment"
    assert _marked_strengths(*headings, marks=[bullet] * 4 if bullet else None) == []


def test_an_unmarked_table_head_inside_a_numbered_list_is_still_skipped():
    got = _marked_strengths("A widely known consumer brand", "Particulars of our capacity",
                            "An experienced management team", marks=["1.", None, "2."])
    assert [t.split(".")[0] for t in got] == ["A widely known consumer brand", "An experienced management team"]


def test_a_list_lettered_in_capitals_that_lost_a_heading_is_refused():
    headings = ["A widely known consumer brand", "A wide distribution network", "Leadership as of today in our segment",
                "A diversified product portfolio"]
    assert _marked_strengths(*headings, marks=["A.", "B.", "C.", "D."]) == []
