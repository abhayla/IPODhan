"""#545 — a prospectus (RHP / DRHP) names its promoters, and the extractor must emit them.

Every SEBI ICDR offer document prints "OUR PROMOTERS: A, B AND C" on its cover.
Before this fix only `extract_price_band_ad` read that line, so an IPO whose
only filings were an RHP and a DRHP ended with zero `promoters` rows (staging
2026-09-26: 59 of 91 COMPLETED RHP/DRHP documents belong to IPOs with no
promoter row at all).

The fixtures are the first three pages of four REAL documents copied from the
staging document store (see each sibling .meta.json): MAINBOARD RHP + DRHP of
the same issuer, a MAINBOARD RHP whose promoter line wraps onto a second line,
and an SME RHP. Read with `run()`, the same entry the CLI uses.
"""

import json
import os

import pytest

import extract_filing
from extract_filing import run

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "extractor")


def load(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as handle:
        return [tuple(page) for page in json.load(handle)]


CASES = [
    ("a-one-steels-india-ltd-rhp-cover-pages.json", "RHP", "MAINBOARD",
     ["Sandeep Kumar", "Sunil Jallan", "Krishan Kumar Jalan"]),
    ("a-one-steels-india-ltd-drhp-cover-pages.json", "DRHP", "MAINBOARD",
     ["Sandeep Kumar", "Sunil Jallan", "Krishan Kumar Jalan"]),
    # Page 0 wraps the third name onto the next line ("... IRAKI AND" / "IBRARULHAQ
    # INAMULHAQ IRAKI"); a reader that stops at the line end loses a promoter.
    ("german-green-steel-and-power-ltd-rhp-cover-pages.json", "RHP", "MAINBOARD",
     ["Inamulhaq Shamsulhaq Iraki", "Abdulhaq Shamsulhaq Iraki", "Ibrarulhaq Inamulhaq Iraki"]),
    ("green-asia-impex-ltd-rhp-cover-pages.json", "RHP", "SME",
     ["Pasupuleti Venkata Ramarao", "Pasupuleti Meenakshi"]),
    # #545 round 3: large-issuer covers print "PROMOTERS OF OUR COMPANY:" and
    # "THE PROMOTERS OF OUR COMPANY:" (names hand-read off each PDF's cover page).
    ("moneyview-ltd-rhp-cover-pages.json", "RHP", "MAINBOARD",
     ["Puneet Agarwal", "Sanjay Aggarwal", "Sushma Abburi"]),
    ("acevector-ltd-rhp-cover-pages.json", "RHP", "MAINBOARD",
     ["Kunal Bahl", "Rohit Kumar Bansal", "Starfish I Pte. Ltd."]),
]


@pytest.mark.parametrize("fixture,doc_type,segment,expected", CASES)
def test_prospectus_emits_every_promoter_named_on_the_cover(fixture, doc_type, segment, expected):
    out = run(load(fixture), doc_type, fixture, segment)
    field = out["fields"]["promoter_names"]
    assert field["value"] == expected
    assert field["page"] is not None
    assert out["fields"]["promoter_name"]["value"] == expected[0]


def test_no_promoter_line_is_a_named_null_not_a_guess():
    pages = [(0, "RED HERRING PROSPECTUS\nSome Company Limited\nTHE OFFER")]
    out = run(pages, "RHP", "synthetic", "MAINBOARD")
    field = out["fields"]["promoter_names"]
    assert field["value"] is None


def test_promoter_names_with_ampersand_or_slash_are_kept():
    # #545 round 2: a firm or joint promoter name was silently dropped.
    from extract_filing import promoter_names_from_statement
    assert promoter_names_from_statement("SUNIL JALLAN, JALLAN & SONS AND A/B HOLDINGS") == [
        "Sunil Jallan", "Jallan & Sons", "A/B Holdings"]


@pytest.mark.parametrize("line", [
    "OUR PROMOTERS: PUNEET AGARWAL AND SUSHMA ABBURI",
    "OUR PROMOTER: PUNEET AGARWAL AND SUSHMA ABBURI",
    "PROMOTERS OF OUR COMPANY: PUNEET AGARWAL AND SUSHMA ABBURI",
    "THE PROMOTERS OF OUR COMPANY: PUNEET AGARWAL AND SUSHMA ABBURI",
    "PROMOTER OF OUR COMPANY: PUNEET AGARWAL AND SUSHMA ABBURI",
    "PROMOTERS OF THE COMPANY: PUNEET AGARWAL AND SUSHMA ABBURI",
    "OUR PROMOTERS ARE PUNEET AGARWAL AND SUSHMA ABBURI",
    "PROMOTERS OF OUR COMPANY - PUNEET AGARWAL AND SUSHMA ABBURI",
])
def test_every_cover_wording_of_the_promoter_statement_is_read(line):
    # #545 round 3: the class is the statement's WORDING, not two strings.
    from extract_filing import read_cover_promoters
    cover = "\n".join(["RED HERRING PROSPECTUS", line, "THE OFFER"])
    names, page = read_cover_promoters([(0, cover)])
    assert names == ["Puneet Agarwal", "Sushma Abburi"]
    assert page == 0


def test_table_of_contents_heading_is_not_a_promoter_statement():
    from extract_filing import read_cover_promoters
    toc = "\n".join(["OUR PROMOTERS AND PROMOTER GROUP ........................ 305",
                     "DIVIDEND POLICY ...... 308"])
    assert read_cover_promoters([(0, toc)]) == ([], None)


def test_mixed_case_prose_about_promoters_is_not_a_statement():
    # The "ARE" form is read only off an upper-case cover line; body prose is not a list.
    from extract_filing import read_cover_promoters
    prose = "Our Promoters are also Directors"
    assert read_cover_promoters([(0, prose)]) == ([], None)


@pytest.mark.parametrize("line", [
    "OUR PROMOTER-GROUP ENTITIES",
    "Our Promoters - also Directors",
])
def test_hyphenated_or_mixed_case_dash_line_is_not_a_statement(line):
    # #545 r1 review: the dash form matched inside "PROMOTER-GROUP" and yielded a
    # promoter "Group Entities". A separator dash stands apart from the word, and the
    # dash form, like the ARE/IS form, is read only off an upper-case cover line.
    from extract_filing import read_cover_promoters
    assert read_cover_promoters([(0, line)]) == ([], None)


# Item 46 (OD-165, OD-158): a cover that STATES "OUR COMPANY DOES NOT HAVE AN
# IDENTIFIABLE PROMOTER" is a stated absence, not a miss. Real text: NSE RHP
# pages 0-2 (tests/fixtures/cover-block/nse-rhp-cover-no-identifiable-promoter.txt).
COVER_BLOCK = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "cover-block")


def load_text_pages(name):
    with open(os.path.join(COVER_BLOCK, name), encoding="utf-8") as handle:
        raw = handle.read()
    out = []
    for chunk in raw.split("<<<PAGE "):
        if chunk.strip():
            head, _, body = chunk.partition(">>>")
            out.append((int(head), body.lstrip("\r\n")))
    return out


def test_a_cover_stating_no_identifiable_promoter_is_a_stated_absence():
    out = run(load_text_pages("nse-rhp-cover-no-identifiable-promoter.txt"), "RHP", "nse", "MAINBOARD")
    for name in ("promoter_names", "promoter_name"):
        field = out["fields"][name]
        assert field["value"] is None
        assert field["check"]["detail"] == "promoters_issuer_states_no_identifiable_promoter"
        assert field["state"] == "STATED_NOT_PRINTED"
        assert field["page"] == 0


def test_the_no_identifiable_promoter_sentence_in_body_prose_is_not_a_cover_statement():
    # Only the cover counts: the same sentence deep in the body (NSE p287) never
    # turns a cover miss into a stated absence.
    pages = [(0, "RED HERRING PROSPECTUS\nSome Company Limited")] + [(i, "") for i in range(1, 9)] + \
        [(9, "Our Company does not have any identifiable promoter as on the date of this Red Herring Prospectus.")]
    field = run(pages, "RHP", "synthetic", "MAINBOARD")["fields"]["promoter_names"]
    assert field["check"]["detail"] == "our_promoters_statement_not_on_cover"
    assert field["state"] == "MISSED"


# The cover statement as pdfplumber prints it: the second line is indented, and may cut a name in two.
@pytest.mark.parametrize("cover, expected", [
    ("  OUR PROMOTERS: ANUP RAMAVTAR GOYAL, NITESH CHAUDHARI, AMAN ANUP GOYAL, ORIENT DEALTRADE PRIVATE\n"
     "                                  LIMITED AND GRETA INDUSTRIES PTE LIMITED\n  INITIAL PUBLIC OFFERING",
     ["Anup Ramavtar Goyal", "Nitesh Chaudhari", "Aman Anup Goyal", "Orient Dealtrade Private Limited",
      "Greta Industries Pte Limited"]),
    ("THE PROMOTERS OF OUR COMPANY ARE NIKUNJ PARASHAR, MRIDUL BABBAR AND MANOJ\n"
     "                              KANHAIYALAL AGRAWAL\n  INITIAL PUBLIC OFFER",
     ["Nikunj Parashar", "Mridul Babbar", "Manoj Kanhaiyalal Agrawal"]),
    ("  OUR PROMOTERS: SANDIP MOHANBHAI SORATHIA, PANKAJBHAI\n"
     "      HARIBHAI BHANDERI AND JAYANTIBHAI CHANABHAI SORATHIA.\n   \n",
     ["Sandip Mohanbhai Sorathia", "Pankajbhai Haribhai Bhanderi", "Jayantibhai Chanabhai Sorathia"]),
])
def test_an_indented_wrap_line_is_read_to_the_end(cover, expected):
    from extract_filing import read_cover_promoters
    assert read_cover_promoters([(0, cover)])[0] == expected


@pytest.mark.parametrize("cover", [
    "OUR PROMOTERS: ARUN GUPTA, AMITA GUPTA AND",
    "OUR PROMOTERS: NIKUNJ PARASHAR, MRIDUL BABBAR LAKSHAY DANG. SAURABH AVINASH PATIL AND ANKIT KUMAR",
])
def test_a_list_that_cannot_be_read_whole_is_left_blank(cover):
    from extract_filing import read_cover_promoters
    assert read_cover_promoters([(0, cover)]) == ([], 0)


@pytest.mark.parametrize("fixture", ["rkfal-sme-rhp.json", "rkfal-sme-drhp.json"])
def test_a_stray_stop_inside_one_name_does_not_blank_the_list(fixture):
    from extract_filing import read_cover_promoters
    path = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "cover-block", fixture)
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    pages = data["pages"] if isinstance(data, dict) else data
    pages = [tuple(p) if isinstance(p, list) else (i, p) for i, p in enumerate(pages)]
    assert len(read_cover_promoters(pages)[0]) == 4


def test_a_following_heading_is_not_glued_to_the_last_name():
    from extract_filing import read_cover_promoters
    cover = "OUR PROMOTERS: A KUMAR AND C GUPTA\n   GENERAL RISKS\n"
    assert read_cover_promoters([(0, cover)])[0] == ["A Kumar", "C Gupta"]


# The covers below are copied from the filings of current IPOs (row E-promoter-names-left).
def read(cover):
    return extract_filing.read_cover_promoters([(0, cover)])[0]


def test_an_upper_case_list_under_a_bare_heading_is_read():
    cover = ("PROMOTERS OF OUR COMPANY\n"
             "MR. SANJEEV KUMAR WATRANA, MR. RAJEEV KUMAR WATRANA AND MRS. NEHA WATRANA\n"
             "DETAILS OF THE ISSUE")
    assert read(cover) == ["Mr. Sanjeev Kumar Watrana", "Mr. Rajeev Kumar Watrana", "Mrs. Neha Watrana"]


def test_a_numbered_list_under_a_bare_heading_is_read():
    cover = ("NAMES OF THE PROMOTERS OF THE COMPANY\n(I) RAJ KUMAR AGRAWAL AND (II) MEGHA AGRAWAL\n"
             "DETAILS OF OFFER TO PUBLIC")
    assert read(cover) == ["Raj Kumar Agrawal", "Megha Agrawal"]
    mixed = ("PROMOTERS OF THE COMPANY\n(i) Ravindra Ganesh Nene; (ii) Rohan Ravindra Nene;\n"
             "(iii) Yogesh Ganesh Deshmukh; (iv) Prasanna Vinayak Date; and (v) Madhura Rohan Nene\n"
             "DETAILS OF OFFER TO PUBLIC")
    assert read(mixed) == ["Ravindra Ganesh Nene", "Rohan Ravindra Nene", "Yogesh Ganesh Deshmukh",
                           "Prasanna Vinayak Date", "Madhura Rohan Nene"]


def test_a_bare_heading_over_a_table_or_prose_gives_nothing():
    assert read("PROMOTERS OF OUR COMPANY\nName Shares held\nDETAILS OF THE ISSUE") == []
    assert read("PROMOTERS OF OUR COMPANY\nRAM KUMAR AND SITA DEVI\nSOMETHING ELSE") == []


def test_the_state_as_promoter_is_one_name_as_the_cover_prints_it():
    state = "President of India, acting through the Ministry of Coal, Government of India"
    cover = ("OUR PROMOTERS: PRESIDENT OF INDIA, ACTING THROUGH THE MINISTRY OF COAL, GOVERNMENT OF INDIA\n"
             "AND COAL INDIA LIMITED\nDETAILS OF THE OFFER")
    assert read(cover) == [state, "Coal India Limited"]
    ocr = ("OUR PROMOTERS: PRESIDENT OF INDIA, ACTING THROUGH THE MINISTRY OF COAL. GOVERNMENT OF INDIAAND "
           "COAL INDIA LIMITED")
    assert read(ocr) == [state, "Coal India Limited"]


def test_a_state_promoter_in_an_unread_wording_is_not_shown_in_pieces():
    assert read("OUR PROMOTERS: THE GOVERNOR OF GUJARAT, ACTING THROUGH THE ENERGY DEPARTMENT AND GSPL LIMITED") == []


def test_a_comma_read_as_a_full_stop_at_a_line_end_does_not_cut_the_list():
    cover = ("PROMOTERS OF OUR COMPANY: HARDIK SAVLA, PRITESH SHAH, RUSHABH SAVLA.\n"
             "KIRTIKUMAR GALA AND PRITESH SHAH HUF\nThe ISSUE")
    assert read(cover) == ["Hardik Savla", "Pritesh Shah", "Rushabh Savla", "Kirtikumar Gala", "Pritesh Shah Huf"]


def test_an_and_glued_before_an_honorific_is_split():
    cover = "OUR PROMOTERS: MR. NARENDRA CHORDIA, MR. GAURAV CHORDIAAND MS. KIRTI"
    assert read(cover) == ["Mr. Narendra Chordia", "Mr. Gaurav Chordia", "Ms. Kirti"]


def test_a_promoter_with_brackets_in_its_name_is_not_dropped():
    cover = "OUR PROMOTERS: RITESH AGARWAL, RA HOSPITALITY HOLDINGS (CAYMAN) AND SVF INDIA HOLDINGS (CAYMAN) LIMITED"
    assert read(cover) == ["Ritesh Agarwal", "Ra Hospitality Holdings (Cayman)",
                           "Svf India Holdings (Cayman) Limited"]


PAPTECH = ("PROMOTERS OF OUR COMPANY: HARDIK SAVLA, PRITESH SHAH, RUSHABH SAVLA.\n"
           "KIRTIKUMAR GALA AND PRITESH SHAH HUF\nThe ISSUE")


def advert_names(text):
    emit = extract_filing.Emitter("advert.pdf")
    extract_filing.extract_price_band_ad([(0, text)], emit, segment="SME")
    return emit.fields["promoter_names"].get("value")


def test_the_advert_reads_the_rest_of_an_unfinished_list():
    assert advert_names(PAPTECH) == ["Hardik Savla", "Pritesh Shah", "Rushabh Savla", "Kirtikumar Gala",
                                     "Pritesh Shah Huf"]
    wrapped = "OUR PROMOTERS: RAM KUMAR, SITA DEVI AND\nGITA DEVI\nINITIAL PUBLIC ISSUE"
    assert advert_names(wrapped) == ["Ram Kumar", "Sita Devi", "Gita Devi"]


@pytest.mark.parametrize("following", ["The Issue", "BASIS OF ALLOTMENT AND LISTING DATES", "INITIAL PUBLIC ISSUE"])
def test_the_advert_takes_no_other_copy_into_a_finished_list(following):
    text = "OUR PROMOTERS: RAM KUMAR AND SITA DEVI\n" + following
    assert advert_names(text) == ["Ram Kumar", "Sita Devi"]


@pytest.mark.parametrize("text", [
    "OUR PROMOTERS: ARUN GOYAL AND NEPTUNE\nLEISURE & HOLIDAYS PRIVATE LIMITED",
    "OUR PROMOTERS: RAM KUMAR, SITA DEVI AND SUDHIR\nDHIRENDRA PILGAONKAR",
    "OUR PROMOTERS: RAM KUMAR,\nThis is an advertisement only",
])
def test_an_advert_list_whose_end_cannot_be_told_is_blank(text):
    assert advert_names(text) is None


@pytest.mark.parametrize("following", ["TERMS AND CONDITIONS", "DETAILS OF THE ISSUE AND LISTING",
                                       "RISK FACTORS AND BASIS FOR ISSUE PRICE", "BID OPENING AND CLOSING DATES",
                                       "BASIS OF ALLOTMENT AND LISTING DATES", "ASBA PROCESS AND UPI MANDATE"])
def test_a_list_ending_in_a_full_stop_does_not_take_the_next_heading(following):
    cover = "OUR PROMOTERS: RAM KUMAR, SITA DEVI.\n" + following
    assert read(cover) == ["Ram Kumar", "Sita Devi"]
    assert advert_names(cover) is None  # no closing AND: the advert proves nothing, the cover states the list


@pytest.mark.parametrize("body", ["OUR COMPANY DOES NOT HAVE AN IDENTIFIABLE PROMOTER", "RAM KUMAR\nSITA DEVI"])
def test_a_bare_heading_over_anything_but_a_separated_list_gives_nothing(body):
    assert read("PROMOTERS OF OUR COMPANY\n" + body + "\nDETAILS OF THE ISSUE") == []


@pytest.mark.parametrize("text", [
    "PROMOTERS OF OUR COMPANY: HARDIK SAVLA, PRITESH SHAH, RUSHABH SAVLA\nThe ISSUE",  # OCR lost the second line
    "OUR PROMOTERS: SANJAY KUNDALIYA, NAVITA KUNDALIYA AND RISHI MAHESHWARI &\nINITIAL PUBLIC ISSUE",
])
def test_an_advert_list_left_open_is_blank(text):
    assert advert_names(text) is None


def test_a_closed_advert_list_with_the_state_or_an_honorific_is_read():
    state = ("OUR PROMOTERS: PRESIDENT OF INDIA, ACTING THROUGH THE MINISTRY OF COAL, GOVERNMENT OF INDIAAND "
             "COAL INDIA LIMITED\nINITIAL PUBLIC OFFERING")
    assert advert_names(state)[-1] == "Coal India Limited"
    glued = "OUR PROMOTERS: MR. NARENDRA CHORDIA, MR. GAURAV CHORDIAAND MS. KIRTI\nDETAILS OF THE ISSUE"
    assert advert_names(glued)[-1] == "Ms. Kirti"
