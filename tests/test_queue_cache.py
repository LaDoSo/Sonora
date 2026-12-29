"""Queue isolation, validated cache lifetimes and request-local reuse."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import server  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


class QueueCacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.src = Path(tmp.name) / 'source.wav'
        sf.write(self.src, np.zeros((441, 2), np.float32), 44100, subtype='PCM_24')
        catalog = mock.Mock(dir=self.src.parent, stop=threading.Event(), db=None)
        with mock.patch.object(server, 'Catalog', return_value=catalog), mock.patch.object(threading, 'Thread'):
            self.s = server.Service(self.src.parent)
        self.path = self.asset()
        self.track = dict(path=str(self.path), group='drums')
        self.q = dict(tracks=[self.track], bpm=120, bars=1)
        self.single = dict(self.q, single=True)

    def asset(self, **options):
        result = self.s.audio(dict(path=str(self.src), **options))
        path = Path(result['path'])
        stamp = time.time() - 3600
        for f in (path, path.with_suffix('.json')):
            os.utime(f, (stamp, stamp))
        return path

    def sweep(self, *kept):
        with mock.patch.object(server, 'CACHE_LIMIT', 1):
            self.s.trim(grace=1)
        expected = set(kept) | {p.with_suffix('.json') for p in kept}
        self.assertEqual(set(self.s.cache.iterdir()), expected)

    def exercise_queue(self, ops, workers):
        arrived, release = threading.Event(), threading.Event()
        seen, replies, lock = [], [], threading.Condition()
        hot = self.s.audio(dict(path=str(self.src)))
        original_threads = set(threading.enumerate())

        def blocked(q):
            seen.append(q['id'])
            arrived.set()
            if not release.wait(8):
                raise TimeoutError('background task did not drain')
            if q['id'] == 1:
                raise ValueError('expected error')
            return q['op']

        def emit(reply):
            with lock:
                replies.append(reply)
                lock.notify_all()

        def lines():
            try:
                for i in range(workers):
                    yield json.dumps(dict(id=i, op=ops[i % len(ops)])) + '\n'
                    if i == 0:
                        self.assertTrue(arrived.wait(5))
                for tag, extra in [('mix', dict(mixGen=8)), ('stale', dict(mixGen=7)),
                                   ('listen', dict(listenGen=1)), ('legacy', {})]:
                    yield json.dumps(dict(id=tag, op='audio', path=str(self.src), **extra)) + '\n'
                with lock:
                    self.assertTrue(lock.wait_for(lambda: len(replies) == 4, timeout=2), replies)
                    fast = {r['id']: r['result'] for r in replies}
                self.assertEqual(fast, dict(mix=hot, stale={'cancelled': True}, listen=hot, legacy=hot))
                self.assertEqual(seen, [0])
            finally:
                release.set()

        with mock.patch.multiple(self.s, **{op: blocked for op in ops}), \
             mock.patch.object(os, 'cpu_count', return_value=workers * 2), \
             mock.patch.object(server.sys, 'stdin', lines()), mock.patch.object(server, 'send', emit):
            self.s.serve()
        order = list(range(workers))
        self.assertEqual(seen, order)
        self.assertEqual([r['id'] for r in replies[4:]], order)
        self.assertCountEqual([r['id'] for r in replies], order + ['mix', 'stale', 'listen', 'legacy'])
        self.assertEqual([r['id'] for r in replies if not r['ok']], [1])
        self.assertTrue(self.s.catalog.stop.is_set())
        self.assertFalse(set(threading.enumerate()) - original_threads)

    def test_export_and_clips_share_one_queue_without_blocking_audio(self):
        self.exercise_queue(('export', 'clips'), 2)

    def test_meter_queue_never_consumes_the_audio_pool(self):
        self.exercise_queue(('headroom',), 4)

    def test_copy_lives_through_trim_then_becomes_evictable(self):
        copy = shutil.copyfile

        def trim_first(*args, **kwargs):
            self.sweep(self.path)
            return copy(*args, **kwargs)

        with mock.patch.object(shutil, 'copyfile', side_effect=trim_first):
            dest = Path(self.s.export(self.single)['path'])
        self.assertEqual(dest.read_bytes(), self.path.read_bytes())
        self.sweep()

    def test_scope_paths_stay_alive_until_last_stem_is_written(self):
        other = self.asset(bpm=130)
        scope = [self.track, dict(path=str(other), group='fx')]
        count = Counter()
        meter, mix = server.stretch.headroom, server.stretch.mix

        def measure(*args, **kwargs):
            count['measure'] += 1
            self.sweep(self.path, other)
            return meter(*args, **kwargs)

        def write(*args, **kwargs):
            count['write'] += 1
            self.sweep(self.path, other)
            return mix(*args, **kwargs)

        with mock.patch.object(server.stretch, 'headroom', side_effect=measure), \
             mock.patch.object(server.stretch, 'mix', side_effect=write):
            outputs = self.s.export(dict(self.q, scope=scope, stems=True))['paths']
        self.assertEqual(count, {'measure': 1, 'write': 2})
        self.assertTrue(all(sf.info(p).frames > 0 for p in outputs))
        self.sweep()

    def test_one_reader_leaving_does_not_unpin_the_other(self):
        entered, release = threading.Event(), threading.Event()
        meter = server.stretch.headroom

        def paused(*args, **kwargs):
            entered.set()
            if not release.wait(8):
                raise TimeoutError('meter did not drain')
            return meter(*args, **kwargs)

        with mock.patch.object(server.stretch, 'headroom', side_effect=paused), ThreadPoolExecutor(2) as pool:
            run = pool.submit(self.s.headroom, self.q)
            try:
                self.assertTrue(entered.wait(5))
                self.assertIn('path', pool.submit(self.s.export, self.single).result(timeout=3))
                self.sweep(self.path)
            finally:
                release.set()
            self.assertIn('output_gain', run.result(timeout=5))
        self.sweep()

    def test_shared_scope_and_duplicate_paths_validate_once_per_request(self):
        alias = str(self.path.parent) + os.sep + '.' + os.sep + self.path.name
        tracks = [dict(self.track, offset=i / 16) for i in range(32)]
        tracks[-1]['path'] = alias
        q = dict(self.q, tracks=tracks, scope=tracks)
        with mock.patch.object(self.s, 'cache_info', wraps=self.s.cache_info) as check, \
             mock.patch.object(server.stretch, 'headroom', wraps=server.stretch.headroom) as meter:
            self.s.headroom(q)
            self.assertEqual(check.call_count, 1)
            self.s.headroom(q)
            self.assertEqual(check.call_count, 2)
            self.s.export(q)
            self.assertEqual(check.call_count, 3)
            meter.assert_called_once()
            self.assertEqual(len(meter.call_args.args[0]), 32)
            stamp = self.path.stat().st_mtime_ns + 2_000_000_000
            os.utime(self.path, ns=(stamp, stamp))
            self.s.headroom(q)
            self.assertEqual(meter.call_count, 2)
        self.sweep()

    def test_invalid_duplicate_track_and_partial_validation_unpin_on_error(self):
        other = self.asset(bpm=130)
        for bad in [dict(self.track, group='mix'), dict(self.track, gain=4), dict(path=None),
                    dict(path=str(self.src)), dict(path=str(self.s.cache / 'missing.wav'))]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.s.export(dict(self.q, scope=[dict(path=str(other), group='fx'), self.track, bad]))
        for bad in [dict(self.single, bpm=0), dict(self.single, label='bad'),
                    dict(self.single, tracks=[self.track, self.track]),
                    dict(self.q, tracks=[self.track] * 33)]:
            with self.assertRaises(ValueError):
                self.s.export(bad)
        self.sweep()

    def test_complete_preview_is_exact_copy_only(self):
        preview = self.asset(preview=True)
        q = dict(self.single, tracks=[dict(self.track, path=str(preview))])
        self.assertEqual(Path(self.s.export(q)['path']).read_bytes(), preview.read_bytes())
        for op, request in [(self.s.export, dict(q, processClip=True)), (self.s.headroom, q),
                            (self.s.export, dict(self.q, scope=q['tracks'])),
                            (self.s.export, dict(q, single=False))]:
            with self.assertRaises(ValueError):
                op(request)
        side = preview.with_suffix('.json')
        meta = json.loads(side.read_text('utf8'))
        side.write_text(json.dumps(dict(meta, truncated=True)), 'utf8')
        os.utime(side, (1_000_000_000, 1_000_000_000))
        with self.assertRaises(ValueError):
            self.s.export(q)
        self.sweep()

    def test_bad_wav_or_sidecar_cannot_reuse_a_meter_hit(self):
        self.s.headroom(self.q)
        for path in (self.path, self.path.with_suffix('.json')):
            original = path.read_bytes()
            stamp = path.stat().st_mtime_ns
            path.write_bytes(original[:-6])
            os.utime(path, ns=(stamp, stamp))
            with self.assertRaises(ValueError):
                self.s.headroom(self.q)
            path.write_bytes(original)
            os.utime(path, ns=(stamp, stamp))
        self.sweep()

    def test_scope_rechecks_wav_and_sidecar_if_revision_changes(self):
        check = self.s.cached_tracks
        for path in (self.path, self.path.with_suffix('.json')):
            original = path.read_bytes()
            stamp = path.stat().st_mtime_ns

            def change(*args, **kwargs):
                result = check(*args, **kwargs)
                path.write_bytes(original[:-6])
                return result

            with mock.patch.object(self.s, 'cached_tracks', side_effect=change), self.assertRaises(ValueError):
                self.s.export(dict(self.q, scope=self.q['tracks']))
            path.write_bytes(original)
            os.utime(path, ns=(stamp, stamp))
        self.sweep()

    def test_output_errors_leave_no_refs_or_incomplete_files(self):
        for target, method, q in [(shutil, 'copyfile', self.single),
                                  (server.stretch, 'export_clip', dict(self.single, processClip=True)),
                                  (server.stretch, 'headroom', dict(self.q, scope=self.q['tracks'])),
                                  (server.stretch, 'mix', dict(self.q, scope=self.q['tracks'], tracksMode=True))]:
            with mock.patch.object(target, method, side_effect=OSError('simulated')):
                with self.assertRaises(OSError):
                    self.s.export(q)
        self.assertFalse(any(p.is_file() for p in self.s.exports.rglob('*')))
        self.sweep()


if __name__ == '__main__':
    unittest.main()
