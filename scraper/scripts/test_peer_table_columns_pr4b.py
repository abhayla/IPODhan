"""Part 4b: peer-table layouts the reader left blank on real offer documents.

Each case is a captured pdfplumber table (see the fixture's .meta.json). The
expected figures are the ones printed on the named page.
"""

import json
import os

from peer_companies import extract_peer_companies
from peer_table_rows import parse_peer_table
from peer_text_rows import parse_peer_text_rows

FIXTURES = os.path.join(os.path.dirname(__file__), "..", "tests", "fixtures", "peer-tables")


def load(name):
    with open(os.path.join(FIXTURES, name + ".json"), encoding="utf-8") as fh:
        return json.load(fh)


def peer(name, prefix, issuer=None):
    result = parse_peer_table(load(name)["table"], issuer)
    found = [p for p in result["peers"] if (p.get("name") or "").startswith(prefix)]
    assert found, "no peer %s in %s" % (prefix, [p.get("name") for p in result["peers"]])
    return found[0]


def test_a_value_left_of_its_header_is_read_from_the_headerless_column():
    assert peer("lalithaa-peer-cells", "Kalyan", "Lalithaa Jewellery Mart Limited")["face_value"] == "10"
    prime = peer("johnsoncab-peer-cells", "Prime", "Johnsoncab Electricals Limited")
    assert (prime["eps_basic"], prime["pe"], prime["face_value"], prime["nav"]) == ("6.68", "25.45", "5", "33.17")
    assert prime["closing_price"] == "170.00"


def test_header_words_split_inside_the_column_still_map():
    jain = peer("gujarat-peer-cells", "Jain", "Gujarat Victory Forgings Limited")
    assert (jain["eps_basic"], jain["ronw_pct"], jain["nav"]) == ("10.54", "22.50", "45.24")
    assert jain["closing_price"] == "290.10"


def test_a_decimal_split_by_a_space_is_one_number():
    master = peer("atharva-peer-cells", "Master")
    assert (master["face_value"], master["eps_basic"], master["pe"]) == ("10", "16.23", "39.16")
    assert (master["nav"], master["ronw_pct"]) == ("73.73", "22.01")


def test_eps_headed_basic_and_diluted_with_an_ampersand_fills_both():
    cable = peer("oswal-merged-eps-cells", "Dynamic")
    assert cable["eps_basic_and_diluted"] == "27.31"


def test_a_diluted_only_pe_and_diluted_eps_column_are_read():
    aero = peer("hytech-peer-cells", "Aeroflex")
    assert (aero["eps_diluted"], aero["pe_diluted"]) == ("4.28", "107.04")


def test_peers_printed_headerless_on_the_next_page_are_read():
    fixture = load("hdfire-peer-cells")
    heading = "Comparison of Accounting Ratios with Listed Industry Peers"
    tables = {0: [fixture["table"]], 1: fixture["nextTables"]}
    result, reason = extract_peer_companies(
        [(0, heading), (1, "")], lambda i: tables.get(i, []), "HD Fire Protect Limited"
    )
    assert reason is None
    names = [p["name"] for p in result["peers"]]
    assert len(names) == 5 and names[0].startswith("Azad")
    assert result["peers"][0]["pe_basic"] == "145.13"


def text_peer(name, prefix, issuer):
    fixture = load(name)
    result = parse_peer_text_rows(fixture["lines"], issuer, fixture["table"])
    return next(p for p in result["peers"] if p["name"].startswith(prefix))


def test_text_rows_under_a_ruled_header_take_its_column_order():
    apar = text_peer("lumino-peer-text", "Apar", "Lumino Industries Limited")
    assert (apar["face_value"], apar["closing_price"], apar["eps_diluted"]) == ("10.00", "16,748.00", "242.81")
    assert (apar["nav"], apar["pe_diluted"], apar["ronw_pct"]) == ("1,341.55", "68.98", "19.76%")
    senco = text_peer("pngs-peer-text", "Senco", "PNGS Reva Diamond Jewellery Limited")
    assert (senco["face_value"], senco["closing_price"], senco["pe"]) == ("10", "316.05", "31.34")


def test_text_rows_whose_figure_count_differs_from_the_header_keep_only_the_name():
    fixture = load("pngs-peer-text")
    lines = [line.replace("316.05 ", "") for line in fixture["lines"]]
    result = parse_peer_text_rows(lines, "PNGS Reva Diamond Jewellery Limited", fixture["table"])
    senco = next(p for p in result["peers"] if p["name"].startswith("Senco"))
    assert set(senco) <= {"name", "is_listed"}


def test_a_bare_diluted_after_pe_is_a_pe_not_an_eps():
    from peer_table_columns import map_columns

    both_pe_first = map_columns(["Name of Company", "P/E", "Basic", "Diluted", "EPS", "Basic", "Diluted"])
    assert (both_pe_first["pe_diluted"], both_pe_first["eps_diluted"]) == (3, 6)
    basic_only_eps = map_columns(["Name of Company", "EPS (Basic)", "P/E", "Basic", "Diluted"])
    assert basic_only_eps["pe_diluted"] == 4
    assert "eps_diluted" not in basic_only_eps


def test_a_longer_diluted_header_under_pe_stays_a_pe():
    from peer_table_columns import map_columns

    for header in ("Diluted for Fiscal 2026", "Diluted (Rs.)", "Diluted (x)"):
        mapped = map_columns(["Name of Company", "P/E", "Basic", header])
        assert mapped.get("pe_diluted") == 3 and "eps_diluted" not in mapped, header
    explicit = map_columns(["Name of Company", "P/E", "Basic", "Diluted", "Diluted EPS"])
    assert (explicit["pe_diluted"], explicit["eps_diluted"]) == (3, 4)
