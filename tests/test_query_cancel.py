"""Library searches use an isolated catalog and the in-process stdin dispatcher."""
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import catalog
import server


class QueryCancellationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.cat = catalog.Catalog(directory.name)
        self.addCleanup(self.cat.close_current)
        with self.cat.db as db:
            db.executemany('''INSERT INTO clips(id,rank,state,category,kind,search,name,tags)
                              VALUES(?,?,1,'snare','shot','tone wind up','Water','|Snare|')''',
                           ((i, i) for i in range(1, 2001)))
            db.execute('''INSERT INTO signals(id,role,flex,source,mode,ident,category,kind)
                          SELECT id,'hit','','',0,id,category,kind FROM clips''')

    def test_interrupted_scans_never_publish_partial_results_or_leak_handler(self):
        for args in ({'text': '"tone"'}, {'text': 'water'}, {'text': 'wind up'}, {'part': 'snare'}):
            with self.subTest(query=args):
                self.cat.invalidate()
                # Cancel after entry, during the SQLite VM traversal.
                calls = 0
                def stop():
                    nonlocal calls
                    calls += 1
                    return calls >= 4
                event = mock.Mock(is_set=stop)
                with mock.patch.object(catalog.parts, 'match_part', return_value=True):
                    self.assertEqual(self.cat.query(args, cancelled=event), {'cancelled': True})
                    self.assertFalse(self.cat._nature_cache or self.cat._part_cache)
                    self.assertEqual(self.cat._ranked_ids.cache_info().currsize, 0)
                    self.assertIsNone(catalog._query_cancelled.get())
                    self.assertFalse(self.cat.db.in_transaction)
                    # The same worker must still be able to write and re-read all rows.
                    with self.cat.db as db:
                        db.execute('UPDATE clips SET fav=1')
                    self.assertEqual(self.cat.query(args)['total'], 2000)
                    self.assertEqual(self.cat.query(args, threading.Event())['total'], 2000)
                    self.assertGreaterEqual(calls, 4)

    def test_cancel_before_rank_cache_publication_and_after_invalidation(self):
        event = threading.Event()
        original = self.cat._scan_ranked_ids
        def staged(*args):
            result = original(*args)
            event.set()
            return result
        args = {'text': '"tone"'}
        with mock.patch.object(self.cat, '_scan_ranked_ids', side_effect=staged):
            self.assertEqual(self.cat.query(args, event), {'cancelled': True})
        self.assertEqual(self.cat._ranked_ids.cache_info().currsize, 0)
        self.assertEqual(self.cat.query(args, threading.Event())['total'], 2000)
        self.cat.invalidate()
        with self.cat.db as db:
            db.execute('UPDATE clips SET search=NULL WHERE id<=20')
        self.assertEqual(self.cat.query(args, threading.Event())['total'], 1980)

    def test_cancel_while_waiting_for_part_does_not_take_another_workers_lock(self):
        lock = self.cat._part_locks['snare']
        entered = threading.Event()
        event = threading.Event()
        original = self.cat._part_ids
        def staged(*args):
            entered.set()
            return original(*args)
        with mock.patch.object(self.cat, '_part_ids', side_effect=staged), \
                server.concurrent.futures.ThreadPoolExecutor(1) as pool:
            with lock:
                task = pool.submit(self.cat.query, {'part': 'snare'}, event)
                self.assertTrue(entered.wait(3))
                event.set()
                self.assertEqual(task.result(timeout=3), {'cancelled': True})
                self.assertTrue(lock.locked())
        self.assertFalse(self.cat._part_cache)

    def test_stale_request_skips_database_and_unrelated_errors_propagate(self):
        event = threading.Event()
        event.set()
        self.cat.close_current()
        self.assertEqual(self.cat.query({}, event), {'cancelled': True})
        self.assertFalse(hasattr(self.cat.local, 'db'))
        event.clear()
        with self.assertRaises(ValueError):
            self.cat.query({'categories': 'kick'}, event)
        def invalid(_):
            event.set()
            return self.cat.db.execute('SELECT * FROM missing_table')
        with mock.patch.object(self.cat, '_query', side_effect=invalid):
            with self.assertRaisesRegex(sqlite3.OperationalError, 'missing_table'):
                self.cat.query({}, event)
        self.assertEqual(self.cat.count(), 2000)
        self.assertIsNone(catalog._query_cancelled.get())

    def test_stdin_replaces_queued_search_and_keeps_other_operations(self):
        service = server.Service.__new__(server.Service)
        service.catalog = self.cat
        service.wake = threading.Event()
        service.thread = mock.Mock()
        service.settings_lock = threading.Lock()
        replies = []
        service.post = replies.append
        started = threading.Barrier(6)
        release = threading.Event()
        entered = []
        original = self.cat._query
        def gated(q):
            entered.append(q['id'])
            if q['id'] <= 5:
                started.wait(timeout=5)
                if not release.wait(5):
                    raise RuntimeError('test gate timeout')
            return original(q)
        def query(i, gen, session='main'):
            return dict(id=i, op='query', querySession=session, queryGen=gen, offset=i*10, limit=10)
        def lines():
            try:
                for i in range(1, 6):
                    yield json.dumps(query(i, 1, 'other' if i==5 else 'main'))
                started.wait(timeout=5)
                yield json.dumps(query(6, 1))  # already queued before generation 2
                yield json.dumps(query(7, 2))
                yield json.dumps(query(8, 2))
                yield json.dumps(query(9, 1))  # older message reaching stdin late
                yield json.dumps(dict(id=10, op='query'))
                for i, op in enumerate(('favorite','stats','save','scan','audio','read'), 11):
                    yield json.dumps(dict(id=i, op=op, queryGen=9, querySession='main',
                                          k='example', v=42, clip=1, value=True, paths=['fake']))
            finally:
                release.set()
        with mock.patch.object(server.sys, 'stdin', lines()), \
                mock.patch.object(self.cat, '_query', side_effect=gated), \
                mock.patch.object(self.cat, 'scan', return_value='scan') as scan, \
                mock.patch.object(service, 'audio', return_value='audio') as audio:
            service.serve()
        self.assertCountEqual([r['id'] for r in replies], range(1,17))
        self.assertTrue(all(r['ok'] for r in replies), replies)
        out = {r['id']:r['result'] for r in replies}
        self.assertCountEqual(entered, (1,2,3,4,5,7,8,10))
        for i in (1,2,3,4,6,9):
            self.assertEqual(out[i], {'cancelled': True})
        for i in (5,7,8):
            self.assertEqual([r['id'] for r in out[i]['items']], list(range(i*10+1,i*10+11)))
        self.assertEqual(out[10]['total'], 2000)
        self.assertEqual([out[11],out[12]['total'],out[13],out[14],out[15],out[16]],
                         [True,2000,True,'scan','audio',42])
        self.assertEqual(self.cat.db.execute('SELECT fav FROM clips WHERE id=1').fetchone()[0], 1)
        scan.assert_called_once()
        self.assertIsNone(audio.call_args.kwargs['cancelled'])

    def test_document_history_bounded_and_invalid_tags_leave_it_untouched(self):
        history = {}
        for q in ({}, {'queryGen':1}, {'querySession': [], 'queryGen':1},
                  {'querySession':'main', 'queryGen':True}, {'querySession':'main', 'queryGen':-1}):
            self.assertIsNone(server._query_event(history,q))
        self.assertEqual(history,{})
        events = [server._query_event(history,dict(querySession=str(i), queryGen=1)) for i in range(80)]
        self.assertLessEqual(len(history),64)
        self.assertFalse(any(e.is_set() for e in events))


if __name__ == '__main__':
    unittest.main()
