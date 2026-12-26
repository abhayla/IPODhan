"""E-advert-about-garbled: the About paragraph of a price band advertisement is the whole paragraph or nothing."""
import extract_filing

# Oravel Stays: a risk factor line opens like the business paragraph.
RISK = [
    "Our Company is involved in legal proceedings with Zostel arising from a materially adversely affect our business,",
    "results of operations and financial proposed acquisition that did not materialize.",
]
# Crystal Crop: the advertisement prints no full stop after the paragraph.
WHOLE = [
    "We are a crop solutions company with agrochemicals and seeds at the core of our offerings, and we sell seeds such as for",
    "field crops, vegetable crops and flowers",
    "THE OFFER IS BEING MADE THROUGH THE BOOK BUILDING PROCESS IN ACCORDANCE WITH REGULATION 6(1) OF THE SEBI ICDR REGULATIONS.",
]


def about(lines):
    return extract_filing.run([(0, "\n".join(lines))], "PRICE_BAND_AD", "ad",
                              segment="MAINBOARD")["fields"]["business_description"]


def test_risk_factor_text_is_never_the_about_paragraph():
    got = about(RISK)
    assert got["value"] is None and got["check"]["detail"] == "description_is_risk_text"


def test_a_paragraph_closed_by_the_offer_line_is_whole_without_a_full_stop():
    assert about(WHOLE)["value"].endswith("vegetable crops and flowers")


def test_a_paragraph_longer_than_the_read_window_is_not_published_cut():
    lines = ["Our Company is engaged in many lines of business."] + ["It makes parts for tractors and"] * 9
    got = about(lines)
    assert got["value"] is None and got["check"]["detail"] == "description_cut_short"


def test_a_paragraph_that_ends_a_sentence_inside_the_window_is_read():
    lines = ["Our Company is engaged in making parts."] + ["It sells them across India."] * 9
    assert about(lines)["value"].startswith("Our Company is engaged in making parts.")
