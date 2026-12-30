"""scripts/page_score.py on saved page text of ipodhan.com/ipos/apar-advertisers and its Chittorgarh page."""
import collections, csv, os, sys, tempfile, unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
sys.path[:0] = [ROOT, os.path.join(ROOT, 'lib')]
import page_cells as E
import page_compare as C
import page_proofs as P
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

class Proven(unittest.TestCase):
    """D165: proven = offer document, NSE/BSE or our own calculation from their figures, and nothing else."""
    def test_a_proof_outranks_agreeing_with_chittorgarh(self):
        for source, column in (('document', 'right_document'), ('exchange', 'right_exchange'), ('calculation', 'right_calculation'), ('fixed_limit', 'right_fixed_limit')):
            self.assertEqual(S.verdict('match_cg', 'a', 'a', None, False, ('matches', source, '')), column)
        self.assertEqual(S.verdict('match_cg', 'a', 'a', None, False, ('differs', 'document', '')), 'differs')

    def test_a_document_or_exchange_proof_is_read_before_chittorgarh(self):
        for state in ('differs', 'differs_doc_has_ours'):
            self.assertEqual(S.verdict(state, 'a', 'b', None, False, ('matches', 'document', '')), 'right_document')
            self.assertEqual(S.verdict(state, 'a', 'b', None, False, ('matches', 'exchange', '')), 'right_exchange')
            for source in ('fixed_limit', 'calculation'):
                self.assertEqual(S.verdict(state, 'a', 'b', None, False, ('matches', source, '')), 'differs')
        self.assertEqual(S.verdict('differs', 'a', 'b', 'disputed', False, ('matches', 'document', '')), 'differs')

    def test_a_value_the_release_check_disputes_is_never_a_calculation_input(self):
        cells = {'price_band': ('match_cg', '₹100', '₹100'), 'lot': ('match_cg', '150', '150'),
                 'lot.retailmin.amount': ('unconfirmed', '₹15,000', None)}
        text = 'price band of ₹ 100 to ₹ 100 per Equity Share, a minimum of 150 Equity Shares and in multiples of'
        cells['price_band'] = ('match_cg', '₹100 – ₹100', '₹100')
        ok = S.proofs_for('x', '', dict(cells), {}, text, None, None, {})
        self.assertEqual(ok['lot.retailmin.amount'][:2], ('matches', 'calculation'))
        out = S.proofs_for('x', '', dict(cells), {}, text, None, None, {('x', 'lot'): 'wrong'})
        self.assertEqual(out['lot.retailmin.amount'][:2], ('ours', 'calculation'))

    def test_chittorgarh_agreement_never_proves_a_calculation_input(self):
        cells = {'price_band': ('match_cg', '₹100', '₹100'), 'lot': ('match_cg', '150', '150'),
                 'lot.retailmin.amount': ('unconfirmed', '₹15,000', None)}
        out = S.proofs_for('x', '', cells, {}, None, None, None, {})
        self.assertEqual(out['lot.retailmin.amount'][:2], ('ours', 'calculation'))

    def test_release_rows_are_routed_by_their_source(self):
        row = lambda key, source: {'slug': 's', 'key': key, 'verdict': 'matches', 'source': source}
        docs = S.document_verdicts([row('listingPerformance.listingPrice', 'exchange price file'),
                                    row('financialData.peRatio', 'arithmetic'), row('ipo.lotSize', 'RHP page 3')])
        self.assertEqual(docs, {('s', 'listing_price'): 'exchange', ('s', 'pe'): 'arithmetic', ('s', 'lot'): 'matches'})
        self.assertEqual(S.verdict('unconfirmed', '1', None, 'exchange', False), 'right_exchange')
        self.assertEqual(S.verdict('unconfirmed', '1', None, 'arithmetic', False, ('ours', 'stored', '')), 'our_reading_only')
        self.assertEqual(S.verdict('match_cg', '1', '1', 'arithmetic', False), 'right_chittorgarh')

    def test_the_headline_counts_proven_over_printed_values_with_the_change(self):
        total = {'Mainboard': collections.Counter(right_document=2, right_exchange=1, right_calculation=1, right_chittorgarh=3,
                                                  right_fixed_limit=1, our_reading_only=2, blank_no_reason=9, not_shown=4)}
        now = S.proven_summary(total)
        self.assertEqual((now['Mainboard']['proven'], now['Mainboard']['shown'], now['All']['proven']), (4, 10, 4))
        row = S.proven_rows(now, {'method': S.METHOD, 'proven': {'Mainboard': {'proven': 1}}})[0]
        self.assertEqual(row[:5], ['Mainboard', 4, 10, '40.0%', '+3'])
        self.assertEqual(S.proven_rows(now, {'totals': {}})[0][4], 'n/a')

    def test_unproven_values_are_grouped_by_field_and_cause(self):
        groups = S.unproven_groups([('a', 'Mainboard', 'fin.pat.FY2025', 'our_reading_only', 'stored', '1'),
                                    ('b', 'NSE SME', 'fin.pat.FY2026', 'our_reading_only', 'stored', '2')])
        self.assertEqual(groups, [dict(field='fin.pat.P', column='our_reading_only', cause='stored', count=2,
                                       Mainboard=1, **{'NSE SME': 1, 'BSE SME': 0}, example='a fin.pat.FY2025 = 1')])

class JoinedDocuments(unittest.TestCase):
    """The release check's cache is one file per document: each keeps its header and its own page numbers."""
    def test_the_rhp_cover_is_still_found_and_named(self):
        with tempfile.TemporaryDirectory() as d:
            for kind, body in (('DRHP', 'draft\f\f'), ('RHP', 'RED HERRING PROSPECTUS\nDated: December 15, 2026\f')):
                with open(f'{d}/x-{kind}-1.txt', 'w') as f: f.write(body)
            text = S.read_text([d], 'x', '.txt')
        out = P.document_proofs({'rhp_date': ('unconfirmed', '15 Dec 2026', None)}, text, None)
        self.assertEqual(out['rhp_date'], ('matches', 'document', 'RHP cover 1, cover date 15 Dec 2026'))

class PublicArtifact(unittest.TestCase):
    """W3: the uploaded difference list must not republish the other site's values."""
    def test_the_other_value_is_a_fingerprint_that_still_matches_a_settled_verdict(self):
        odd = []
        S.score_ipo('x', {'fresh': ('differs', '12', '11')}, {}, {}, {}, FIELDS, odd=odd)
        self.assertTrue(odd[0]['other'].startswith('has a value #'))
        self.assertNotIn('11', odd[0]['other'].split('#')[0])
        settled = [dict(slug='x', cell='fresh', page='12', other='11', verdict='not_wrong', cause='c', fixed_by='')]
        self.assertEqual(D.judge(odd, settled)[0]['verdict'], 'not_wrong')
        self.assertEqual(D.judge(odd, [dict(settled[0], other=odd[0]['other'])])[0]['verdict'], 'not_wrong')
        self.assertEqual(D.judge(odd, [dict(settled[0], other='10')])[0]['verdict'], 'undecided')
        kept = []
        S.score_ipo('x', {'fresh': ('differs', '12', '11')}, {}, {}, {}, FIELDS, odd=kept, keep_other=True)
        self.assertEqual(kept[0]['other'], '11')

class JunkNames(unittest.TestCase):
    """A name list holding sentence text, a date, a job title or a cut name is wrong, not a value."""
    def test_text_that_is_not_a_name_is_caught(self):
        for field, entry in [('syndicate', 'GYR Capital Advisors Private Limited Application Forms that do not contain such details are liable to be rejected.'),
                             ('syndicate', 'On behalt of the Board of Directors'), ('subsyndicate', '2026 Company Secretary and Compliance Officer'),
                             ('subsyndicate', 'JM Financial Date: November 12 2026'), ('subsyndicate', 'Telephone: 033 35256800 and the'),
                             ('subsyndicate', 'Eureka Stock &'), ('subsyndicate', 'Bajaj'), ('subsyndicate', 'Sd/-'),
                             ('syndicate', 'Motilal Oswal PUBLIC OFFERACCOUNT BANK AND SPONSOR BANK Kotak Mahindra Bank Limited'),
                             ('subsyndicate', 'ANS Pvt For TRAVELSTACK TECH LIMITED (formerly known as Casa2 Stays Private Limited)'),
                             ('sponsor', 'HDFC Bank Limited land HICICI Bank Limited'), ('registrar', 'MUFG Intime India Private Limi'),
                             ('co_name', 'Vikram Singh. Company Secretary and Compliance Officer'), ('promoters', 'Not Applicable')]:
            self.assertTrue(C.junk_name(field, entry), f'{field}: {entry}')

    def test_real_names_pass(self):
        for field, entry in [('subsyndicate', '1. AsitC Mehta Investment Intermediates Limited'), ('subsyndicate', 'DB (International) Stock Brokers Limited'),
                             ('sponsor', 'KOTAK MAHINDRA BANK'), ('sponsor', 'The Federal Bank Limited'), ('lm', 'Equirus Capital Limited (formerly known as Equirus Capital Private Limited)'),
                             ('lm', 'Erudore Capital Pvt.Ltd.'), ('registrar', 'M/s Bigshare Services Private Limited'), ('mm_name', 'Anant Securities'), ('subsyndicate', 'Equirus Securities PrivateLimited'),
                             ('promoters', 'President Of India, Acting Through The Ministry Of Coal, Government Of India, Coal India Limited'),
                             ('promoters', 'Prasanna Vinayak Date, Madhura Rohan Nene'), ('co_name', 'Nidhi Pradeep Vitonde')]:
            self.assertFalse(C.junk_name(field, entry), f'{field}: {entry}')

    def test_every_line_of_the_list_is_read_and_the_cell_counts_wrong(self):
        names = ''.join(f'Firm {c} Securities Limited\n' for c in 'ABCDE')
        page = PAGE + f'\n## Sub-syndicate members\n{names}Sd/-\n## Sponsor banks\nAxis Bank Limited\n'
        cells, absent = C.compare('apar-advertisers', page, CG, {})
        self.assertIn('rule.junk_subsyndicate', cells)
        self.assertNotIn('rule.junk_sponsor', cells)
        self.assertEqual(S.score_ipo('x', cells, absent, {('x', 'subsyndicate'): 'matches'}, {}, FIELDS)[0]['wrong'], 1)

    def test_a_table_heading_listed_as_a_peer_counts_wrong(self):
        page = PAGE.replace('## Listed peers', '## Was peers') + '\n## Listed peers\nCompany | PE Ratio | EPS (₹) | RONW (%) | NAV (₹) | PBV Ratio | Listed | \nEBITDA Margin (%)\n | N/A | ₹N/A | N/A | ₹N/A | N/A | Yes | \n'
        cells, absent = C.compare('apar-advertisers', page, CG, {})
        self.assertEqual(cells['peer.names'][0], 'wrong_rule')
        count, unlisted, _ = S.score_ipo('x', cells, absent, {}, {}, FIELDS)
        self.assertEqual((count['wrong'], dict(unlisted)), (1, {}))
        for name in ('ebitdamargin', 'roce', 'debttoebitdaratioo', 'patmargin', 'totalincomeinlakh'):
            self.assertTrue(C.junk_peer(name), name)
        for name in ('coalindia', 'eih', 'aartiindustries'):
            self.assertFalse(C.junk_peer(name), name)

class DocumentNotRead(unittest.TestCase):
    """Row E-checker-documents-not-downloaded: a failed download gives 'document not read', never 'not proven'."""
    CELLS = {'lot': ('unconfirmed', '100', None), 'face': ('match_cg', '10', '10'), 'price_band': ('unconfirmed', '90', None)}

    def test_the_cause_and_the_count(self):
        found, total = [], collections.defaultdict(collections.Counter)
        total['Mainboard'] += S.score_ipo('a', self.CELLS, set(), {('a', 'price_band'): 'matches'}, {}, FIELDS,
                                          unproven=found, kind='Mainboard', has_text=False, unread_docs=True)[0]
        self.assertEqual({x[2]: x[4] for x in found}, {'lot': 'document not read', 'face': 'document not read'})
        row = S.proven_summary(total)['Mainboard']
        self.assertEqual((row['document_not_read'], row['not_proven'], row['right_chittorgarh'], row['shown']), (1, 0, 1, 3))
        head = S.PROVEN_HEAD.index('Document not read')
        self.assertEqual(S.proven_rows({'Mainboard': row}, {})[0][head], 1)

    def test_a_lost_proof_on_an_unread_document_says_so(self):
        def night(column, unread):
            return dict(values={'a': dict(type='Mainboard', document=True, document_not_read=unread, price_file_missing=False,
                                          cells={'lot': [column, '100']})})
        out = S.lost_proofs(night('right_document', []), night('our_reading_only', ['RHP']))
        self.assertEqual([(x['reason'], x['detail']) for x in out['lost']], [('document not read', 'now our_reading_only; RHP')])

    def test_the_record_names_each_document(self):
        md = '\n'.join(S.unread_section({'a': [{'type': 'RHP', 'url': 'https://x/y.zip', 'why': 'UND_ERR_CONNECT_TIMEOUT'}]},
                                        {'b': [{'type': 'PROSPECTUS', 'url': 'https://x/z.pdf', 'note': 'read from the stored copy'}]}))
        self.assertIn('| a | RHP | not read | UND_ERR_CONNECT_TIMEOUT | https://x/y.zip |', md)
        self.assertIn('| b | PROSPECTUS | stored copy | read from the stored copy | https://x/z.pdf |', md)

class LostProofs(unittest.TestCase):
    """Requirement 12.2: every value proven the night before and not now is named with its reason, and the names add up."""
    def night(self, ipos, method=S.METHOD):
        values = {slug: dict(type=t, document=doc, price_file_missing=miss, cells=cells) for slug, t, doc, miss, cells in ipos}
        total = collections.defaultdict(collections.Counter)
        for v in values.values():
            for column, _ in v['cells'].values(): total[v['type']][column] += 1
        return dict(method=method, values=values, proven=S.proven_summary(total))

    def setUp(self):
        self.before = self.night([
            ('gone', 'Mainboard', True, False, {'lot': ['right_document', '100']}),
            ('moved', 'Mainboard', True, False, {'price_band': ['right_document', '₹90'], 'face': ['right_document', '₹10']}),
            ('unreadable', 'NSE SME', True, False, {'fin.pat.FY2026': ['right_document', '4.10'], 'val.x.cap': ['right_calculation', '12']}),
            ('listed', 'BSE SME', True, False, {'listing_price': ['right_exchange', '₹120']})])
        self.now = self.night([
            ('moved', 'Mainboard', True, False, {'price_band': ['right_chittorgarh', '₹95'], 'face': ['right_document', '₹10'],
                                                 'lot': ['right_document', '50']}),
            ('unreadable', 'NSE SME', False, False, {'fin.pat.FY2026': ['right_chittorgarh', '4.10']}),
            ('listed', 'BSE SME', True, True, {'listing_price': ['not_compared', '₹120']})])

    def test_every_lost_value_is_named_with_its_reason(self):
        out = S.lost_proofs(self.before, self.now)
        got = {(x['slug'], x['cell']): (x['reason'], x['detail']) for x in out['lost']}
        self.assertEqual(got, {
            ('gone', 'lot'): ('the IPO left the list', ''),
            ('moved', 'price_band'): ('changed', 'now right_chittorgarh'),
            ('unreadable', 'fin.pat.FY2026'): ('lost its proof', 'now right_chittorgarh; no offer document text tonight'),
            ('unreadable', 'val.x.cap'): ('changed', 'no longer printed; no offer document text tonight'),
            ('listed', 'listing_price'): ('lost its proof', 'now not_compared; exchange price file not fetched')})

    def test_the_names_add_up_to_the_fall_for_each_type(self):
        by_type = S.lost_proofs(self.before, self.now)['types']
        self.assertEqual({k: (v['before'], v['now'], v['lost'], v['gained']) for k, v in by_type.items()},
                         {'Mainboard': (3, 2, 2, 1), 'NSE SME': (2, 0, 2, 0), 'BSE SME': (1, 0, 1, 0), 'All': (6, 2, 5, 1)})
        for row in by_type.values(): self.assertEqual(row['before'] - row['now'], row['lost'] - row['gained'])

    def test_the_run_record_prints_the_counts_and_every_name(self):
        md = '\n'.join(S.lost_section(self.before, self.now))
        self.assertIn('| All | 6 | 2 | 5 | 1 |', md)
        self.assertIn('| unreadable | NSE SME | fin.pat.FY2026 | lost its proof | now right_chittorgarh; no offer document text tonight |', md)

    def test_nights_that_cannot_be_compared_say_so(self):
        for before, words in (({}, 'no earlier result'), ({'method': S.METHOD}, 'no list of single values'),
                              (dict(self.before, method=S.METHOD - 1), 'counted another way')):
            md = '\n'.join(S.lost_section(before, self.now))
            self.assertIn('Not comparable', md)
            self.assertIn(words, md)
            self.assertNotIn('left the list', md)

    def test_the_record_keeps_one_line_per_printed_value(self):
        cells = {}
        S.score_ipo('apar-advertisers', CELLS, ABSENT, {}, {}, FIELDS, record=cells)
        count = S.score_ipo('apar-advertisers', CELLS, ABSENT, {}, {}, FIELDS)[0]
        self.assertEqual(len(cells), S.proven_summary({'Mainboard': count})['Mainboard']['shown'])
        self.assertEqual(cells['fin.total_income.FY2026'][1], '61.56')

if __name__ == '__main__':
    unittest.main()
