"""scripts/page_score.py on saved page text of ipodhan.com/ipos/apar-advertisers and its Chittorgarh page."""
import collections, csv, os, sys, unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
sys.path[:0] = [ROOT, os.path.join(ROOT, 'lib')]
import page_cells as E
import page_compare as C
import page_score as S
import page_score_differs as D

FIXTURES = os.path.join(ROOT, 'tests', 'fixtures', 'page-completeness')
def saved(name):
    with open(os.path.join(FIXTURES, name)) as f: return f.read()

PAGE, CG = saved('text-apar-page.txt'), saved('text-apar-cg.txt')
CELLS, ABSENT = C.compare('apar-advertisers', PAGE, CG, {'open': '2026-12-18', 'issueType': 'BOOK_BUILDING'})
with open(os.path.join(ROOT, 'data', 'page-fields.csv'), newline='') as f:
    FIELDS = {r['key']: r for r in csv.DictReader(f)}

class Cells(unittest.TestCase):
    def test_table_cells_are_counted_one_by_one(self):
        self.assertEqual([CELLS[f'fin.total_income.FY{y}'][1] for y in (2024, 2025, 2026)], ['42.66', '52.66', '61.56'])
        self.assertEqual(CELLS['val.freshissueshar.cap'][1], '24,99,200')

    def test_promoter_names_and_holding_tiles(self):
        self.assertTrue(CELLS['promoters'][1].startswith('Mr. Vinod'))
        tiles = E.ours('## Summary\n' + saved('text-promoter-holding.txt'))
        self.assertEqual((tiles['hold.promoter.pre'], tiles['hold.promoter.post']), ('54.50%', '39.79%'))

class Verdicts(unittest.TestCase):
    def test_chittorgarh_alone_never_makes_a_value_wrong(self):
        self.assertEqual(CELLS['fin.net_worth.FY2026'][0], 'differs')
        self.assertEqual(S.verdict('differs', '16.37', '16.42', None, False), 'differs')
        self.assertEqual(S.verdict('differs_doc_has_ours', 'x', 'y', None, False), 'differs')
        self.assertEqual(C.compare('x', PAGE.replace('₹10 per share', '₹1 per share'), CG, {})[0]['face'][0], 'differs')

    def test_the_document_decides(self):
        self.assertEqual(S.verdict('differs', 'a', 'b', 'matches', False), 'right_document')
        self.assertEqual(S.verdict('match_cg', 'a', 'a', 'wrong', False), 'wrong')
        self.assertEqual(S.verdict('match_cg', 'a', 'a', 'disputed', False), 'differs')
        self.assertEqual(S.verdict('match_cg', 'a', 'a', None, False), 'right_chittorgarh')
        self.assertEqual(S.verdict('in_document', 'a', None, None, False), 'not_compared')

    def test_a_blank_is_proven_only_when_no_other_site_has_the_value(self):
        self.assertEqual(S.verdict('blank', 'Not applicable to this IPO', None, None, False), 'blank_reason')
        self.assertEqual(S.verdict('blank', 'Not applicable to this IPO', '1', None, False), 'blank_no_reason')
        self.assertEqual(S.verdict('blank', 'Not confirmed yet', None, None, False), 'blank_no_reason')

    def test_release_value_rows_map_to_cells(self):
        rows = [{'slug': 's', 'key': 'page.statement.Net worth.FY2026', 'verdict': 'disputed'},
                {'slug': 's', 'key': 'ipo.lotSize', 'verdict': 'matches'},
                {'slug': 's', 'key': 'ipo.issueSize', 'verdict': 'wrong', 'storedOnly': True}]
        self.assertEqual(S.document_verdicts(rows), {('s', 'fin.net_worth.FY2026'): 'disputed', ('s', 'lot'): 'matches'})

class ShownValueOnly(unittest.TestCase):
    def test_a_stored_copy_the_page_never_prints_cannot_make_it_wrong(self):
        rows = [{'slug': 'x', 'key': 'ipoDetails.faceValue', 'verdict': 'wrong'}]
        self.assertEqual(S.document_verdicts(rows), {})
        rows.append({'slug': 'x', 'key': 'ipo.faceValue', 'verdict': 'wrong'})
        self.assertEqual(S.document_verdicts(rows), {('x', 'face'): 'wrong'})

class SettledDifferences(unittest.TestCase):
    def test_a_verdict_holds_only_while_both_values_are_unchanged(self):
        cell = dict(slug='x', cell='fresh', page='12', other='11', column='differs')
        settled = [dict(cell, verdict='not_wrong', cause='c', fixed_by='')]
        self.assertEqual(D.judge([cell], settled)[0]['verdict'], 'not_wrong')
        self.assertEqual(D.judge([dict(cell, page='13')], settled)[0]['verdict'], 'undecided')
        self.assertEqual(D.judge([dict(cell, column='wrong')], [])[0]['verdict'], 'wrong')

class Score(unittest.TestCase):
    def test_every_cell_lands_in_one_column_and_every_cell_type_is_listed(self):
        count, unlisted, _ = S.score_ipo('apar-advertisers', CELLS, ABSENT, {}, {}, FIELDS)
        counted = [k for k in CELLS if not k.startswith(('rule.', 'notefault.'))]
        self.assertEqual(sum(count.values()), len(counted) + len(ABSENT))
        self.assertEqual(count['wrong'], 0)
        self.assertEqual(dict(unlisted), {})

    def test_the_field_list_is_data(self):
        short = {k: v for k, v in FIELDS.items() if k != 'lot'}
        _, unlisted, _ = S.score_ipo('apar-advertisers', CELLS, ABSENT, {}, {}, short)
        self.assertEqual(unlisted, collections.Counter({'lot': 1}))

    def test_types(self):
        self.assertEqual(S.ipo_type({'segment': 'MAINBOARD'}), 'Mainboard')
        self.assertEqual(S.ipo_type({'segment': 'SME', 'exchanges': ['BSE']}), 'BSE SME')

if __name__ == '__main__':
    unittest.main()
