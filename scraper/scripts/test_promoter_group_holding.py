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


def test_a_lettered_promoter_group_heading_names_the_group():
    # SSMD Agrotech's RHP: "B. PROMOTER GROUP" and no "(A+B)" row; it read as "does not add up".
    for heading in ("B. PROMOTER GROUP", "(B) Promoter Group", "Promoter Group"):
        rows = [
            ["S.No.", "Name", "Pre-Issue", "Post- Issue"],
            ["A. PROMOTERS"],
            ["Total (A)", "58,48,689", "99.99%", "58,48,689", "67.48%"],
            [heading],
            ["Total (B)", "330", "Negligible", "330", "Negligible"],
            ["Total (A+B+C)", "58,49,129", "100%", "58,49,129", "67.50 %"],
        ]
        out = st.parse_pre_post_rows(rows)
        assert out["pre"] == (5849019.0, 99.99), heading
        assert out["post"] == (5849019.0, 67.48), heading
