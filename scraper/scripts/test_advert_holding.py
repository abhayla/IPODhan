"""The price band advert's promoter holding (rows E-advert-holding-shares-borrowings and
E-advert-promoter-holding-one-person). Page text copied from the OCR of real adverts: Oswal Cables
(Financial Express, 22 December 2026, page 3) and Encube Ethicals."""
import extract_filing as E
import post_issue_holding as P

OSWAL = """2. Our Company has received intimations dated December 11, 2026
15 3. Aggregate pre-Offer shareholding of our Promoters, our Promoter Group and additional Top 10 Shareholders
Pre-Offer Post-Offer shareholding(1)
S. At the lower end of the Price Band (100) At the upper end of the Price Band (106)
1. Puneet Talera 57,404,226 30.37 57,404,226 26.21 57,404,226 26.42
2. Gaurav Talera 57,404,226 30.37 57,404,226 26.21 57,404,226 26.42
Total (A) 114,808,452 60.74 114,808,452 52.42 114,808,452 52.83
Promoters' Group
3. Manak Chand Talera 15,750,000 8.33 10,816,234 4.94 10,816,234 4.98
Total (B) 60,984,000 32.26 48,248,000 22.03 48,248,000 22.20
Additional top 10 shareholders (other than our Promoters and members of the Promoter Group)
9. Malabar India Fund Limited 5,471,699 2.90 5,471,699 2.50 5,471,699 2.52
Total (A+B+C) 189,000,000 100.00 176,264,000 80.49 176,264,000 81.11"""

ENCUBE = """46 3. The aggregate pre-Offer and post-Offer shareholding
No Name of the Shareholder At the lower end of the price band (R625) At the upper end of the price band (R657)
Promoter
Mehul Madhusudan Shah 186,476.100 61.15 157,187.428 51.55 158,614,410 52.02
Sub-total (A) 186,476,100 61.15 157,187,428 51.55 158,614,410 52.02
Members of the Promoter Group
Niti Shah 28,346,400 9.30 28,346.400 9.30 28,346,400 9.30
Sub-total (B) 59,391,300 19.48 59,391300 19.48 59,391,300 19.48
Public Shareholders (top 10 Shareholders)
Sub-total (C) 57,489,090 18.85 41,484,421 13.60 42,264,186 13.86
Total (A+B+C+D) 304,926,240 100.00 304,926,240 100.00 304,926,240 100.00"""


# The fresh-issue row of the same advert: 30,000,000 shares at the floor, 28,301,886 at the cap.
FRESH = "(Rs. in million)\nFresh Issue 30,000,000 3,000.00 28,301,886 3,000.00"


def fields(text, price="PRICE BAND: 100 TO 106 PER EQUITY SHARE OF FACE VALUE OF 5 EACH.",
           promoters="OUR PROMOTERS: PUNEET TALERA AND GAURAV TALERA", fresh=FRESH):
    emit = E.Emitter("advert.pdf")
    E.extract_price_band_ad([(0, "%s\n%s\n%s" % (promoters, price, fresh)), (2, text)], emit)
    return emit.fields


def value(out, name):
    return (out.get(name) or {}).get("value")


def test_oswal_holding_is_the_total_of_promoters_and_group_not_one_persons_row():
    out = fields(OSWAL)
    assert value(out, "promoter_group_holding_pre_pct") == 93.0
    assert value(out, "promoter_group_holding_post_pct_at_floor") == 74.45
    assert value(out, "promoter_group_holding_post_pct_at_cap") == 75.03
    assert value(out, "promoter_holding_post_pct_at_cap") == 52.83
    # 60.74% promoters + 32.26% group = 93.00%: the count covers the same holders.
    a, b = P.advert_table([(2, OSWAL)])["promoters"], P.advert_table([(2, OSWAL)])["group"]
    assert value(out, "promoter_shares_held") == a[0][0] + b[0][0]
    assert value(out, "promoter_shares_held") > 114808452


def test_a_price_band_never_gives_one_figure_after_the_issue():
    assert value(fields(OSWAL), "promoter_group_holding_post_pct") is None


def test_one_price_adds_no_after_issue_figure_from_an_advert():
    out = fields(OSWAL, price="PRICE BAND: 106 TO 106 PER EQUITY SHARE OF FACE VALUE OF 5 EACH.")
    assert value(out, "promoter_group_holding_post_pct") is None


def test_encube_sub_totals_with_ocr_marks_are_read():
    table = P.advert_table([(2, ENCUBE)])
    assert [P.advert_group_pct(table, i) for i in range(3)] == [80.63, 71.03, 71.5]


def test_without_the_total_rows_one_persons_row_is_not_saved():
    rows_only = "\n".join(line for line in OSWAL.split("\n") if not line.startswith("Total"))
    out = fields(rows_only, promoters="OUR PROMOTER: PUNEET TALERA")
    for name in ("promoter_shares_held", "promoter_holding_pre_pct", "promoter_holding_post_pct_at_cap",
                 "promoter_group_holding_post_pct_at_cap"):
        assert value(out, name) is None


def test_a_count_of_the_promoters_alone_is_left_blank_with_its_reason():
    """No group total in the advert: the one count it prints cannot stand beside a promoters-and-group holding."""
    text = "1. Puneet Talera 57,404,226 30.37 57,404,226 26.21 57,404,226 26.42\nTotal (A) 57,404,226 30.37 57,404,226 26.21 57,404,226 26.42"
    out = fields(text, promoters="OUR PROMOTER: PUNEET TALERA")
    assert value(out, "promoter_shares_held") is None
    assert out["promoter_shares_held"]["check"]["detail"] == "advert_prints_the_promoters_count_only"


def test_a_total_that_is_not_its_count_over_the_capital_is_refused():
    assert P.advert_table([(2, OSWAL.replace("48,248,000 22.20", "48,248,000 26.20"))]) is None


def test_a_percentage_misread_by_one_hundredth_is_refused():
    """Each printed percentage is its own count over the capital at two decimals, no looser."""
    for good, bad in (("60.74", "60.73"), ("32.26", "32.27"), ("22.20", "22.21"), ("52.83", "52.84")):
        assert P.advert_table([(2, OSWAL.replace(good, bad))]) is None, "%s read as %s" % (good, bad)


POST = ("promoter_group_holding_post_pct_at_floor", "promoter_group_holding_post_pct_at_cap",
        "promoter_holding_post_pct_at_cap")


def test_under_100_percent_a_figure_misread_by_one_hundredth_is_left_blank():
    """52.42 read as 52.43 fits some capital, but not the shares before plus the fresh shares."""
    for good, bad in (("52.42", "52.43"), ("52.42", "52.41"), ("52.83", "52.82"), ("22.03", "22.02")):
        out = fields(OSWAL.replace(good, bad))
        for name in POST:
            assert value(out, name) is None, "%s read as %s: %s" % (good, bad, name)


def test_under_100_percent_without_the_fresh_shares_nothing_after_the_issue_is_saved():
    out = fields(OSWAL, fresh="")
    assert value(out, "promoter_group_holding_pre_pct") == 93.0
    for name in POST:
        assert value(out, name) is None
        assert out[name]["check"]["detail"] == "not_proven_over_post_issue_capital"


def test_a_grand_total_of_100_percent_needs_no_fresh_shares():
    out = fields(ENCUBE, promoters="OUR PROMOTER: MEHUL MADHUSUDAN SHAH", fresh="")
    assert value(out, "promoter_group_holding_post_pct_at_floor") == 71.03
    assert value(out, "promoter_group_holding_post_pct_at_cap") == 71.5
