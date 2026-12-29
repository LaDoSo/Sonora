"""Regression tests for cache access and cancellable recommendation requests."""
import io
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

ENGINE = Path(__file__).resolve().parents[1] / 'engine'
sys.path.insert(0, str(ENGINE))

import server  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


class ServerUpdateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.service = server.Service.__new__(server.Service)
        self.service.cache = self.root / 'Preview'
        self.service.cache.mkdir()
        self.service.locks = [threading.Lock()]
        self.service.trim_lock = threading.Lock()
        self.service.cache_writes = 0
        self.service.last_trim = time.monotonic()
        self.service.gen_lock = threading.Lock()
        self.service.mix_gen = 0
        self.service.level_lock = threading.Lock()
        self.service.last_headroom = None

    def test_favorite_missing_clip_reports_removed(self):
        db = sqlite3.connect(':memory:')
        db.execute('CREATE TABLE clips(id INTEGER PRIMARY KEY, fav INTEGER)')
        db.execute('INSERT INTO clips VALUES (7, 0)')
        self.addCleanup(db.close)
        catalog = mock.Mock(db=db, write=threading.RLock())
        self.service.catalog = catalog
        self.assertTrue(self.service.dispatch({'op': 'favorite', 'clip': 7, 'value': True}))
        self.assertEqual(db.execute('SELECT fav FROM clips WHERE id=7').fetchone()[0], 1)
        with self.assertRaisesRegex(ValueError, '已移除'):
            self.service.dispatch({'op': 'favorite', 'clip': 8, 'value': True})

    def test_audio_cache_hit_updates_sidecar_and_keeps_pcm_version(self):
        source = self.root / 'source.wav'
        sf.write(source, np.zeros((256, 2), dtype=np.float32), 44100, subtype='PCM_24')

        def render(src, dest, source_bpm, bpm, kind, pitch):
            sf.write(dest, np.zeros((256, 2), dtype=np.float32), 44100, subtype='PCM_24')
            return dict(frames=256, sample_rate=44100, duration=256 / 44100,
                        beats=256 / 17640, peak=0.0, output_gain=1.0, pitch=pitch)

        q = {'path': str(source), 'bpm': 120, 'kind': 'shot'}
        with mock.patch.object(server.stretch, 'render', side_effect=render):
            first = self.service.audio(q)
            wav = Path(first['path'])
            side = wav.with_suffix('.json')
            before = wav.stat().st_mtime_ns
            time.sleep(.025)
            second = self.service.audio(q)
        self.assertEqual(first['path'], second['path'])
        self.assertEqual(before, wav.stat().st_mtime_ns)
        self.assertGreater(side.stat().st_mtime_ns, before)
        track = {'path': first['path'], 'group': 'drums'}
        qlevel = {'tracks': [track], 'bpm': 120, 'bars': 1}
        with mock.patch.object(server.stretch, 'headroom', return_value={'peak': 0.0, 'output_gain': 1.0}) as meter:
            self.service.headroom(qlevel)
            self.service.audio(q)
            self.service.headroom(qlevel)
        meter.assert_called_once()

    def test_trim_keeps_most_recently_accessed_cache(self):
        files = {}
        now = time.time()
        import os
        for name, age in [('old-a', 300), ('old-b', 200), ('recent', 1)]:
            wav = self.service.cache / (name + '.wav')
            wav.write_bytes(b'w' * 100)
            side = wav.with_suffix('.json')
            side.write_text('{}', 'utf8')
            old = now - 500
            os.utime(wav, (old, old))
            os.utime(side, (now - age, now - age))
            files[name] = wav
        with mock.patch.object(server, 'CACHE_LIMIT', 150):
            self.service.trim(grace=10)
        self.assertTrue(files['recent'].exists())
        self.assertFalse(files['old-a'].exists())
        self.assertFalse(files['old-b'].exists())

    def test_real_recommendation_accepts_tagged_and_legacy_requests(self):
        cat = self.service.catalog = server.Catalog(self.root)
        self.addCleanup(cat.close_current)
        event = threading.Event()
        q = dict(id=1, op='recommend', group='drums', recGen=1)
        normal = self.service.dispatch(q, event)
        self.assertFalse(normal.get('cancelled'))
        self.assertEqual(normal, self.service.dispatch(dict(id=2, op='recommend', group='drums')))
        event.set()
        self.assertEqual(self.service.dispatch(q, event), dict(cancelled=True, items=[],
                         matched=0, compatibleCount=0, hasMore=False))
        self.assertFalse(cat.db.in_transaction)

    def test_cancel_during_pool_scan_cannot_publish_a_partial_result(self):
        cat = self.service.catalog = server.Catalog(self.root)
        self.addCleanup(cat.close_current)
        event = threading.Event()
        def cancelled_pool(*args, **kwargs):
            event.set()
            return iter(())
        with mock.patch('recommend._pool', side_effect=cancelled_pool):
            result = self.service.dispatch(dict(id=2, op='recommend', recGen=2), event)
        self.assertTrue(result['cancelled'])
        self.assertEqual(result['items'], [])
        self.assertFalse(cat.db.in_transaction)

    def test_serve_cancels_previous_tagged_recommendation_request(self):
        started = threading.Event()
        observed = []

        def fake_recommend(cat, q, cancelled=None):
            observed.append((q['id'], cancelled))
            if q['id'] == 1:
                started.set()
                until = time.monotonic() + 2
                while not cancelled() and time.monotonic() < until:
                    time.sleep(.005)
                if cancelled():
                    return {'cancelled': True}
            return {'cancelled': False, 'id': q['id']}

        class CatalogStub:
            def __init__(self):
                self.stop = threading.Event()
                self.db = None

            def close_current(self):
                pass

        class ThreadStub:
            def join(self, timeout=None):
                pass

        self.service.catalog = CatalogStub()
        self.service.wake = threading.Event()
        self.service.thread = ThreadStub()
        request_rows = [
            {'id': 0, 'op': 'recommend'},
            {'id': 1, 'op': 'recommend', 'recGen': 4},
            {'id': 2, 'op': 'recommend', 'recGen': 5},
        ]
        requests = chr(10).join(json.dumps(q) for q in request_rows) + chr(10)
        replies = []
        with mock.patch.object(server.sys, 'stdin', io.StringIO(requests)):
            with mock.patch.object(server, 'send', side_effect=replies.append):
                with mock.patch.object(server, 'recommend', side_effect=fake_recommend):
                    self.service.serve()
        self.assertTrue(started.is_set())
        self.assertEqual([reply['id'] for reply in replies], [0, 1, 2])
        self.assertEqual(replies[0]['result'], {'cancelled': False, 'id': 0})
        self.assertTrue(replies[1]['result']['cancelled'])
        self.assertEqual(replies[2]['result'], {'cancelled': False, 'id': 2})
        self.assertEqual(len(observed), 3)
        self.assertIsNone(observed[0][1])
        self.assertTrue(observed[1][1]())
        self.assertFalse(observed[2][1]())


if __name__ == '__main__':
    unittest.main()
