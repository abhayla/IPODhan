"""E-advert-reader-missed-lines: share, market-cap, P/E and lot facts printed on page 1 of an advert.

The lines are the OCR text of public price band advertisements of December 2026 (NSE RATIOS zips:
OSWALCABLE, SUPREET, TRANSLINE, CONCEPTIA).
"""
import pytest

import extract_filing
import ocr_pages

OSWAL = [
    "PRICE BAND: 100 TO 106 PER EQUITY SHARE OF FACE VALUE OF 5 EACH.",
    "THE PRICE TO EARNINGS RATIO (P/E) BASED ON DILUTED EPS FOR FISCAL 2026 FOR THE COMPANY AT THE UPPER END "
    "OF THE PRICE BAND IS AS HIGH AS 69.25 TIMES AND AT",
    "THE LOWER END OF THE PRICE BAND IS 65.33 TIMES AS COMPARED TO THE AVERAGE INDUSTRY PEER GROUP P/E RATIO "
    "OF 36.15 TIMES FOR FISCAL 2026",
    "Particulars At Floor Price of R100 per Equity Share At Cap Price of R106 per Equity Share",
    "Up to No. of Equity Shares of face value of5 each Up to Amount (R in million)*",
    "Fresh Issue Size 30,000,000 3,000.00 28,301,886 3,000.00",
    "Offer for Sale 12,736,000 1,273.60 12,736,000 1,350.02",
    "Total offer Size 42,736,000 4,273.60 41,037,886 4,350.02",
    "Post-Offer market capitalization of the Company 219,000,000 21,900.00 217,301,886 23,034.00",
]

FRESH_ONLY = [
    "PRICE BAND: R134.00 TO R142.00 PER EQUITY SHARE OF FACE VALUE OF R2 EACH.",
    "At Floor Price of R134.00 per Equity Share At Cap Price of R142.00 per Equity Share",
    "face value of R2 each (R in million) face value of R2 each (R in million)",
    "Fresh Issue 2,98,50,746 4,000.00 2,81,69,014 4,000.00",
    "Total Issue Size 2,98,50,746 4,000.00 2,81,69,014 4,000.00",
    "Post-lssue market capitalization of the Company 10,03,41,576 13,445.77 9,86,59,844 14,009.70",
]

SME = [
    "PRICE BAND: RS. 77/- TO RS. 81/- PER EQUITY SHARE OF FACE VALUE RS. 1O/- EACH",
    "THE FLOOR PRICE IS 7.7 TIMES OF THE FACE VALUE AND THE CAP PRICE IS 8.1 TIMES OF THE FACE VALUE.",
    "THE PRICE TO EARNING RATIO BASED ON DILUTED EPS FOR THE FINANCIAL YEAR ENDED ON MARCH 31. 2026",
    "AT THE FLOOR PRICE IS 8.98 TIMES AND AT THE CAP PRICE IS 9.45 TIMES.",
    "BIDS CAN BE MADE FOR A MINIMUM OF 3200 EQUITY SHARES AND N MULTIPLES OF 1600 EQUITY SHARES THEREAFTER.",
]


def fields(lines, segment="MAINBOARD"):
    out = extract_filing.run([(0, "\n".join(lines))], "PRICE_BAND_AD", "ad", segment=segment)["fields"]
    return {name: entry["value"] for name, entry in out.items()}


def test_offer_table_and_market_cap_row_give_shares_after_the_issue():
    got = fields(OSWAL)
    assert got["total_offer_shares_at_cap"] == 41037886
    assert got["post_offer_shares_at_cap"] == 217301886
    assert got["post_offer_shares_at_floor"] == 219000000
    assert got["market_cap_at_cap"] == pytest.approx(23034.00)


def test_headline_pe_is_read_with_each_end_of_the_band():
    got = fields(OSWAL)
    assert (got["pe_at_floor"], got["pe_at_cap"]) == (65.33, 69.25)


@pytest.mark.parametrize("old,new", [
    ("DILUTED EPS", "BASIC EPS"),        # the site computes on diluted EPS
    ("DILUTED EPS", "EPS"),              # basis not stated
    ("69.25", "89.25"),                  # does not stand to 65.33 as 106 stands to 100
])
def test_pe_stays_blank_without_a_proven_basis(old, new):
    got = fields([line.replace(old, new) for line in OSWAL])
    assert (got["pe_at_floor"], got["pe_at_cap"]) == (None, None)


def test_one_figure_stated_for_basic_and_diluted_eps_is_read():
    # A J Packaging price band advertisement, NSE RATIOS_AJPACK.zip, page 1.
    got = fields([
        "PRICE BAND: 175 TO 180 PER EQUITY SHARE OF FACE VALUE OF 10 EACH",
        "THE PRICE TO EARNING RATIO BASED ON BASIC AND DILUTED EPS FOR FY 2026 AT THE FLOOR PRICE (175) IS 17.16 "
        "TIMES AND AT THE CAP PRICE (180) IS 17.65 TIMES.",
    ], segment="SME")
    assert (got["pe_at_floor"], got["pe_at_cap"]) == (17.16, 17.65)


def test_an_older_years_table_row_does_not_displace_the_headline_pe():
    got = fields(OSWAL + ["Based on diluted EPS for Fiscal 2024 33.25 35.24"])
    assert (got["pe_at_floor"], got["pe_at_cap"]) == (65.33, 69.25)


def test_fresh_issue_only_table_has_a_total():
    got = fields(FRESH_ONLY)
    assert got["total_offer_shares_at_cap"] == 28169014
    assert got["post_offer_shares_at_cap"] == 98659844


def test_two_amounts_beside_two_share_counts_keep_the_share_counts():
    got = fields([
        "PRICE BAND: 252 TO 265 PER EQUITY SHARE OF FACE VALUE OF R2 EACH.",
        "Particulars At Floor Price ofR 252 per equity share At Cap Price ofR 265 per equity share",
        "Up to number of equity shares Up to amount R in million) Up to number Up to amount in million)",
        "Post offer market capitalisation 89,675,000 22,598.10 89,675,000 23,763.88",
    ])
    assert got["post_offer_shares_at_cap"] == 89675000
    assert got["market_cap_at_cap"] == pytest.approx(23763.88)


def test_sme_advert_band_lot_and_pe():
    got = fields(SME, segment="SME")
    assert (got["price_band_floor"], got["price_band_cap"], got["face_value"]) == (77, 81, 10)
    assert got["lot_size"] == 1600
    assert (got["pe_at_floor"], got["pe_at_cap"]) == (8.98, 9.45)


@pytest.mark.parametrize("read,number", [
    ("28,301,886", "28,301,886"),
    ("2,21.60,58,246", "2,21,60,58,246"),
    ("21 ,900.00", "21,900.00"),
    ("30,000,000 3,000.00", None),   # two cells
    ("100.006304.24", None),         # two amounts run together
    ("12 34", None),                 # nothing says these are one number
])
def test_a_cell_is_one_number_only_when_it_is_printed_as_one(read, number):
    assert ocr_pages.one_number(read) == number


class _Page:
    width, height = 500.0, 800.0

    def __init__(self, image_height, char_tops):
        self.images = [{"x0": 0, "x1": 500.0, "top": 800.0 - image_height, "bottom": 800.0}]
        self.chars = [{"text": "b", "top": top} for top in char_tops]


@pytest.mark.parametrize("image_height,char_tops,stamped", [
    (730.0, [4.0, 20.0], True),                      # newspaper scan with a header stamp
    (730.0, [float(t) for t in range(0, 800, 10)], False),  # searchable scan: text all over
    (40.0, [4.0, 20.0], False),                      # short cover page with a logo
])
def test_a_scanned_page_with_a_text_stamp_is_told_apart(image_height, char_tops, stamped):
    assert ocr_pages.text_layer_is_stamp(_Page(image_height, char_tops)) is stamped


SHRIRAM = [
    "(Rs in lakhs)",
    "PRICE BAND: 52/- TO 57/- PER EQUITY SHARE OF FACE VALUE OF 10/- EACH.",
    "OUR PROMOTERS: ANUP RAMAVTAR GOYAL, NITESH CHAUDHARI, AMAN ANUP GOYAL. ORIENT DEALTRADE PRIVATE LIMITED "
    "AND GRETA INDUSTRIES PTE LIMITED",
    "Fresh Issue 2,12,00,000 11,019.00 2,12,00,000 12,079.00",
    "Offerfor Sale 52,00,000 2,704.00 52,00,000 2,964.00",
    "Total Offer Size 2,64,00,000 13,723.00* 2,64,00,000 15,043.00*",
]


def test_a_table_in_lakhs_proves_its_share_counts():
    got = fields(SHRIRAM)
    assert got["ofs_shares"] == 5200000
    assert got["total_offer_shares_at_cap"] == 26400000


def test_promoters_joined_by_a_misread_comma_are_left_blank():
    assert fields(SHRIRAM)["promoter_names"] is None


def test_the_total_row_proves_itself_when_the_fresh_row_is_unreadable():
    got = fields([
        "(Rs in million)",
        "PRICE BAND: 93.00 TO 98.00 PER EQUITY SHARE OF FACE VALUE OF R2 EACH.",
        "Fresh Issue 12.90,58 1 79 12,000.00 1224.72195 12,000.00",
        "Offer for Sale 23,75,80,633 22.095.00 22,54,59,169 22.095.00",
        "Total Offer Size 36,66,38,812 34,095.00 34,79,31,364 34,095.00",
    ])
    assert got["ofs_amount"] == pytest.approx(22095.0)
    assert got["ofs_shares"] is None  # a fixed amount: the share count depends on the price
    assert got["total_offer_shares_at_cap"] == 347931364


class _Engine:
    text_score = 0.5

    def text_recognizer(self, crops):
        return [("BIDS" if crop[0, 0] == 1 else "", 0.9 if crop[0, 0] == 1 else 0.0) for crop in crops], 0.0


def test_a_line_the_angle_classifier_turned_over_is_read_as_printed(monkeypatch):
    np = pytest.importorskip("numpy")
    printed = np.array([[1, 2], [3, 4]])
    turned = printed[::-1, ::-1]
    monkeypatch.setattr(ocr_pages, "split_word_spans", lambda crop: [(0, 2)])
    out = ocr_pages._turned_lines(_Engine(), [printed], [turned], [(0, [(0, 2)], 2.0)], [("", 0.0)])
    assert out[0][0] == [("BIDS", 0.9)]


@pytest.mark.parametrize("multiple", ["1 600", "16OO", "1500", None])
def test_an_sme_two_lot_minimum_is_never_stored_as_the_lot(multiple):
    tail = "." if multiple is None else " AND IN MULTIPLES OF %s EQUITY SHARES THEREAFTER." % multiple
    lines = SME[:-1] + ["BIDS CAN BE MADE FOR A MINIMUM OF 3200 EQUITY SHARES" + tail]
    assert fields(lines, segment="SME")["lot_size"] is None


@pytest.mark.parametrize("total", ["34,79,81,364", "34,78,31,364"])
def test_a_misread_total_is_not_proven_by_its_own_row(total):
    got = fields([
        "(Rs in million)",
        "PRICE BAND: 93.00 TO 98.00 PER EQUITY SHARE OF FACE VALUE OF R2 EACH.",
        "Fresh Issue 12.90,58 1 79 12,000.00 1224.72195 12,000.00",
        "Offer for Sale 23,75,80,633 22.095.00 22,54,59,169 22.095.00",
        "Total Offer Size 36,66,38,812 34,095.00 %s 34,095.00" % total,
    ])
    assert got["total_offer_shares_at_cap"] is None
