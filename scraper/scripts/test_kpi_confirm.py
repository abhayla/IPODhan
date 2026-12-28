"""A figure printed once is confirmed only by the filing's own arithmetic; another entity's table is set aside."""
import kpi_table_layout as L
from test_kpi_table_layout import page, row

HEAD = [row(20, "Key performance indicators"), row(40, "Particulars", ("March 31,", "March 31,", "March 31,")),
        row(52, "", ("2026", "2025", "2024"))]


def stored(*pages, metric="ronw"):
    rows, _ = L.period_rows(list(pages))
    return {r["periodEnd"]: r[metric] for r in rows if metric in r}


def inputs(i, worth=("200.00", "160.00", "120.00"), profit=("40.00", "30.00", "20.00"), capital=None):
    body = [row(8, "Restated financial information"), row(70, "Net Worth", worth), row(82, "Profit after tax", profit)]
    if capital:
        body.append(row(94, "Equity share capital", capital))
    return page(i, *HEAD, row(62, "(Rs. in crore)"), *body)


def ratio(i, values, label="Return on Net Worth (%)", *before):
    return page(i, *before, *HEAD, row(70, label, values))


def test_a_single_print_that_the_filings_figures_give_is_stored():
    got = stored(ratio(0, ("20.00%", "18.75%", "99.00%")), inputs(1))
    assert got == {"2026-03-31": 20.0, "2025-03-31": 18.75}


def test_the_average_of_two_years_net_worth_also_proves_it():
    assert stored(ratio(0, ("22.22%", "21.43%", "99.00%")), inputs(1)) == {"2026-03-31": 22.22, "2025-03-31": 21.43}


def test_a_figure_the_arithmetic_does_not_give_stays_blank():
    assert stored(ratio(0, ("20.02%", "55.00%", "99.00%")), inputs(1)) == {}


def test_reserves_are_net_worth_less_share_capital():
    reserves = page(0, row(8, "Restated statement of assets and liabilities"), *HEAD, row(62, "(Rs. in crore)"),
                    row(70, "Reserves and Surplus", ("150.00", "110.00", "70.02")))
    got = stored(reserves, inputs(1, capital=("50.00", "50.00", "50.00")), metric="reserves")
    assert got == {"2026-03-31": 150.0, "2025-03-31": 110.0}


def test_a_subsidiarys_differing_figure_is_set_aside():
    own = ("11.00%", "12.00%", "13.00%")
    pages = [ratio(0, own), ratio(1, own),
             ratio(5, ("41.00%", "42.00%", "43.00%"), "Return on Net Worth (%)", row(8, "OUR SUBSIDIARIES"))]
    assert stored(*pages) == {"2026-03-31": 11.0, "2025-03-31": 12.0, "2024-03-31": 13.0}


def test_two_differing_figures_with_no_such_heading_stay_blank():
    own = ("11.00%", "12.00%", "13.00%")
    assert stored(ratio(0, own), ratio(1, own), ratio(5, ("41.00%", "42.00%", "43.00%"))) == {}


def test_a_group_companys_own_table_does_not_prove_itself():
    head = (row(2, "2. Bharat Agro Private Limited"), row(10, "Registered office at Pune"))
    group = page(5, *head, *HEAD, row(62, "(Rs. in crore)"), row(70, "Net Worth", ("200.00", "160.00", "120.00")),
                 row(82, "Profit after tax", ("40.00", "30.00", "20.00")),
                 row(94, "Return on Net Worth (%)", ("20.00%", "18.75%", "16.67%")))
    assert stored(group) == {}


def test_a_passing_mention_of_a_subsidiary_drops_nothing():
    note = row(8, "These include the results of our wholly owned subsidiary.")
    pages = [ratio(0, ("15.00%", "14.00%", "13.00%"), "Return on Net Worth (%)", note),
             ratio(1, ("9.00%", "8.00%", "7.00%")), ratio(2, ("9.00%", "8.00%", "7.00%"))]
    assert stored(*pages) == {}


def test_another_entitys_table_under_any_heading_does_not_prove_itself():
    for head in ("2. BHARAT AGRO PRIVATE LIMITED", "(a) Bharat Agro Private Limited - Financial Information"):
        group = page(5, row(2, head), row(10, "Audited financial information"), *HEAD, row(62, "(Rs. in crore)"),
                     row(70, "Net Worth", ("200.00", "160.00", "120.00")),
                     row(82, "Profit after tax", ("40.00", "30.00", "20.00")),
                     row(94, "Return on Net Worth (%)", ("20.00%", "18.75%", "16.67%")))
        assert stored(group) == {}, head
