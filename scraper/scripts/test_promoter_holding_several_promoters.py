"""E-live-wrong-values-1224: InCred names two promoters; the page showed one person's 0.75% and
5,061,919 shares as the promoter holding, while B Singh Holdings alone held 15.77%."""
import json
import os

import extract_filing as ef

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "fixtures", "extractor",
                       "incred-holdings-promoter-table-pages.json")


def test_one_promoters_row_is_not_the_promoter_holding():
    with open(FIXTURE, encoding="utf-8") as fh:
        pages = [(int(i), text) for i, text in json.load(fh)["pages"]]
    emit = ef.Emitter("x")
    ef.extract_price_band_ad(pages, emit, "MAINBOARD")
    for name in ("promoter_shares_held", "promoter_holding_pre_pct", "promoter_holding_post_pct_at_cap"):
        field = emit.fields[name]
        assert field["value"] is None, name
        assert "more_than_one_promoter_named" in str(field["check"]), name
