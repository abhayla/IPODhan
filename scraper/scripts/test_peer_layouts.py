"""Peer table layouts read on 24 Dec 2026 (names and figures as the filings print them)."""

import peer_companies as pc
from peer_table_rows import parse_peer_table

HEAD = ["Name of Company", "CMP (Rs)", "Face Value", "EPS Basic", "NAV per share", "P/E Ratio", "RONW (%)"]
PEER = ["Route Mobile Limited", "413.10", "10.00", "21.39", "210.33", "19.31", "10.17%"]
ISSUER = ["Meta Tech Ventures Limited^", "77.00", "10.00", "6.64", "17.31", "11.60", "38.34%"]


def divider(text):
    return [text] + [""] * 6


def pages(table, text="Comparison of KPIs\nPeer group P/E RoNW NAV"):
    return [(0, text)], lambda index: [table] if index == 0 else []


def test_issuer_company_printed_under_the_peers_needs_no_cover_name():
    table = [HEAD, divider("Peer Group#"), PEER, divider("Issuer Company"), ISSUER]
    found, reason = pc.extract_peer_companies(*pages(table))
    assert reason is None
    assert [(p["name"], p["pe"]) for p in found["peers"]] == [("Route Mobile Limited", "19.31")]


def test_a_table_without_heading_that_does_not_name_the_issuer_is_not_taken():
    table = [HEAD, divider("Peer Group#"), PEER]
    assert pc.extract_peer_companies(*pages(table))[0] is None
    assert pc.extract_peer_companies(*pages(table), issuer_name="Other Limited")[0] is None


def test_divider_wordings_printed_by_filings():
    for text in ("Industry Peers:", "Peer-Group+", "PEER GROUP#", "Listed peers(2)", "Listed peer* (Consolidated basis)", "Peers"):
        parsed = parse_peer_table([HEAD, ISSUER, divider(text), PEER])
        assert [p["name"] for p in parsed["peers"]] == ["Route Mobile Limited"], text


def test_metric_labels_are_never_peer_names():
    assert not pc._is_company_list([{"name": "EBITDA Margin (%)"}])
    assert pc._is_company_list([{"name": "Route Mobile Limited"}])


def test_rows_continued_without_the_filler_columns_are_spread_back():
    table = [["Name", "", "EPS", "P/E"], ["Orbit Exports Limited", "", "12.29", "21.11"]]
    assert pc._regridded_rows(table, [["Himatsingka Seide Ltd. (India)", "4.93", "13.46"]]) == [
        ["Himatsingka Seide Ltd. (India)", "", "4.93", "13.46"]
    ]
    assert pc._regridded_rows(table, [["Notes to the table", "1", "2"]]) == []


def test_the_rupee_sign_is_not_part_of_a_figure():
    assert pc.drop_footnote_refs({"name": "SJ Logistics India Ltd", "closing_price": "₹ 369.45"})["closing_price"] == "369.45"


def test_no_listed_peers_followed_by_however_is_not_a_stated_absence():
    said = "Industry Peer Group P/E ratio There are no listed peers engaged solely in our business"
    assert pc.extract_peer_companies([(0, said + ".")], lambda i: [])[1] == pc.NO_LISTED_PEERS
    but = said + "; however, the following listed peers are comparable."
    assert pc.extract_peer_companies([(0, but)], lambda i: [])[1] != pc.NO_LISTED_PEERS


HEADING = "Comparison of Accounting Ratios with listed industry peers"
TAIL = ["Route Mobile Limited", "413.10", "10.00", "21.39", "210.33", "19.31", "10.17%"]


def test_a_later_table_that_drops_an_earlier_peer_does_not_replace_it():
    ratios = [HEAD, divider("Peer Group#"), TAIL]
    other = [HEAD, ISSUER, divider("Peer Group#"), ["Tanla Platforms Limited"] + TAIL[1:]]
    found, _ = pc.extract_peer_companies([(0, HEADING)], lambda i: [ratios, other] if i == 0 else [], "Meta Tech Ventures Limited")
    assert [p["name"] for p in found["peers"]] == ["Route Mobile Limited"]


def test_a_ratio_table_without_heading_is_read_onto_the_next_page():
    first = [HEAD, ISSUER, divider("Peer Group#"), TAIL]
    second = [HEAD, ["Tanla Platforms Limited"] + TAIL[1:]]
    found, _ = pc.extract_peer_companies(
        [(0, "Peer group P/E RoNW NAV"), (1, "")],
        lambda i: [first] if i == 0 else [second],
        "Meta Tech Ventures Limited",
    )
    assert [p["name"] for p in found["peers"]] == ["Route Mobile Limited", "Tanla Platforms Limited"]


def test_a_company_repeated_in_a_consolidated_block_is_listed_once():
    table = [HEAD, ISSUER, divider("Listed peers (Standalone)"), TAIL, divider("Listed peers (Consolidated)"), TAIL]
    found, _ = pc.extract_peer_companies([(0, HEADING)], lambda i: [table] if i == 0 else [], "Meta Tech Ventures Limited")
    assert [p["name"] for p in found["peers"]] == ["Route Mobile Limited"]


def test_metric_labels_on_a_continuation_page_are_dropped():
    wide = [HEAD, ISSUER, divider("Peer Group#"), TAIL]
    narrow = [HEAD + [""], ["PAT Margin (%)"] + TAIL[1:] + [""], ["Tanla Platforms Limited"] + TAIL[1:] + [""]]
    assert [p["name"] for p in pc._peers_continued(wide, [narrow], None)] == ["Tanla Platforms Limited"]


BUT = ("There are no listed companies engaged exclusively in our business; however, the following "
       "listed peers are comparable:")


def none_reason(text, reader, name=None):
    return pc.extract_peer_companies([(0, text)], reader, name)[1]


def test_under_a_heading_an_introduction_to_peers_is_not_a_stated_absence():
    assert none_reason(HEADING + "\n" + BUT, lambda i: []) != pc.NO_LISTED_PEERS
    assert none_reason(HEADING + "\nThere are no listed peers.", lambda i: []) == pc.NO_LISTED_PEERS


def test_a_failed_table_read_never_states_no_listed_peers():
    def boom(_index):
        raise MemoryError("page refused")

    text = "Industry Peer Group P/E ratio There are no listed peers. RoNW NAV"
    assert none_reason(text, boom).startswith(pc.TABLE_EXTRACTION_FAILED)


def test_a_table_naming_another_company_beside_a_pe_blocks_the_absence():
    table = [HEAD, ["Route Mobile Limited", "", "", "", "", "19.31", ""]]
    text = HEADING + "\nThere are no listed peers."
    assert none_reason(text, lambda i: [table], "Meta Tech Ventures Limited") != pc.NO_LISTED_PEERS
