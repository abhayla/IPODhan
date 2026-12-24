"""E-sme-sub-zero item 4: the page's promoter holding is the promoter and promoter group class of the
shareholding tables."""
import shareholding_tables as st


def test_the_promoter_and_group_class_gives_both_percentages():
    rows = [
        {"holderClass": "Promoter and promoter group", "pctPre": 99.94, "pctPost": 74.93},
        {"holderClass": "Public and others", "pctPre": 0.06, "pctPost": 25.07},
    ]
    assert st.promoter_group_percentages(rows) == (99.94, 74.93)


def test_no_post_issue_figure_stays_blank():
    rows = [{"holderClass": "Promoter and promoter group", "pctPre": 84.04, "pctPost": None}]
    assert st.promoter_group_percentages(rows) == (84.04, None)
    assert st.promoter_group_percentages([]) == (None, None)
