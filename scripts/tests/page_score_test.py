"""scripts/page_score.py on saved page text of ipodhan.com/ipos/apar-advertisers and its Chittorgarh page."""
import collections, csv, datetime as dt, json, os, subprocess, sys, tempfile, unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
sys.path[:0] = [ROOT, os.path.join(ROOT, 'lib')]
import page_cells as E
import page_compare as C
import page_proofs as P
import page_score as S
import page_score_differs as D
import page_gone_blank as G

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

def gone_page(name):
    with open(os.path.join(ROOT, 'tests', 'fixtures', 'page-gone-blank', f'mother-agri-{name}.txt')) as f: return f.read()

SHOWN, BLANKED = gone_page('shown-31dec-1948'), gone_page('blank-01jan-0218')
MA = 'mother-agri-food-ltd'
TODAY = dt.date(2027, 1, 1)
LOST = [f'fin.total_income.FY{y}' for y in (2024, 2025)]

def reading(page, kind='BSE SME', **extra):
    """One IPO as tonight's run holds it: the real cells of the real page, and what the score records as printed."""
    cells, absent = C.compare(MA, page, '', {'open': '2026-12-08'})
    printed = {}
    S.score_ipo(MA, cells, absent, {}, {}, FIELDS, record=printed)
    return dict(dict(type=kind, cells=cells, printed=printed), **extra)

def last(page=SHOWN, slug=MA):
    return dict(values={slug: dict(cells=reading(page)['printed'])})

class GoneBlank(unittest.TestCase):
    def test_mother_agri_total_income_is_named_with_its_cause(self):
        out = G.gone_blank(last(), {MA: reading(BLANKED)}, [], TODAY)
        self.assertEqual([(x['slug'], x['cell'], x['was'], x['since']) for x in out['gone']],
                         [(MA, LOST[0], '87.81', '2027-01-01'), (MA, LOST[1], '127.68', '2027-01-01')])
        self.assertEqual(out['gone'][0]['cause'], 'no reason recorded: the page says "Not available"')
        md = '\n'.join(G.section(out))
        self.assertIn(f'| {MA} | BSE SME | fin.total_income.FY2024 | 87.81 |', md)

    def test_a_changed_value_is_not_flagged(self):
        changed = SHOWN.replace('154.23', '155.00')
        self.assertNotEqual(changed, SHOWN)
        self.assertEqual(G.gone_blank(last(), {MA: reading(changed)}, [], TODAY)['gone'], [])

    def test_an_ipo_the_night_no_longer_reads_is_not_flagged(self):
        self.assertEqual(G.gone_blank(last(), {}, [], TODAY)['gone'], [])

    def test_a_page_not_read_is_reported_and_its_last_reading_kept(self):
        out = G.gone_blank(last(), {}, [MA], TODAY)
        self.assertEqual((out['notRead'], out['gone']), ([MA], []))
        md = '\n'.join(G.section(out))
        self.assertIn(f'NOT READ tonight, so not compared: {MA}', md)
        self.assertNotIn('No value', md)
        after = G.gone_blank(dict(values={}, goneBlank=out), {MA: reading(BLANKED)}, [], TODAY)
        self.assertEqual([x['cell'] for x in after['gone']], LOST)

    def test_no_last_reading_is_said_not_passed(self):
        for before, words in (({}, 'no earlier result'), ({'method': 3}, 'the earlier result has no list of single values')):
            out = G.gone_blank(before, {MA: reading(BLANKED)}, [], TODAY)
            md = '\n'.join(G.section(out))
            self.assertIn(f'NOT COMPARED: {words}', md)
            self.assertNotIn('No value', md)
        out = G.gone_blank(last(slug='another'), {MA: reading(BLANKED)}, [], TODAY)
        self.assertEqual(out['noLastReading'], [MA])
        self.assertNotIn('No value', '\n'.join(G.section(out)))

    def test_it_stays_listed_until_the_value_is_back(self):
        first = G.gone_blank(last(), {MA: reading(BLANKED)}, [], TODAY)
        night2 = dict(values={MA: dict(cells=reading(BLANKED)['printed'])}, goneBlank=first)
        second = G.gone_blank(night2, {MA: reading(BLANKED)}, [], TODAY + dt.timedelta(days=1))
        self.assertEqual([(x['cell'], x['was'], x['since']) for x in second['gone']], [(LOST[0], '87.81', '2027-01-01'), (LOST[1], '127.68', '2027-01-01')])
        back = G.gone_blank(dict(night2, goneBlank=second), {MA: reading(SHOWN)}, [], TODAY + dt.timedelta(days=2))
        self.assertEqual([x['cell'] for x in back['gone'] if x['cell'].startswith('fin.')], [])
        quiet = G.gone_blank(last(), {MA: reading(SHOWN)}, [], TODAY)
        self.assertIn('No value shown at the last reading is blank now (1 IPOs compared).', '\n'.join(G.section(quiet)))

    def test_the_recorded_reason_is_the_cause(self):
        said = BLANKED.replace('Total income (₹ Cr) | Not available |', 'Total income (₹ Cr) | Not stated in the offer document |')
        out = G.gone_blank(last(), {MA: reading(said, reasons={LOST[1]: 'UNDER_CHECK'}, document_not_read=['RHP'])}, [], TODAY)
        self.assertEqual([x['cause'] for x in out['gone']], [
            'the page says "Not stated in the offer document"; offer document not read tonight: RHP',
            'recorded reason UNDER_CHECK; offer document not read tonight: RHP'])
        cut = BLANKED.replace('Total income', 'Total something')
        causes = {x['cause'] for x in G.gone_blank(last(), {MA: reading(cut)}, [], TODAY)['gone']}
        self.assertEqual(causes, {'no reason recorded: the row, table or block is no longer on the page'})

    def test_every_type_is_compared(self):
        for kind in ('Mainboard', 'NSE SME', 'BSE SME'):
            out = G.gone_blank(last(), {MA: reading(BLANKED, kind=kind)}, [], TODAY)
            self.assertEqual([x['type'] for x in out['gone']], [kind, kind])

    def test_the_nightly_run_lists_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(f'{tmp}/pages/pg')
            with open(f'{tmp}/pages/pg/{MA}.txt', 'w') as f: f.write(BLANKED)
            def put(name, value):
                with open(f'{tmp}/{name}', 'w') as f: json.dump(value, f)
            today = dt.date.today().isoformat()
            put('pages/ipos.json', [dict(slug=MA, segment='SME', exchanges=['BSE'], open='2026-12-08')])
            put('checker.json', dict(results=[dict(slug=MA, fields={}), dict(slug='unreached', unread='HTTP 502')]))
            put('previous.json', last())
            run = subprocess.run([sys.executable, os.path.join(ROOT, 'page_score.py'), '--pages', f'{tmp}/pages', '--checker',
                                  f'{tmp}/checker.json', '--out', f'{tmp}/out', '--previous', f'{tmp}/previous.json'],
                                 capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stderr)
            with open(f'{tmp}/out/page-score.json') as f: got = json.load(f)['goneBlank']
            self.assertEqual([x['cell'] for x in got['gone']], LOST)
            self.assertEqual(got['notRead'], ['unreached'])
            self.assertIn('## Shown at the last reading and blank now', run.stdout)

def page_ipo(close='Thu 10 Dec', listing='Tue 15 Dec'):
    cells = {k: ['unconfirmed', v] for k, v in (('close', close), ('listing', listing)) if v}
    return dict(values={'left-ipo': dict(type='BSE SME', cells=dict(cells, lot=['right_document', '1200']))})

class GoneBlankAlert(unittest.TestCase):
    """Row E-gone-blank-nobody-reads: the finding reaches the line the morning routine reads."""
    def run_report(self, out, today=TODAY, result=None, mark=True):
        result = result or dict(ok=True, problems=[], newRows=[])
        lines = G.report(out, result, today, mark)
        return result, lines

    def test_a_planted_lost_value_is_one_alert_with_ipo_field_value_and_ist_date(self):
        result, lines = self.run_report(G.gone_blank(last(), {MA: reading(BLANKED)}, [], TODAY))
        self.assertEqual([r['id'] for r in result['newRows']], [f'E-npc-gone-blank-{MA}-20270101'])
        title = result['newRows'][0]['title']
        for words in (MA, 'fin.total_income.FY2024', '87.81', '1 Jan 2027 IST'):
            self.assertIn(words, title)
        self.assertFalse(result['ok'])
        self.assertEqual(len(result['problems']), 1)
        self.assertTrue(lines)

    def test_no_loss_says_nothing(self):
        result, lines = self.run_report(G.gone_blank(last(), {MA: reading(SHOWN)}, [], TODAY))
        self.assertEqual((result, lines), (dict(ok=True, problems=[], newRows=[]), []))

    def test_the_same_loss_next_day_is_not_new_again(self):
        first = G.gone_blank(last(), {MA: reading(BLANKED)}, [], TODAY)
        self.run_report(first)
        night2 = dict(values={MA: dict(cells=reading(BLANKED)['printed'])}, goneBlank=first)
        second = G.gone_blank(night2, {MA: reading(BLANKED)}, [], TODAY + dt.timedelta(days=1))
        self.assertEqual([x['cell'] for x in second['gone']], LOST)
        self.assertEqual(self.run_report(second, TODAY + dt.timedelta(days=1))[1], [])

    def test_a_manual_run_does_not_use_up_the_alert(self):
        first = G.gone_blank(last(), {MA: reading(BLANKED)}, [], TODAY)
        self.run_report(first, mark=False)
        night2 = dict(values={MA: dict(cells=reading(BLANKED)['printed'])}, goneBlank=first)
        second = G.gone_blank(night2, {MA: reading(BLANKED)}, [], TODAY + dt.timedelta(days=1))
        self.assertTrue(self.run_report(second, TODAY + dt.timedelta(days=1))[1])

    def test_an_ipo_missing_from_the_list_while_still_current_is_named_once(self):
        first = G.gone_blank(page_ipo(), {}, [], TODAY)
        self.assertEqual([x['slug'] for x in first['missing']], ['left-ipo'])
        self.assertIn('left-ipo', '\n'.join(G.section(first)))
        result, _ = self.run_report(first)
        self.assertEqual([r['id'] for r in result['newRows']], ['E-npc-gone-blank-left-ipo-20270101'])
        second = G.gone_blank(dict(values={}, goneBlank=first), {}, [], TODAY + dt.timedelta(days=1))
        self.assertEqual([x['slug'] for x in second['missing']], ['left-ipo'])
        self.assertEqual(self.run_report(second, TODAY + dt.timedelta(days=1))[1], [])

    def test_an_ipo_past_its_30_days_left_the_list_for_a_reason(self):
        before = page_ipo(close='Fri 20 Nov', listing='Wed 25 Nov')
        self.assertEqual(G.gone_blank(before, {}, [], TODAY)['missing'], [])
        before = page_ipo(close='Wed 30 Dec', listing='Mon 4 Jan')
        self.assertEqual(len(G.gone_blank(before, {}, [], TODAY)['missing']), 1)

    def test_the_date_is_the_ist_day(self):
        self.assertEqual(G.ist_today(dt.datetime(2026, 12, 31, 19, 0, tzinfo=dt.timezone.utc)), dt.date(2027, 1, 1))

    def test_a_block_the_page_moved_on_purpose_is_named_and_is_not_an_alert(self):
        now = reading(SHOWN)
        now['printed'] = {k: v for k, v in now['printed'].items() if not k.startswith('fin.')}
        now['cells'] = {k: v for k, v in now['cells'].items() if not k.startswith('fin.')}
        now['cells']['fin'] = ('blank', 'Not applicable to this IPO', None)
        out = G.gone_blank(last(), {MA: now}, [], TODAY)
        self.assertIn('Not shown on this page": Not applicable to this IPO', out['gone'][0]['cause'])
        self.assertEqual(self.run_report(out)[1], [])
        # "Not confirmed yet" is our own failure (OD-312): still an alert, with the note as its cause
        now['cells']['fin'] = ('blank', 'Not confirmed yet', None)
        out = G.gone_blank(last(), {MA: now}, [], TODAY)
        self.assertIn('Not confirmed yet', out['gone'][0]['cause'])
        self.assertTrue(self.run_report(out)[1])

    def test_a_table_the_page_replaces_or_rolls_over_is_not_a_loss(self):
        before = last()
        before['values'][MA]['cells'].update({'rsvlimit.retail': ['right_document', 'At least 35%'],
                                              'ind.some-other-ipo.now': ['right_document', '110']})
        now = reading(SHOWN)
        # no split printed yet: a limit that vanishes is a loss; the five-row "Recently listed" table never is
        self.assertEqual([x['cell'] for x in G.gone_blank(before, {MA: now}, [], TODAY)['gone']], ['rsvlimit.retail'])
        now['printed']['rsv.retail.pct'] = ['right_document', '35%']
        self.assertEqual(G.gone_blank(before, {MA: now}, [], TODAY)['gone'], [])

    def test_a_planted_value_is_marked_as_a_test(self):
        previous = last()
        self.assertEqual(G.plant(previous, [MA]), MA)
        result, _ = self.run_report(G.gone_blank(previous, {MA: reading(SHOWN)}, [], TODAY))
        self.assertEqual([r['id'] for r in result['newRows']], [f'E-npc-TEST-gone-blank-{MA}-20270101'])
        self.assertTrue(result['newRows'][0]['title'].startswith('TEST (planted, do not file)'))

if __name__ == '__main__':
    unittest.main()
