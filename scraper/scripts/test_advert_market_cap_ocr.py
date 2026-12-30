"""Row E-advert-holding-shares-borrowings: two market-capitalisation rows the advert reader missed, as OCR read
them (Encube Ethicals and Carlsberg India, December 2026)."""
import advert_market_cap as A

ENCUBE = [
    "Particulars At Floor Price of #625 per Equity Share At Cap Price of 7657 per Equity Share",
    "Up to No. of Equity Shares of face value of each Up to Amount x in Milion) Up to No. of Equity Shares Up to Amount Rin Million)",
    "Offer for Sale 45,293,341 28,300 43086,594 28,300",
    "Post-Offer market capitalization 304,926240 190,579 304,926,240 200,337",
]
CARLSBERG = [
    "Particulars At Floor Price of 404/- each At Cap Price of 425/- each",
    "Upto No. of Equity Shares of Face Value 1 each Upto amount x in Million) Upto No. of Equity Shares Upto amount R in Million)",
    "Offer For Sale 86.418,887 34,913.23 86.418.887 36.728.03",
    "Post Offer Market Capitalisaton of our Company 576,125.910 232,754.87 576,125.910 244,853.51",
]


def _read(lines, floor, cap):
    row = len(lines) - 1
    assert A.LABEL_RX.search(lines[row])
    return A.read_row(lines, row, floor, cap)


def test_a_unit_ocr_misspells_still_proves_the_row():
    assert _read(ENCUBE, 625, 657) == ("million", {"floor": (304926240, 190579.0), "cap": (304926240, 200337.0)})


def test_capitalisation_with_a_dropped_letter_is_the_row():
    assert _read(CARLSBERG, 404, 425) == ("million", {"floor": (576125910, 232754.87), "cap": (576125910, 244853.51)})
