"""Synthetic drop/inspect integration tests; no UI, user catalogue or live worker."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import server
import sonic
import guidance


def write(path, frames=6000, sample=2000):
    with wave.open(str(path), 'wb') as f:
        f.setparams((1, 2, 24000, frames, 'NONE', 'not compressed'))
        f.writeframes(sample.to_bytes(2, 'little', signed=True) * frames)
    return path


class InspectWork(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.local = self.root / 'local'
        self.local.mkdir()
        with patch.object(server.Service, 'background', return_value=None):
            self.s = server.Service(self.root / 'index')
            self.s.thread.join(2)
        self.cat = self.s.catalog
        self.cat.notify = lambda *args: None
        self.addCleanup(self.cat.close_current)
        self.pool = ThreadPoolExecutor(3)
        self.addCleanup(self.pool.shutdown)

    def submit(self, fn, *args):
        def task():
            try:
                return fn(*args)
            finally:
                self.cat.close_current()
        return self.pool.submit(task)

    def scan(self, p):
        self.cat.scan([self.local])
        return self.cat.db.execute('SELECT id FROM clips WHERE path=?', (str(p),)).fetchone()[0]

    def drop(self, p):
        return self.s.dispatch(dict(op='file', path=str(p)))

    @contextmanager
    def blocked(self):
        """Hold just the first decoder after its file has been closed."""
        first = threading.Event()
        release = threading.Event()
        raw, calls = sonic.analyze, []
        def analyze(path, **kwargs):
            data = raw(path, **kwargs)
            calls.append(path)
            if len(calls) == 1:
                first.set()
                self.assertTrue(release.wait(5))
            return data
        with patch.object(sonic, 'analyze', analyze):
            try:
                yield first, calls
            finally:
                release.set()


class FileTests(InspectWork):
    def test_detached_cache_is_private_bounded_and_skips_index_writes(self):
        p = write(self.root / 'Piano.wav')
        old = self.cat.db.total_changes
        with patch.object(sonic, 'analyze', wraps=sonic.analyze) as analyze:
            a = self.drop(p)
            b = self.drop(p)
            self.assertEqual(a, b)
            a['wave'][0] = -1
            a['measure']['peak'] = 'edited'
            self.assertEqual(self.drop(p), b)
            self.assertEqual(analyze.call_count, 1)
            for i in range(server.MAX_TRACKS):
                self.drop(write(self.root / f'Piano{i}.wav', frames=480))
            self.assertEqual(self.drop(p), b)
            self.assertEqual(analyze.call_count, server.MAX_TRACKS + 2)
        self.assertIsNone(b['id'])
        self.assertEqual(old, self.cat.db.total_changes)
        self.assertEqual(self.cat.count(), 0)

    def test_changed_path_is_detached_and_rescan_takes_priority(self):
        p = write(self.local / 'Piano.wav')
        i = self.scan(p)
        a = self.drop(p)
        self.cat.edit(i, dict(key='C#m', bpm=85, tags=['Mine']))
        self.s.dispatch(dict(op='favorite', clip=i, value=True))
        saved = dict(self.cat.get(i))
        write(p, 18000)
        b = self.drop(p)
        self.assertIsNone(b['id'])
        self.assertTrue(b['indexChanged'])
        self.assertEqual((a['duration'], b['duration']), (.25, .75))
        self.assertEqual(b['size'], p.stat().st_size)
        self.assertEqual(b['wave'], sonic.analyze(str(p))['wave'])
        self.assertNotEqual(b.get('key'), 'C#m')
        self.assertNotIn('Mine', b['tags'])
        self.assertEqual(dict(self.cat.get(i)), saved)
        t = dict(path=str(p), id=b['id'], key=b.get('key'), uid='dropped')
        self.s.dispatch(dict(op='save', k='mix', v=dict(list=[t])))
        self.cat.edit(i, dict(key='Em'))
        self.assertEqual(self.scan(p), i)
        new = self.drop(p)
        self.assertEqual((new['id'], new['key'], new['fav'], new['duration']), (i, 'Em', 1, .75))
        self.assertEqual(self.s.dispatch(dict(op='read', k='mix'))['list'][0], t)

    def test_same_second_same_size_change_and_removal(self):
        p = write(self.root / 'Piano.wav')
        def modified(ns):
            t = 1701000000000000000 + ns
            os.utime(p, ns=(t, t))
        modified(0)
        with patch.object(sonic, 'analyze', wraps=sonic.analyze) as analyze:
            a = self.drop(p)
            write(p, sample=0)
            modified(100000000)
            b = self.drop(p)
            self.assertEqual(a['size'], b['size'])
            self.assertNotEqual(a['wave'], b['wave'])
            self.assertEqual(analyze.call_count, 2)
            p.unlink()
            self.assertRaises((OSError, ValueError), self.drop, p)

    def test_decoder_failure_does_not_poison_the_same_revision(self):
        p = write(self.root / 'Piano.wav')
        with patch.object(sonic, 'analyze', side_effect=ValueError('temporary')):
            self.assertRaisesRegex(ValueError, 'temporary', self.drop, p)
        self.assertEqual(self.drop(p)['duration'], .25)

    def test_same_revision_is_shared_and_other_paths_run_independently(self):
        p, other = write(self.root / 'Piano.wav'), write(self.root / 'Bass.wav')
        with self.blocked() as (started, calls):
            a = self.submit(self.drop, p)
            self.assertTrue(started.wait(3))
            b = self.submit(self.drop, p)
            self.assertTrue(self.submit(self.drop, other).result(3)['wave'])
        self.assertEqual(a.result(3), b.result(3))
        self.assertCountEqual(calls, [str(p), str(other)])

    def test_replacement_during_decoder_cannot_stale_or_block_new_revision(self):
        p = write(self.root / 'Piano.wav')
        with self.blocked() as (started, calls):
            a = self.submit(self.drop, p)
            self.assertTrue(started.wait(3))
            write(p, 18000)
            b = self.submit(self.drop, p).result(3)
        self.assertRaisesRegex(ValueError, '变动', a.result, 3)
        self.assertEqual(len(calls), 2)
        self.assertEqual(b['duration'], .75)
        self.assertEqual(self.drop(p), b)


class IndexedTests(InspectWork):
    def test_scan_batch_keeps_measurements_until_commit_and_preserves_edits(self):
        p = write(self.local / 'A.wav')
        slow = write(self.local / 'B.wav')
        i = self.scan(p)
        ready, release = threading.Event(), threading.Event()
        raw, calls = sonic.analyze, []
        def analyze(path, **kw):
            calls.append(path)
            if path == str(slow):
                ready.set()
                self.assertTrue(release.wait(5))
            return raw(path, **kw)
        with patch.object(sonic, 'analyze', analyze), patch.object(guidance, 'store', wraps=guidance.store) as store:
            bg = self.submit(self.cat.analyze_all, 1)
            try:
                self.assertTrue(ready.wait(3))
                self.cat.edit(i, dict(tags=['Mine'], bpm=109))
                result = self.submit(self.drop, p).result(3)
                self.assertEqual((result['tags'], result['bpm']), (['Mine'], 109))
            finally:
                release.set()
            bg.result(3)
        self.assertEqual(sum(c.args[1] == i for c in store.call_args_list), 1)
        self.assertEqual(calls.count(str(p)), 1)
        self.assertEqual(self.cat.pending(), 0)

    def test_running_cancel_skips_mutations_and_does_not_poison_next_read(self):
        p = write(self.local / 'A.wav')
        i = self.scan(p)
        before = self.cat.generation
        cancel = threading.Event()
        with self.blocked() as (started, calls):
            old = self.submit(self.s.dispatch, dict(op='inspect', clip=i), cancel)
            self.assertTrue(started.wait(3))
            cancel.set()
        self.assertEqual(old.result(3), {'cancelled': True})
        self.assertEqual((self.cat.get(i)['state'], self.cat.generation), (0, before))
        self.assertEqual(self.submit(self.drop, p).result(3)['state'], 1)

    def test_cancelled_waiter_and_live_reader_can_share_same_decoder(self):
        p = write(self.local / 'A.wav')
        i = self.scan(p)
        before = self.cat.generation
        cancel = threading.Event()
        seen = threading.Event()
        raw = self.cat.analyze_one
        def observer(row):
            seen.set()
            return raw(row)
        with self.blocked() as (started, calls):
            first = self.submit(self.drop, p)
            self.assertTrue(started.wait(3))
            with patch.object(self.cat, 'analyze_one', observer):
                old = self.submit(self.s.dispatch, dict(op='inspect', clip=i), cancel)
                self.assertTrue(seen.wait(3))
                cancel.set()
                self.assertEqual(old.result(3), {'cancelled': True})
        self.assertEqual(first.result(3)['state'], 1)
        self.assertEqual((calls, self.cat.generation), ([str(p)], before + 1))

    def test_rescan_mid_decode_never_publishes_an_empty_or_wrong_version(self):
        p = write(self.local / 'Piano.wav')
        i = self.scan(p)
        with self.blocked() as (started, calls):
            old = self.submit(self.cat.inspect, i)
            self.assertTrue(started.wait(3))
            write(p, 18000)
            self.assertEqual(self.scan(p), i)
            self.cat.edit(i, dict(bpm=103))
            request = self.submit(self.cat.inspect, i).result(3)
        self.assertRaisesRegex(ValueError, '变动', old.result, 3)
        self.assertEqual((request['duration'], request['bpm'], len(request['wave'])), (.75, 103, 240))
        self.assertEqual(request, self.cat.inspect(i))

    def test_unscanned_pending_replacement_is_read_only_and_stale_scan_terminates(self):
        p = write(self.local / 'Piano.wav')
        i = self.scan(p)
        write(p, 18000)
        saved = dict(self.cat.get(i))
        self.assertIsNone(self.drop(p)['id'])
        self.assertRaisesRegex(ValueError, '变动', self.cat.inspect, i)
        self.assertEqual(dict(self.cat.get(i)), saved)
        self.cat.analyze_all(1)
        self.assertEqual(self.cat.get(i)['state'], -1)
        self.scan(p)
        self.assertEqual(self.cat.inspect(i)['duration'], .75)

    def test_ready_offline_index_edits_still_work_and_removed_entries_stay_removed(self):
        p = write(self.local / 'Piano.wav')
        i = self.scan(p)
        self.cat.inspect(i)
        p.unlink()
        edited = self.cat.edit(i, dict(tags=['offline']))
        self.assertEqual(edited['tags'], ['offline'])
        self.assertRaises((OSError, ValueError), self.drop, p)
        self.cat.remove(edited['root'])
        self.assertRaises(ValueError, self.cat.inspect, i)


if __name__ == '__main__':
    unittest.main()
