"""A filing that prints [●] for its category counts must still be read to the end (C37 merge: D106 with holding)."""
import unittest

import extract_filing
from test_issue_share_facts import pages_of


class PrintedBlankCounts(unittest.TestCase):
    def test_the_holding_step_reads_past_a_count_printed_as_dots(self):
        emit = extract_filing.Emitter("lalbaba.pdf")
        extract_filing._emit_group_holding(pages_of("lalbaba-engineering-ltd-rhp"), emit, "RHP", None, None)
        self.assertIn("promoter_group_holding_pre_pct", emit.fields)


if __name__ == "__main__":
    unittest.main()
