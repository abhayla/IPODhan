"""Tests for scripts/ci/live-value-check.py (row E-live-values-before-review). Stdlib only: no database, no network."""
import base64
import contextlib
import datetime as dt
import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('lvc', os.path.join(HERE, '..', 'live-value-check.py'))
lvc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lvc)

KNOWN = {('ipo_details', 'fresh_issue'), ('ipo_details', 'ofs_issue')}


def state(fresh, ofs=None):
    return lvc.cells({'ipo_details': [{'ipo_id': 'x', 'fresh_issue': fresh, 'ofs_issue': ofs, 'updated_at': fresh}]})


def judge(live, base, head, known=KNOWN, **kw):
    return lvc.judge('travelstack', state(*live), state(*base), state(*head), known, **kw)


class Judging(unittest.TestCase):
    def test_right_value_overwritten_fails(self):
        f = judge((1987100000.0,), (1987100000,), (2000000000,))
        self.assertEqual([x['verdict'] for x in f], ['FAIL'])
        self.assertEqual(lvc.overall(f, ['travelstack'], {}, [], False), ('FAIL', 1))

    def test_right_value_blanked_fails(self):
        self.assertEqual(judge((5,), (5,), (None,))[0]['why'], 'live value blanked')

    def test_same_on_both_sides_is_not_this_change(self):
        self.assertEqual([x['verdict'] for x in judge((5,), (6,), (6,))], ['BOTH'])
        self.assertEqual(judge((5,), (5,), (5,)), [])

    def test_blank_filled_does_not_block_and_names_the_source(self):
        f = judge((None,), (None,), (7,), sources={('ipo_details', 'fresh_issue'): 'DRHP'})
        self.assertEqual((f[0]['verdict'], f[0]['head'], f[0]['why']), ('FILLED', 7, 'source DRHP'))
        self.assertEqual(lvc.overall(f, ['travelstack'], {}, [], False), ('PASS', 0))

    def test_unread_field_the_page_shows_empty_counts_as_filled(self):
        f = judge((None,), (None,), (7,), known=set(), blank={('ipo_details', 'fresh_issue')})
        self.assertEqual(f[0]['verdict'], 'FILLED')

    def exchange(self, field, live, new, *answers, written='2026-12-20T00:00:00Z', at='2026-12-21T00:00:00Z'):
        def cells(v):
            return lvc.cells({'ipos': [{'id': 'x', field: v}]})
        witnesses = [('ipos', field, {'source': src, 'outcome': 'SUPPLIED', 'value': v, 'at': at}, written) for src, v in answers]
        return lvc.judge('t', cells(live), cells(live), cells(new), {('ipos', field)}, witnesses=witnesses)[0]['verdict']

    def test_a_date_every_later_exchange_answer_matches_does_not_block(self):
        self.assertEqual(self.exchange('close_date', '2026-12-28', '2026-12-30', ('NSE', '2026-12-30')), 'PROVEN')
        self.assertEqual(self.exchange('close_date', '2026-12-28', '2026-12-31', ('NSE', '2026-12-30')), 'FAIL')

    def test_document_first_fields_are_never_proven_by_an_exchange(self):
        self.assertEqual(self.exchange('face_value', 2, 10, ('NSE', 10)), 'FAIL')

    def test_disagreeing_exchange_answers_prove_nothing(self):
        self.assertEqual(self.exchange('close_date', '2026-12-30', '2026-12-29', ('NSE', '2026-12-29'), ('BSE', '2026-12-30')), 'FAIL')

    def test_an_answer_older_than_the_live_value_proves_nothing(self):
        self.assertEqual(self.exchange('close_date', '2026-12-30', '2026-12-29', ('NSE', '2026-12-29'), at='2026-12-19T00:00:00Z'), 'FAIL')

    def test_field_not_read_cannot_be_judged(self):
        f = judge((5,), (5,), (6,), known=set())
        self.assertEqual((f[0]['verdict'], f[0]['live']), ('CANNOT', 'not read'))

    def test_neither_side_keeps_live(self):
        self.assertEqual(judge((5,), (6,), (7,))[0]['verdict'], 'CANNOT')

    def test_head_restoring_live_is_kept(self):
        self.assertEqual(judge((5,), (6,), (5,))[0]['verdict'], 'KEPT')

    def test_last_updated_is_not_a_value(self):
        def peer(when):
            return lvc.cells({'peer_companies': [{'company_name': 'Thomas Cook', 'last_updated': when}]})
        self.assertEqual(lvc.judge('s', {}, peer('a'), peer('b'), set(), public=lvc.words('Thomas Cook')), [])

    def test_timestamps_and_ids_are_not_values(self):
        self.assertEqual(lvc.judge('s', state(1), state(1), lvc.cells({'ipo_details': [{'ipo_id': 'y', 'fresh_issue': 1, 'ofs_issue': None, 'updated_at': 'z'}]}), KNOWN), [])


def rows(*names):
    return lvc.cells({'ipo_intermediaries': [{'role': 'SYNDICATE', 'normalized_name': n.lower(), 'name': n} for n in names]})


class ChildRows(unittest.TestCase):
    PUBLIC = lvc.words('<li>Kotak Mahindra Capital Co. &amp; Ltd</li>')

    def child(self, base, head, public=PUBLIC):
        return lvc.judge('t', {}, base, head, set(), public=public)

    def test_removed_row_readers_do_not_see_is_listed_and_does_not_block(self):
        f = self.child(rows('ANS Pvt For Travelstack'), rows())
        self.assertEqual([(x['verdict'], x['at']) for x in f], [('UNSEEN', 't ipo_intermediaries[SYNDICATE,ans pvt for travelstack,ANS Pvt For Travelstack]')])
        self.assertEqual(lvc.overall(f, ['t'], {}, [], False), ('PASS', 0))
        self.assertIn('1 child rows readers do not see', lvc.result_line('PASS', 'a' * 40, 'b' * 40, ['t'], ['t'], f))

    def test_removed_row_the_page_shows_blocks(self):
        self.assertEqual(self.child(rows('Kotak Mahindra Capital Co & Ltd'), rows())[0]['verdict'], 'FAIL')

    def test_unread_public_page_blocks_as_not_checked(self):
        f = self.child(rows('ANS Pvt'), rows(), public=None)
        self.assertEqual((f[0]['verdict'], f[0]['why'][:11]), ('CANNOT', 'not checked'))

    def test_row_with_no_name_blocks_as_not_checked(self):
        base = lvc.cells({'financial_statements': [{'fiscal_year': 2026, 'revenue': 5}]})
        head = lvc.cells({'financial_statements': [{'fiscal_year': 2026, 'revenue': 6}]})
        self.assertEqual(self.child(base, head)[0]['verdict'], 'CANNOT')

    def test_added_row_readers_do_not_see_is_a_blank_filled(self):
        self.assertEqual(self.child(rows(), rows('New Bank'))[0]['verdict'], 'FILLED')

    def test_a_new_value_on_a_row_readers_see_or_unread_page_blocks(self):
        def peer(pe):
            return lvc.cells({'peer_companies': [{'company_name': 'Thomas Cook', 'pe_ratio': pe}]})
        public = lvc.words('Thomas Cook P/E 62.40')
        self.assertEqual(self.child(peer(None), peer(26.4), public)[0]['verdict'], 'CANNOT')
        lot = lvc.words('Thomas Cook P/E 62.40 Lot 26 shares')
        self.assertEqual(self.child(peer(None), peer(26), lot)[0]['verdict'], 'CANNOT')
        self.assertEqual(self.child({}, peer(26.4), public)[0]['verdict'], 'CANNOT')
        self.assertEqual(self.child({}, peer(26.4), None)[0]['verdict'], 'CANNOT')

    def test_short_and_long_company_forms_match(self):
        public = lvc.words('Acme Company Limited')
        self.assertEqual(self.child(rows('Acme Co Ltd'), rows(), public)[0]['verdict'], 'FAIL')

    def test_public_read_is_all_or_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIsNone(lvc.public_text(d, 's', {}))


class Verdict(unittest.TestCase):
    def test_cannot_judge(self):
        for args in (([], [], {}, []), ([], ['a'], {'b': 'no reader output'}, [])):
            self.assertEqual(lvc.overall(*args, False), ('CANNOT-JUDGE', 3))

    def test_fail_wins_over_cannot_judge(self):
        self.assertEqual(lvc.overall([{'verdict': 'FAIL'}], [], {'a': 'x'}, ['f'], True), ('FAIL', 1))

    def test_partial_scope_is_never_pass(self):
        self.assertEqual(lvc.overall([], ['a'], {}, [], True), ('PARTIAL-PASS', 3))
        self.assertEqual(lvc.overall([], ['a'], {}, [], False), ('PASS', 0))


class Witnesses(unittest.TestCase):
    def test_an_admin_value_has_no_exchange_proof(self):
        def prov(src):
            return {'sources': [('ipos', 'closeDate', src, '90', '2026-12-20', 'null', 'null', 'null', 'x', 'null', 'null', '[{"source":"NSE"}]')]}
        self.assertEqual(lvc.stored_witnesses(prov('ADMIN')), [])
        self.assertEqual(len(lvc.stored_witnesses(prov('NSE'))), 1)


class ReviewFindings(unittest.TestCase):
    """PR 2382 review record R-1: each of these read as PASS before the fix."""

    def test_a_changed_value_that_cannot_be_judged_is_never_a_pass(self):
        f = judge((5,), (1987100000,), (2000000000,))
        self.assertEqual(lvc.overall(f, ['travelstack'], {}, [], False), ('CANNOT-JUDGE', 3))

    def test_the_author_cannot_accept_an_unjudged_ipo_away(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            lvc.main(['run', '--head', 'HEAD', '--snapshot', '.', '--accept-unjudged', 'a=b'])

    def test_values_the_page_computes_or_hides_are_not_known_stored_values(self):
        self.assertEqual(lvc.known_fields('financial_data', {'eps': 1}), set())
        self.assertEqual(lvc.known_fields('ipo_details', {'fresh_issue': 1, 'net_offer_shares': None}), {('ipo_details', 'fresh_issue')})

    def test_a_reader_file_no_reader_imports_is_named(self):
        changed = ['scraper/scripts/extract_filing.py', 'scraper/scripts/fresh_issue_amount.py', 'scraper/scripts/read_cover_ocr.py']
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, 'scraper/scripts'))
            for name, text in (('extract_filing.py', 'import os\nfrom fresh_issue_amount import x\n'), ('fresh_issue_amount.py', '')):
                with open(os.path.join(d, 'scraper/scripts', name), 'w') as fh:
                    fh.write(text)
            closure = lvc.python_closure(d, 'scraper/scripts/extract_filing.py')
        self.assertEqual(lvc.unexercised_files(changed, closure), ['scraper/scripts/read_cover_ocr.py'])


class Refusals(unittest.TestCase):
    def refused(self, fn, *args, text):
        with self.assertRaises(lvc.Refused) as c:
            fn(*args)
        self.assertIn(text, str(c.exception))

    def test_database_must_be_local(self):
        self.refused(lvc.local_db_url, 'postgresql://u:p@103.118.16.189:5432/ipodhan', text='not this machine')
        lvc.local_db_url('postgresql://aq:aq@localhost:5432/postgres')
        for q in ('host=103.118.16.189', 'hostaddr=10.0.0.1'):
            self.refused(lvc.local_db_url, f'postgresql://u:p@localhost/postgres?{q}', text='query parameter')

    def test_stale_snapshot(self):
        now = dt.datetime(2026, 12, 27, 12, tzinfo=dt.timezone.utc)
        self.refused(lvc.check_age, now - dt.timedelta(hours=30), now, 24, text='30 h old')
        lvc.check_age(now - dt.timedelta(hours=3), now, 24)

    def test_reader_packages_missing(self):
        self.refused(lvc.check_reader_packages, lambda m: None if m == 'rapidocr_onnxruntime' else object(), text='rapidocr_onnxruntime')
        lvc.check_reader_packages(lambda m: object())

    def run_cli(self, *args):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            return lvc.main(['run', '--head', 'HEAD', '--base', 'HEAD', *args]), err.getvalue()

    def test_snapshot_without_provenance(self):
        with tempfile.TemporaryDirectory() as d:
            code, err = self.run_cli('--snapshot', d)
        self.assertEqual(code, 2)
        self.assertIn('no provenance log', err)

    def test_no_ipo_to_check(self):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, 'prov-0.txt'), 'w') as fh:
                fh.write('===== a =====\n')
            code, err = self.run_cli('--snapshot', d)
        self.assertEqual(code, 2)
        self.assertIn('no IPO to check', err)

    def test_unknown_commit(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(lvc.main(['run', '--head', 'nosuchref', '--snapshot', '.']), 2)


class Inputs(unittest.TestCase):
    def test_reader_change_refuses_a_shared_output(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, 's'))
            open(os.path.join(d, 's', 'RHP.json'), 'w').close()
            self.assertIsNone(lvc.inputs_for(d, 's', 'RHP', False)[1])
            self.assertIn('reader changed', lvc.inputs_for(d, 's', 'RHP', True)[1])
            self.assertIn('no reader output for DRHP', lvc.inputs_for(d, 's', 'DRHP', False)[1])
            for side in ('base', 'head'):
                open(os.path.join(d, 's', f'RHP.{side}.json'), 'w').close()
            self.assertEqual(len(lvc.inputs_for(d, 's', 'RHP', True)[0]), 2)


class Download(unittest.TestCase):
    def test_a_cut_off_file_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            src, out = os.path.join(d, 'src'), os.path.join(d, 'out')
            with open(src, 'wb') as fh:
                fh.write(b'whole document')
            url = 'file://' + src
            self.assertIsNone(lvc.download(url, hashlib.sha256(b'whole document').hexdigest(), out))
            self.assertIn('fingerprint differs', lvc.download(url, hashlib.sha256(b'another').hexdigest(), out))


    def test_the_pdf_inside_an_exchange_zip_is_used(self):
        with tempfile.TemporaryDirectory() as d:
            src, out = os.path.join(d, 'a doc.zip'), os.path.join(d, 'out')
            with zipfile.ZipFile(src, 'w') as z:
                z.writestr('other.pdf', b'other')
                z.writestr('RHP.pdf', b'the prospectus')
            self.assertIsNone(lvc.download('file://' + src, hashlib.sha256(b'the prospectus').hexdigest(), out))
            with open(out, 'rb') as fh:
                self.assertEqual(fh.read(), b'the prospectus')
            self.assertIn('fingerprint differs', lvc.download('file://' + src, hashlib.sha256(b'gone').hexdigest(), out))


class ServerCopies(unittest.TestCase):
    PDF = b'%PDF-1.7 ' + bytes(range(256)) * 50
    SHA = hashlib.sha256(PDF).hexdigest()
    WORKFLOW = os.path.join(HERE, '..', '..', '..', '.github', 'workflows', 'document-copies-read.yml')

    def script(self):
        with open(self.WORKFLOW, encoding='utf-8') as fh:
            block = fh.read().split('        run: |\n', 1)[1]
        return '\n'.join(line[10:] for line in block.split('\n'))

    def run_workflow(self, root, shas):
        return subprocess.run(['bash', '-c', self.script()], capture_output=True, text=True,
                              env={**os.environ, 'SHAS': ','.join(shas), 'ROOT': root, 'MAX_TOTAL_MB': '100'})

    def store(self, root, data):
        d = os.path.join(root, 'shared', 'prospectus', 'prod', 'ipo-1')
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f'RHP-{self.SHA[:8]}.pdf'), 'wb') as fh:
            fh.write(data)

    def test_workflow_prints_what_the_script_reads_back_and_no_server_path(self):
        with tempfile.TemporaryDirectory() as root:
            self.store(root, self.PDF)
            absent = 'a' * 64
            p = self.run_workflow(root, [self.SHA, absent])
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertNotIn(root, p.stdout)
            log = ''.join(f'2026-12-27T06:00:00.1234567Z {x}\n' for x in p.stdout.split('\n'))
            got, why = lvc.parse_copies(log, [self.SHA, absent])
            self.assertEqual(got, {self.SHA: self.PDF})
            self.assertEqual(why, {absent: lvc.NO_COPY})

    def test_a_stored_file_with_other_bytes_is_not_printed(self):
        with tempfile.TemporaryDirectory() as root:
            self.store(root, b'another file')
            self.assertEqual(self.run_workflow(root, [self.SHA]).stdout.strip(), f'DOCMISSING {self.SHA}')

    def test_anything_but_fingerprints_is_refused(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(self.run_workflow(root, ['../../etc/passwd']).returncode, 1)

    def test_a_damaged_or_cut_off_copy_is_never_accepted(self):
        damaged = f'DOCBEGIN {self.SHA}\n{base64.b64encode(self.PDF[:-1]).decode()}\nDOCEND {self.SHA}\n'
        cut = f'DOCBEGIN {self.SHA}\n{base64.b64encode(self.PDF).decode()}\n'
        for log in (damaged, cut):
            self.assertEqual(lvc.parse_copies(log, [self.SHA])[0], {})

    def test_a_failed_download_takes_the_server_copy_else_stays_unjudged_with_its_reason(self):
        absent = 'a' * 64
        log = f'DOCBEGIN {self.SHA}\n{base64.b64encode(self.PDF).decode()}\nDOCEND {self.SHA}\nDOCMISSING {absent}\n'
        asked = []
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
            path = os.path.join(d, 'a', 'RHP.pdf')
            wanted = [(('a', 'RHP'), 'u', self.SHA, 100, path), (('b', 'RHP'), 'u', absent, 100, os.path.join(d, 'b', 'RHP.pdf'))]
            why = lvc.obtain_documents(wanted, fetch=lambda batch: asked.append(batch) or log, get=lambda *a: 'download failed: reset')
            self.assertEqual(why, {('b', 'RHP'): f'download failed: reset; {lvc.NO_COPY}'})
            self.assertEqual(asked, [[self.SHA, absent]])
            with open(path, 'rb') as fh:
                self.assertEqual(fh.read(), self.PDF)
            # a copy already held and matching is neither downloaded nor asked for again
            self.assertEqual(lvc.obtain_documents(wanted[:1], fetch=self.fail, get=self.fail), {})

    def test_batches_fit_one_job_log(self):
        mb = 1024 * 1024
        self.assertEqual(lvc.copy_batches({'a': 40 * mb, 'b': 25 * mb, 'c': 5 * mb}), [['a'], ['b', 'c']])
        self.assertEqual([len(b) for b in lvc.copy_batches({str(i): 1 for i in range(10)})], [8, 2])


PROV_HEAD = ('ipos: {"id":"1"}', '  document {"id":"d1","type":"RHP","sha":"abcd1234","is_active":true}')


def prov_of(*lines):
    return lvc.parse_provenance('\n'.join(['===== a ====='] + list(PROV_HEAD) + list(lines)))['a']


class BlindSpots(unittest.TestCase):
    """Row E-live-check-blind-spots."""

    def test_scan_mark_dropped_by_the_cut_lineage_is_restored(self):
        cut = '{"docType": "RHP", "ocr": {"sourceT...'
        mark = '{"sourceText": "TEXT", "confidence": null}'
        self.assertEqual(lvc.with_ocr({'docType': 'RHP'}, mark)['ocr']['sourceText'], 'TEXT')
        self.assertEqual(lvc.with_ocr(None, mark), {'ocr': json.loads(mark)})
        self.assertEqual(lvc.with_ocr({'docType': 'RHP'}, 'null'), {'docType': 'RHP'}, cut)

    def test_receipts_are_seeded_on_their_document_and_a_cut_value_never(self):
        got = prov_of('  receipt {"type":"RHP","sha":"abcd1234","table_name":"ipos","field_name":"cin","row_key":"","value":"U1\\nX","source_text":"TEXT","page":3}',
                      '  receipt ipo_details.company_x RHP-abcd1234 = ' + 'y' * 80 + ' (TEXT)',
                      '  receipt ipos.face_value RHP-abcd1234 = 10 (TEXT)')
        rows = lvc.receipt_rows(got)
        self.assertEqual([(r['document_id'], r['field_name'], r['value']) for r in rows], [('d1', 'cin', 'U1\nX'), ('d1', 'face_value', '10')])
        self.assertEqual(lvc.unread_receipts(got), 'receipts cut in the log: ipo_details.company_x')

    def test_a_value_over_several_lines_in_the_old_log_is_left_out(self):
        got = prov_of('  receipt ipo_details.address RHP-abcd1234 = first line', 'second line (TEXT)')
        self.assertEqual(lvc.receipt_rows(got), [])
        self.assertIn('ipo_details.address', lvc.unread_receipts(got))

    def test_old_log_stopping_at_400_rows_before_ipos_is_partial(self):
        lines = ['  receipt ipo_risk_factors.heading RHP-abcd1234 = h (TEXT)'] * 400
        self.assertTrue(prov_of(*lines)['receipts_partial'])
        self.assertFalse(prov_of(*lines[:399])['receipts_partial'])

    def test_child_output_that_is_not_utf8_does_not_crash(self):
        bad = [sys.executable, '-c', 'import sys; sys.stderr.buffer.write(b"bad \\xff byte"); sys.exit(1)']
        with self.assertRaises(lvc.Refused) as c:
            lvc.sh(bad)
        self.assertIn('byte', str(c.exception))
        real = subprocess.run
        side = lvc.Side('head', '.', 'x', '/tmp', 'postgresql://a:b@localhost/postgres', 1)
        side.env = dict(os.environ)
        lvc.subprocess.run = lambda args, **kw: real(bad, **{**kw, 'cwd': None})
        try:
            self.assertIn('byte', side.persist('s', 'RHP', {'id': 'd', 'sha': 's'}, 'x.json'))
            self.assertIn('byte', side.walk('1'))
        finally:
            lvc.subprocess.run = real

    def test_files_the_walk_only_imports_are_not_exercised(self):
        root = os.path.join(HERE, '..', '..', '..')
        ran = lvc.walk_run_files(root) | lvc.import_closure(root, 'scraper/scripts/persist-filing.ts')
        unrun = ['packages/shared/src/services/exchange-override.ts', 'scraper/src/services/field-plan-walk-nse-fetcher.ts',
                 'scraper/src/services/newer-document-suggestions.ts']
        self.assertEqual(lvc.unexercised_files(unrun + [lvc.WALK_FETCHER], ran), sorted(unrun))

    def test_a_walk_that_fails_only_on_the_change_blocks(self):
        findings = []
        self.assertIsNone(lvc.walk_errors(findings, 's', [None, 'boom'], 'document walk'))
        self.assertEqual(findings[0]['verdict'], 'FAIL')
        self.assertIn('boom', lvc.walk_errors([], 's', ['boom', None], 'document walk'))

    def test_the_same_finding_from_two_runs_is_listed_once(self):
        first = judge((5,), (5,), (6,))
        findings = list(first)
        lvc.merge(findings, first, 'walk after the save step')
        lvc.merge(findings, judge((5,), (5,), (7,)), 'document walk')
        self.assertEqual([(f['head'], f['at'].endswith('[document walk]')) for f in findings], [(6, False), (7, True)])


NOW = dt.datetime(2026, 12, 30, 12, tzinfo=dt.timezone.utc)
QUEUE = {'.github/workflows/deploy-linux.yml', '.github/workflows/provenance-readings.yml', '.github/workflows/release-preflight.yml'}


def a_run(rid, workflow, status='in_progress', title='Deploy Linux'):
    return {'id': rid, 'name': title, 'display_title': title, 'status': status, 'path': f'.github/workflows/{workflow}'}


class LiveQueue(unittest.TestCase):
    def check(self, runs, jobs=None):
        lvc.refuse_if_live_queue_busy(runs, QUEUE, lambda r: (jobs or {}).get(r['id'], []))

    def test_live_deploy_and_live_read_refuse(self):
        for runs, jobs in ([[a_run(7, 'deploy-linux.yml')], {7: ['Decide (prod, mode=deploy)']}],
                           [[a_run(8, 'provenance-readings.yml', 'queued')], {8: ['Provenance readings (prod)']}],
                           [[a_run(9, 'release-preflight.yml', 'pending', 'Release pre-flight slot=prod')], {}]):
            with self.assertRaises(lvc.Refused):
                self.check(runs, jobs)

    def test_a_pending_run_with_nothing_seen_ahead_of_it_refuses(self):
        with self.assertRaises(lvc.Refused):
            self.check([a_run(4, 'deploy-linux.yml', 'pending')])

    def test_ci_run_and_test_site_deploy_never_refuse(self):
        self.check([a_run(1, 'pr-gate.yml', title='PR Gate'), a_run(2, 'review-gate.yml', 'queued'),
                    a_run(3, 'deploy-linux.yml'), a_run(4, 'deploy-linux.yml', 'pending'),
                    a_run(5, 'deploy-linux.yml', 'completed')],
                   {1: ['gate'], 3: ['Decide (staging, mode=deploy)', 'Deploy (staging)']})

    def test_a_run_whose_slot_is_not_shown_yet_refuses(self):
        with self.assertRaises(lvc.Refused) as c:
            self.check([a_run(7, 'deploy-linux.yml', 'queued')])
        self.assertIn('slot not shown yet', str(c.exception))

    def test_the_queue_is_read_from_the_workflow_files(self):
        got = lvc.queue_workflows(os.path.join(HERE, '..', '..', '..'))
        self.assertIn('.github/workflows/deploy-linux.yml', got)
        self.assertIn('.github/workflows/document-gaps-reading.yml', got)
        self.assertNotIn('.github/workflows/legacy-rows-staging-dryrun.yml', got)
        self.assertNotIn('.github/workflows/pr-gate.yml', got)


def a_reading(folder, sha='aaa1111111', taken=NOW - dt.timedelta(hours=2), slugs=('x-ltd',), drop=()):
    os.makedirs(folder, exist_ok=True)
    files = {'meta.json': json.dumps({'takenAt': taken.isoformat(), 'liveSha': sha, 'current': list(slugs)}),
             'prov-0.txt': ''.join(f'===== {s} =====\nipos: {{"id":"1"}}\n' for s in slugs)}
    for s in slugs:
        files[f'api-{s}.json'] = '{}'
        files[f'public-{s}.txt'] = 'page'
    for name, text in files.items():
        if name not in drop:
            with open(os.path.join(folder, name), 'w') as fh:
                fh.write(text)
    return folder


class SharedReading(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.store = os.path.join(self.tmp, 'shared')

    def publish(self, **kw):
        return lvc.publish_reading(a_reading(os.path.join(self.tmp, f'taken-{len(os.listdir(self.tmp))}'), **kw), self.store)

    def find(self, sha='aaa1111111', slugs=('x-ltd',)):
        return lvc.shared_reading(self.store, sha, list(slugs), NOW)

    def test_same_version_and_day_is_used_byte_for_byte(self):
        own = a_reading(os.path.join(self.tmp, 'own'))
        lvc.publish_reading(own, self.store)
        found, _ = self.find()
        copy = os.path.join(self.tmp, 'copy')
        os.makedirs(copy)
        with open(os.path.join(copy, 'prov-9.txt'), 'w') as fh:
            fh.write('left over')
        lvc.copy_reading(found, copy)
        self.assertEqual(sorted(os.listdir(copy)), sorted(os.listdir(own)))
        for name in os.listdir(own):
            with open(os.path.join(own, name), 'rb') as a, open(os.path.join(copy, name), 'rb') as b:
                self.assertEqual(a.read(), b.read(), name)
        lvc.check_reading(copy, 'aaa1111111', NOW, 24)

    def test_the_newest_one_wins(self):
        self.publish(taken=NOW - dt.timedelta(hours=5))
        self.publish(taken=NOW - dt.timedelta(hours=1))
        self.assertIn('20261230T110000Z', self.find()[0])

    def test_refused_readings(self):
        for kw, why in (({'sha': 'bbb2222222'}, 'now serves'), ({'taken': NOW - dt.timedelta(hours=30)}, '30 h old')):
            self.publish(**kw)
            found, passed = self.find()
            self.assertIsNone(found)
            self.assertTrue(any(why in p for p in passed), passed)

    def test_a_reading_missing_a_part_is_refused_and_never_shared(self):
        for n, part in enumerate(('prov-0.txt', 'api-x-ltd.json', 'public-x-ltd.txt')):
            folder = a_reading(os.path.join(self.tmp, f'bad-{n}'), drop=(part,))
            self.assertIn('incomplete', lvc.publish_reading(folder, self.store))
            with self.assertRaises(lvc.Refused) as c:
                lvc.check_reading(folder, 'aaa1111111', NOW, 24)
            self.assertIn('incomplete', str(c.exception))
        self.assertIsNone(self.find()[0])

    def test_a_bare_provenance_header_is_not_a_complete_reading(self):
        folder = a_reading(os.path.join(self.tmp, 'bare'))
        with open(os.path.join(folder, 'prov-0.txt'), 'w') as fh:
            fh.write('===== x-ltd =====\n')
        self.assertIn('provenance of x-ltd', lvc.missing_parts(folder))

    def test_a_changed_current_list_and_an_empty_store_give_nothing(self):
        self.assertIsNone(self.find()[0])
        self.publish()
        found, passed = self.find(slugs=('x-ltd', 'new-ltd'))
        self.assertIsNone(found)
        self.assertIn('list of current IPOs has changed', passed[0])

    def test_a_reading_without_its_version_is_refused(self):
        folder = a_reading(os.path.join(self.tmp, 'old'))
        with open(os.path.join(folder, 'meta.json'), 'w') as fh:
            json.dump({'takenAt': NOW.isoformat(), 'current': ['x-ltd']}, fh)
        with self.assertRaises(lvc.Refused):
            lvc.check_reading(folder, 'aaa1111111', NOW, 24)


class SnapshotCommand(unittest.TestCase):
    """The command end to end, with the site and GitHub replaced."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.dispatched = []
        self.isin = None
        self.urls = []

        def get_json(url):
            self.urls.append(url)
            if '/api/ipos/x-ltd' in url:
                return {'data': {'ipo': {'isin': self.isin, 'status': 'CLOSED', 'updatedAt': str(len(self.urls))}}}
            if '/api/version' in url:
                return {'data': {'sha': 'aaa1111111'}}
            if '/api/ipos?' in url:
                return {'data': [{'slug': 'x-ltd', 'status': 'OPEN'}], 'pagination': {'hasMore': False}}
            return {}

        def dispatch(batches, out):
            self.dispatched.append(batches)
            with open(os.path.join(out, 'prov-0.txt'), 'w') as fh:
                fh.write('===== x-ltd =====\nipos: {"id":"1"}\n')

        def save_public(slug, path):
            with open(path, 'w') as fh:
                fh.write('page')

        for name, fake in (('get_json', get_json), ('dispatch_reads', dispatch), ('save_public', save_public)):
            self.addCleanup(setattr, lvc, name, getattr(lvc, name))
            setattr(lvc, name, fake)

    def take(self, out, *more):
        text = io.StringIO()
        with contextlib.redirect_stdout(text):
            code = lvc.main(['snapshot', '--out', os.path.join(self.tmp, out), '--dispatch',
                             '--shared', os.path.join(self.tmp, 'shared'), *more])
        self.assertEqual(code, 0)
        return text.getvalue()

    def test_first_takes_a_reading_second_reuses_it_fresh_does_not(self):
        self.assertIn('shared reading:', self.take('one'))
        self.assertIn('reused the shared reading', self.take('two'))
        self.assertEqual(len(self.dispatched), 1)
        self.take('three', '--fresh')
        self.assertEqual(len(self.dispatched), 2)

    def test_a_value_filled_since_the_reading_takes_a_new_one(self):
        self.take('one')
        self.isin = 'INE0LDS01021'
        self.assertIn('stored values have changed', self.take('two'))
        self.assertEqual(len(self.dispatched), 2)

    def test_the_version_is_read_past_the_edge_cache(self):
        self.take('one')
        versions = [u for u in self.urls if '/api/version' in u]
        self.assertTrue(versions and all('?cb=' in u for u in versions), versions)


class Snapshot(unittest.TestCase):
    def test_current_is_open_upcoming_or_closed_within_a_week(self):
        rows = [{'slug': 'open', 'status': 'OPEN'}, {'slug': 'up', 'status': 'UPCOMING'},
                {'slug': 'justclosed', 'status': 'LISTED', 'closeDate': '2026-12-22T00:00:00.000Z'},
                {'slug': 'old', 'status': 'LISTED', 'closeDate': '2026-12-01T00:00:00.000Z'}]
        self.assertEqual(lvc.current_slugs(rows, dt.date(2026, 12, 27)), ['justclosed', 'open', 'up'])

    def test_provenance_log_with_runner_timestamps(self):
        log = '\n'.join(['2026-12-27T02:40:00.1234567Z ' + x for x in [
            '===== a-ltd =====', 'ipos: {"id":"1","company_name":"A"}',
            '  document {"id":"d","type":"RHP"}',
            '  ipo_details.fresh_issue source=DRHP conf=90 at=2026-12-01T00:00:00 prev=null prev_source=null verdict=null by=x ocr=null lineage=null witnesses=null',
            '  ipo_details.broken source=DRHP']])
        got = lvc.parse_provenance(log)['a-ltd']
        self.assertEqual((got['ipos']['company_name'], len(got['documents']), len(got['sources']), len(got['unparsed'])), ('A', 1, 1, 1))

    def test_changed_file_outside_the_save_step_is_named(self):
        changed = ['scraper/src/scrapers/nse-scraper.ts', 'scraper/src/services/filing-persister.ts', 'scraper/scripts/extract_filing.py',
                   'scraper/src/a.test.ts', 'docs/x.md']
        self.assertEqual(lvc.unexercised_files(changed, {'scraper/src/services/filing-persister.ts', 'scraper/scripts/extract_filing.py'}), ['scraper/src/scrapers/nse-scraper.ts'])

    def test_import_closure_follows_relative_and_shared_imports(self):
        with tempfile.TemporaryDirectory() as d:
            files = {'scraper/scripts/p.ts': "import { a } from '../src/a.js';\nimport x from '@ipodhan/shared/utils/s';\n",
                     'scraper/src/a.ts': "export * from './b/index.js';", 'scraper/src/b/index.ts': '', 'packages/shared/src/utils/s.ts': ''}
            for rel, text in files.items():
                os.makedirs(os.path.dirname(os.path.join(d, rel)), exist_ok=True)
                with open(os.path.join(d, rel), 'w') as fh:
                    fh.write(text)
            self.assertEqual(set(files), lvc.import_closure(d, 'scraper/scripts/p.ts'))


class BatchedSeed(unittest.TestCase):
    """One psql per inserted row was 80% of the compare time (row E-live-check-too-slow)."""

    def test_a_seed_writes_with_one_psql_call_in_the_same_order(self):
        side = lvc.Side('base', '.', 'x', '/tmp', 'postgresql://a:b@localhost:5432/postgres', 1)
        side.cols = {t: ['id', 'ipo_id', 'company_name', 'data_source', 'type'] for t in
                     ('ipos', 'ipo_details', 'documents', 'document_fetch_state', 'document_field_receipts', 'field_sources')}
        calls = []
        side.psql = lambda sql, url=None: calls.append(sql) or ''
        doc = {'id': 'd', 'type': 'RHP', 'sha': 's', 'exchange': 'NSE', 'is_active': True,
               'extraction_status': 'COMPLETED', 'extracted_at': None}
        side.seed({'ipos': {'id': 'i', 'company_name': 'A'}, 'documents': [doc, {**doc, 'id': 'e'}], 'receipts': [], 'sources': []},
                  {'ipoDetails': {'dataSource': 'BSE'}})
        self.assertEqual(len(calls), 1)
        order = [line.split()[2].split('(')[0] if line.startswith('insert') else line.split()[0] for line in calls[0].splitlines()]
        self.assertEqual(order, ['truncate', 'ipos', 'ipo_details', 'documents', 'documents'])


class ReadCache(unittest.TestCase):
    """The reader is a function of its code and the file, so one reading serves every run."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.side = os.path.join(self.tmp.name, 'side')
        for rel, text in {'scraper/scripts/extract_filing.py': 'v1', 'scraper/scripts/test_x.py': 't',
                          'scraper/src/config/stated-absence-reasons.json': '[]'}.items():
            self.put(rel, text)

    def put(self, rel, text):
        os.makedirs(os.path.dirname(os.path.join(self.side, rel)), exist_ok=True)
        with open(os.path.join(self.side, rel), 'w') as fh:
            fh.write(text)

    def key(self, sha='s', sme=False, env=None):
        return lvc.read_key(lvc.reader_digest(self.side, env or {}), sha, 'RHP', sme)

    def test_same_code_and_file_same_key_and_tests_do_not_count(self):
        first = self.key()
        self.put('scraper/scripts/test_x.py', 'changed')
        self.assertEqual(first, self.key())

    def test_reader_data_file_document_segment_or_switch_change_the_key(self):
        first = self.key()
        self.assertNotEqual(first, self.key(sha='t'))
        self.assertNotEqual(first, self.key(sme=True))
        self.assertNotEqual(first, self.key(env={'EXTRACTOR_MAX_RSS_MB': '1'}))
        self.put('scraper/src/config/stated-absence-reasons.json', '["x"]')
        second = self.key()
        self.assertNotEqual(first, second)
        self.put('scraper/scripts/extract_filing.py', 'v2')
        self.assertNotEqual(second, self.key())


class Repo(unittest.TestCase):
    """A throwaway git repository with a read/save path, for the decisions that read commits."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = self.tmp.name
        self.git('init', '-q', '-b', 'main')
        self.base = self.commit({'scraper/scripts/persist-filing.ts': "import { a } from '../src/services/saver.js';\n",
                                 'scraper/src/services/saver.ts': 'export const a = 1;\n',
                                 'scraper/src/services/night-job.ts': 'export const n = 1;\n'})
        self.git('checkout', '-q', '-b', 'pr')

    def git(self, *args):
        return subprocess.run(['git', '-C', self.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', *args],
                              capture_output=True, text=True, check=True).stdout.strip()

    def commit(self, files):
        for rel, text in files.items():
            os.makedirs(os.path.dirname(os.path.join(self.repo, rel)), exist_ok=True)
            with open(os.path.join(self.repo, rel), 'w') as fh:
                fh.write(text)
        self.git('add', '-A')
        self.git('commit', '-qm', 'c')
        return self.git('rev-parse', 'HEAD')


class Carry(Repo):
    """A verdict holds on a later commit only when nothing the check runs has changed."""

    def setUp(self):
        super().setUp()
        self.head = self.commit({'scraper/src/services/saver.ts': 'export const a = 2;\n'})
        self.report = {'head': self.head, 'base': self.base, 'verdict': 'PASS', 'judged': ['x'], 'unjudged': {},
                       'findings': [], 'slugs': ['x'], 'partial': False, 'check': lvc.check_digest(lvc.FLAGS_FILE),
                       'takenAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                       'reach': ['scraper/scripts/persist-filing.ts', 'scraper/src/services/saver.ts'],
                       'exercised': ['scraper/scripts/persist-filing.ts', 'scraper/src/services/saver.ts']}

    def carry(self, head, **change):
        return lvc.carry(self.repo, {**self.report, **change}, head, 'main')

    def test_tests_docs_and_jobs_the_check_never_runs_keep_the_verdict(self):
        later = self.commit({'docs/x.md': 'x', 'scraper/src/services/saver.test.ts': 't',
                             'scraper/src/services/night-job.ts': 'export const n = 2;\n'})
        out = '\n'.join(self.carry(later))
        self.assertIn(f'Live values: PASS @ {later[:12]} ', out)
        self.assertIn(f'carried from {self.head[:12]}', out)
        self.assertIn(f'Live values tester must run @ {later[:12]}: scraper/src/services/night-job.ts', out)

    def test_a_file_the_check_runs_means_run_again(self):
        later = self.commit({'scraper/src/services/saver.ts': 'export const a = 3;\n'})
        with self.assertRaisesRegex(lvc.Refused, 'saver.ts'):
            self.carry(later)

    def test_any_doubt_means_run_again(self):
        for files in ({'web/drizzle/migrations/1.sql': 'x'}, {'package-lock.json': '{}'},
                      {'scraper/src/config/reasons.json': '[]'}, {'scripts/ci/live-value-walk.ts': 'x'}):
            with self.assertRaisesRegex(lvc.Refused, 'run again'):
                self.carry(self.commit(files))
            self.git('reset', '-q', '--hard', self.head)
        for change in ({'partial': True}, {'unjudged': {'x': 'y'}}, {'check': 'old'}, {'reach': None},
                       {'takenAt': '2020-01-01T00:00:00+00:00'}, {'verdict': 'PARTIAL-PASS'}):
            with self.assertRaises(lvc.Refused):
                self.carry(self.head, **change)

    def test_main_moving_a_file_the_check_runs_means_run_again(self):
        self.git('checkout', '-q', 'main')
        self.commit({'scraper/scripts/persist-filing.ts': "import { a } from '../src/services/saver.js';\n// main\n"})
        self.git('checkout', '-q', 'pr')
        self.git('merge', '-q', '--no-edit', 'main')
        with self.assertRaisesRegex(lvc.Refused, 'persist-filing'):
            self.carry(self.git('rev-parse', 'HEAD'))


class TesterMustRun(Repo):
    def test_a_file_the_check_never_runs_no_longer_needs_a_waiver(self):
        self.assertEqual(lvc.overall([], ['x'], {}, ['scraper/src/services/night-job.ts'], False), ('PASS', 0))
        self.assertEqual(lvc.overall([], [], {}, ['a'], False), ('CANNOT-JUDGE', 3))
        line = lvc.result_line('PASS', 'h' * 40, 'b' * 40, ['x'], ['x'], [], ['a.ts'])
        self.assertIn('1 files the tester must run', line)

    def gate(self, head, body):
        return lvc.tester_errors(self.repo, self.base, head, body)

    def test_the_merge_needs_a_tester_line_naming_each_file_on_the_head(self):
        head = self.commit({'scraper/src/services/night-job.ts': 'export const n = 2;\n'})
        errors = self.gate(head, 'Live values: PASS @ ' + head[:12])
        self.assertEqual(len(errors), 1)
        self.assertIn('night-job.ts', errors[0])
        ran = f'Tester ran @ {head[:12]}: scraper/src/services/night-job.ts :: ran the job on a local database, 3 rows as expected'
        self.assertEqual(self.gate(head, ran), [])
        self.assertTrue(self.gate(head, f'Tester ran @ {head[:12]}: scraper/src/services/night-job.ts :: ok'))

    def test_a_tester_line_on_an_older_commit_holds_only_while_nothing_run_changed(self):
        head = self.commit({'scraper/src/services/night-job.ts': 'export const n = 2;\n'})
        ran = f'Tester ran @ {head[:12]}: scraper/src/services/night-job.ts :: ran the job on a local database, 3 rows as expected'
        self.assertEqual(self.gate(self.commit({'docs/x.md': 'x'}), ran), [])
        self.assertTrue(self.gate(self.commit({'scraper/src/services/night-job.ts': 'export const n = 3;\n'}), ran))

    def test_a_file_the_save_step_runs_needs_no_tester_line(self):
        self.assertEqual(self.gate(self.commit({'scraper/src/services/saver.ts': 'export const a = 2;\n'}), ''), [])


class ReviewWarnings(Repo):
    """The five warnings of the review of PR 2428."""

    def test_the_gates_own_placeholder_is_not_a_tester_line(self):
        head = self.commit({'scraper/src/services/night-job.ts': 'export const n = 2;\n'})
        copied = f'Tester ran @ {head[:12]}: scraper/src/services/night-job.ts :: <what was run and what it showed>'
        self.assertTrue(lvc.tester_errors(self.repo, self.base, head, copied))
        ran = f'Tester ran @ {head[:12]}: scraper/src/services/night-job.ts :: ran it, 3 rows in <5 s as expected'
        self.assertEqual(lvc.tester_errors(self.repo, self.base, head, ran), [])

    def test_a_fixture_needs_no_tester(self):
        head = self.commit({'packages/shared/src/write-path/__fixtures__/replay.ts': 'export const r = 1;\n'})
        self.assertEqual(lvc.tester_errors(self.repo, self.base, head, ''), [])


class TesterFindings(Repo):
    """The two gaps the tester of PR 2428 found."""

    JOB = 'scraper/src/services/night-job.ts'

    def ran(self, head, path=JOB):
        return f'Tester ran @ {head[:12]}: {path} :: ran the job on a local database, 3 rows as expected'

    def test_a_deleted_or_renamed_code_file_is_named(self):
        for change in (('rm', '-q', self.JOB), ('mv', self.JOB, 'scraper/src/services/day-job.ts')):
            self.git(*change)
            head = self.commit({})
            errors = lvc.tester_errors(self.repo, self.base, head, '')
            self.assertTrue(any(self.JOB in e for e in errors), (change, errors))
            report = {'head': self.base, 'base': self.base, 'verdict': 'PASS', 'judged': ['x'], 'unjudged': {},
                      'findings': [], 'slugs': ['x'], 'partial': False, 'check': lvc.check_digest(lvc.FLAGS_FILE),
                      'takenAt': dt.datetime.now(dt.timezone.utc).isoformat(),
                      'reach': ['scraper/src/services/saver.ts'], 'exercised': ['scraper/src/services/saver.ts']}
            out = lvc.carry(self.repo, report, head, 'main')
            self.assertIn(f'Live values tester must run @ {head[:12]}: {self.JOB}', out)
            self.git('reset', '-q', '--hard', self.base)

    def test_a_later_code_change_under_scraper_scripts_or_shared_voids_the_tester_line(self):
        head = self.commit({self.JOB: 'export const n = 2;\n'})
        for path in ('scripts/lib/calendar.mjs', 'scripts/run.sh', 'scraper/src/services/other.ts',
                     'scraper/config/list.json', 'packages/shared/src/unused.ts', 'package-lock.json'):
            later = self.commit({path: 'x\n'})
            errors = lvc.tester_errors(self.repo, self.base, later, self.ran(head))
            self.assertTrue(any(self.JOB in e for e in errors), path)
            self.git('reset', '-q', '--hard', head)
        later = self.commit({'docs/x.md': 'x', 'scraper/README.md': 'x', 'scraper/tests/unit/a.test.ts': 'x',
                             'scripts/tests/b.sh': 'x', 'web/app/page.tsx': 'x'})
        self.assertEqual(lvc.tester_errors(self.repo, self.base, later, self.ran(head)), [])

    def test_carry_restamps_the_waiver_summary_line_too(self):
        head = self.commit({'scraper/src/services/saver.ts': 'export const a = 2;\n'})
        report = {'head': head, 'base': self.base, 'verdict': 'FAIL', 'judged': ['x'], 'unjudged': {}, 'findings': [],
                  'slugs': ['x'], 'partial': False, 'check': lvc.check_digest(lvc.FLAGS_FILE),
                  'takenAt': dt.datetime.now(dt.timezone.utc).isoformat(), 'reach': ['scraper/src/services/saver.ts'],
                  'exercised': ['scraper/src/services/saver.ts']}
        later = self.commit({'docs/x.md': 'x'})
        body = (f'Live values: WAIVED @ {head[:12]} - 1 values, the change is meant coordinator (owner) 10:00 IST\n'
                f'Live value waived @ {head[:12]}: x ipos.lot_size :: page 4 of the advert coordinator (owner) 10:00 IST\n'
                f'Live IPO not judged @ {head[:12]}: y :: no filing document is stored coordinator (owner) 10:00 IST\n')
        out = lvc.carry(self.repo, report, later, 'main', body=body)
        self.assertIn(f'Live values: WAIVED @ {later[:12]} - 1 values, the change is meant coordinator (owner) 10:00 IST', out)
        self.assertIn(f'Live IPO not judged @ {later[:12]}: y :: no filing document is stored coordinator (owner) 10:00 IST', out)
        self.assertEqual(sum(x.startswith('Live values:') for x in out), 1)  # two different ones conflict in the PR body

    def test_a_reading_with_unread_pages_is_not_cached(self):
        for reading, kept in (({'extraction_status': 'OK'}, True), ({'extraction_status': 'PARTIAL_OCR'}, True),
                              ({'extraction_status': 'INCOMPLETE_PAGES', 'unread_pages': [[1, 'x']]}, False),
                              ({'extraction_status': 'PARTIAL', 'unread_pages': [[1, 'x']]}, False),
                              ({'extraction_status': 'NEEDS_OCR'}, False)):
            path = os.path.join(self.repo, 'r.json')
            with open(path, 'w') as fh:
                json.dump(reading, fh)
            self.assertEqual(lvc.whole_reading(path), kept, reading)
        with open(path, 'w') as fh:
            fh.write('not json')
        self.assertFalse(lvc.whole_reading(path))


class RunLineNamesUnjudged(unittest.TestCase):
    """The line a waiver is checked against names every IPO the run did not judge (requirement 13.7)."""

    HEAD = 'h' * 40

    def test_every_unjudged_ipo_is_named(self):
        line = lvc.run_line(self.HEAD, [], lvc.not_judged(['a', 'b', 'c'], ['c'], {'b': 'x', 'a': 'y'}), True)
        self.assertEqual(line, f"Live values run: @ {'h' * 12} 0 values need a waiver; IPOs not judged: a, b; cannot judge")

    def test_an_ipo_with_no_document_is_named_beside_the_unjudged_ones(self):
        self.assertEqual(lvc.not_judged(['a', 'b', 'c'], ['c'], {'b': 'x'}), ['a', 'b'])
        self.assertEqual(lvc.not_judged(['b', 'a'], [], {}), ['a', 'b'])

    def test_a_full_run_says_none_and_a_try_out_says_so(self):
        self.assertTrue(lvc.run_line(self.HEAD, [], lvc.not_judged(['a'], ['a'], {})).endswith('IPOs not judged: none'))
        self.assertTrue(lvc.run_line(self.HEAD, [], [], try_out=True).endswith('IPOs not judged: none; try-out only'))


if __name__ == '__main__':
    unittest.main()
