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
        for args in (([], [], {}, []), ([], ['a'], {'b': 'no reader output'}, []), ([], ['a'], {}, ['scraper/src/x.ts'])):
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


class BaseFix(unittest.TestCase):
    """PR 2386: the base (main) cannot save because the registrar insert has no ipo_id (commit 0469f9d2)."""

    OLD, NEW = lvc.BASE_FIX_OLD, lvc.BASE_FIX_NEW
    BASE = 'before\n' + OLD + 'after\n'
    HEAD = 'other change\n' + NEW + 'after\n'
    DIFF = f'--- a/x\n+++ b/x\n@@ -1 +1 @@\n-{OLD}+{NEW}'

    def refused(self, text, diff=DIFF, base=BASE, head=HEAD, ancestor=True):
        with self.assertRaises(lvc.Refused) as c:
            lvc.base_fix(diff, base, head, ancestor)
        self.assertIn(text, str(c.exception))

    def test_applies_that_one_line_and_nothing_else(self):
        self.assertEqual(lvc.base_fix(self.DIFF, self.BASE, self.HEAD, True), 'before\n' + self.NEW + 'after\n')

    def test_commit_outside_the_head_is_refused(self):
        self.refused('not part of the head', ancestor=False)

    def test_commit_that_changes_another_line_in_the_file_is_refused(self):
        self.refused('not exactly the one crash-fix line', diff=self.DIFF + '+const extra = 1;\n')
        self.refused('not exactly the one crash-fix line', diff='')

    def test_line_missing_from_the_head_is_refused(self):
        self.refused('head does not hold', head=self.BASE)

    def test_base_without_the_broken_line_is_refused(self):
        self.refused('base does not hold', base=self.HEAD)
        self.refused('base does not hold', base=self.BASE + self.OLD)

    def test_only_the_registrar_crash_calls_for_the_fix(self):
        self.assertTrue(lvc.needs_base_fix('DatabaseError: Failed to fill the registrar contact for IPO: abc'))
        self.assertFalse(lvc.needs_base_fix('DatabaseError: Failed to fill the BRLM list'))
        self.assertFalse(lvc.needs_base_fix(''))

    def test_refused_when_the_unpatched_base_never_crashed(self):
        with self.assertRaises(lvc.Refused) as c:
            lvc.check_base_fix_used('abc123', [])
        self.assertIn('did not fail to save', str(c.exception))
        lvc.check_base_fix_used('abc123', ['travelstack'])
        lvc.check_base_fix_used(None, [])

    def test_result_line_names_the_commit_and_says_base_fixed(self):
        line = lvc.result_line('PASS', 'h' * 40, 'b' * 40, ['a'], ['a'], [], ('18c092a3' + '0' * 32, ['a']))
        self.assertIn('base fixed with 18c092a30000 for 1 IPOs', line)
        self.assertNotIn('base fixed', lvc.result_line('PASS', 'h' * 40, 'b' * 40, ['a'], ['a'], []))


class BothMoved(unittest.TestCase):
    """PR 2396 review B1: on a base-fixed IPO, a value both sides move away from live could PASS."""

    PROOF = 'RHP page 12 prints this figure for the issue'

    def finding(self, slug='travelstack', head=2000000000, tag=''):
        return {'slug': slug, 'table': 'ipo_details', 'at': f'{slug} ipo_details.fresh_issue{tag}', 'live': 1987100000,
                'base': head, 'head': head, 'verdict': 'BOTH'}

    def line(self, judgement='right', head=2000000000, proof=PROOF):
        return {'at': 'travelstack ipo_details.fresh_issue', 'live': 1987100000, 'head': head, 'judgement': judgement, 'proof': proof}

    def apply(self, lines, *findings, fixed=('travelstack',)):
        return lvc.apply_judgements(list(findings), list(fixed), lines)

    def test_unjudged_value_is_listed_and_never_a_pass(self):
        out = self.apply([], self.finding())
        self.assertEqual(out[0]['verdict'], 'CANNOT')
        self.assertEqual(lvc.overall(out, ['travelstack'], {}, [], False), ('CANNOT-JUDGE', 3))

    def test_an_ipo_that_did_not_need_the_fix_is_unchanged(self):
        self.assertEqual(self.apply([], self.finding(), fixed=())[0]['verdict'], 'BOTH')

    def test_new_value_proven_right_passes_and_wrong_fails(self):
        out = self.apply([self.line()], self.finding(), self.finding(tag=' [document walk]'))
        self.assertEqual([f['verdict'] for f in out], ['SETTLED', 'SETTLED'])
        self.assertEqual(lvc.overall(out, ['travelstack'], {}, [], False), ('PASS', 0))
        out = self.apply([self.line('wrong')], self.finding())
        self.assertEqual(lvc.overall(out, ['travelstack'], {}, [], False), ('FAIL', 1))

    def test_a_judgement_for_another_value_does_not_count_and_is_refused(self):
        with self.assertRaises(lvc.Refused) as c:
            self.apply([self.line(head=1)], self.finding())
        self.assertIn('matches no listed value', str(c.exception))

    def test_judgement_without_a_source_is_refused(self):
        for bad in (self.line(proof='it is already so on main'), self.line(proof=''), self.line('ok')):
            with self.assertRaises(lvc.Refused):
                self.apply([bad], self.finding())

    def test_two_answers_for_one_value_are_refused(self):
        with self.assertRaises(lvc.Refused):
            self.apply([self.line(), self.line('wrong')], self.finding())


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

    def test_busy_deploy_queue(self):
        self.refused(lvc.refuse_if_slot_busy, [{'name': 'Deploy (linux)', 'id': 7, 'status': 'queued'}], text='deploy queue is busy')
        lvc.refuse_if_slot_busy([{'name': 'Deploy (linux)', 'id': 7, 'status': 'completed'}])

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


if __name__ == '__main__':
    unittest.main()
