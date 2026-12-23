"""A peer table with a company missing is held blank (part 4b).

The section text is what Lumino Industries' prospectus prints on p160.
"""

from peer_completeness import missing_peer_reason, printed_extremes

LUMINO_P160 = """average P/E ratio are set forth below:
Particulars P/E at the Floor Price (no.
of times)
Highest 108.66
Lowest 19.81
Average 48.55
"""


def peers(*values):
    return [{"name": "Peer %d Limited" % i, "pe_diluted": v} for i, v in enumerate(values)]


def test_the_printed_extremes_are_read():
    assert printed_extremes([LUMINO_P160]) == (108.66, 19.81)


def test_a_set_without_the_highest_peer_is_incomplete():
    assert missing_peer_reason(peers("68.98", "19.81", "22.13"), [LUMINO_P160])


def test_a_set_without_the_lowest_peer_is_incomplete():
    assert missing_peer_reason(peers("108.66", "22.13"), [LUMINO_P160])


def test_the_whole_set_passes():
    assert missing_peer_reason(peers("68.98", "108.66", "19.81"), [LUMINO_P160]) is None


def test_a_peer_above_the_printed_highest_is_not_a_missing_one():
    # Oswal Cables leaves one outlier out of its printed highest.
    assert missing_peer_reason(peers("108.66", "19.81", "232.00"), [LUMINO_P160]) is None


def test_a_highest_that_is_not_a_price_earnings_one_is_ignored():
    assert printed_extremes(["EV/EBITDA\nHighest 18.17\nLowest 12.71\n"]) == (None, None)
