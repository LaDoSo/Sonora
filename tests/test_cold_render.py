"""Preview cache consistency and cancellation at render queue boundaries."""
from concurrent.futures import ThreadPoolExecutor, wait
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import server  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


class ColdRenderTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.src = Path(tmp.name) / 'source.wav'
        self.write(11025)
        self.stamp = self.src.stat().st_mtime_ns
        self.q = dict(id=1, op='audio', path=str(self.src), bpm=120)
        self.wet = dict(self.q, fx={'delay': .2})
        with mock.patch.object(server, 'Catalog', return_value=mock.Mock(dir=self.src.parent)), \
             mock.patch.object(threading, 'Thread'):
            self.service = server.Service(self.src.parent)

    def write(self, frames):
        sf.write(self.src, np.zeros((frames, 2), np.float32), 44100, subtype='PCM_24')

    def test_edge_length_persists_through_cache_wet_and_independent_clips(self):
        q = dict(self.q, stretchBeats=1.25)
        original = self.service.audio(self.q)
        clip = self.service.audio(q)
        self.assertNotEqual(original['path'], clip['path'])
        self.assertEqual(clip['frames'], round(.625 * server.stretch.RATE))
        self.assertEqual(clip['path'], self.service.audio(q)['path'])
        wet = self.service.audio(dict(self.wet, stretchBeats=1.25))
        self.assertEqual(wet['beats'], 1.25)
        self.assertGreater(wet['frames'], clip['frames'])
        paths = self.service.clips(dict(bpm=120, tracks=[q, dict(q, kind='loop', source=100, stretchBeats=2)]))['paths']
        self.assertEqual([sf.info(p).frames for p in paths], [clip['frames'], server.stretch.RATE])
        for invalid in (-1, 0, float('nan'), 65):
            with self.assertRaises(ValueError):
                self.service.audio(dict(q, stretchBeats=invalid))

    def touch(self, stamp):
        os.utime(self.src, ns=(stamp, stamp))

    def test_source_replaced_before_decode_does_not_poison_original_key(self):
        load = server.stretch._load

        def replace(*args, **kwargs):
            self.write(22050)
            self.touch(self.stamp)  # Size alone changed.
            return load(*args, **kwargs)

        with mock.patch.object(server.stretch, '_load', side_effect=replace):
            reply = self.service.response(self.q)
        self.assertFalse(reply['ok'])
        self.assertIn('重试', reply['error'])
        self.assertEqual(sf.info(self.src).frames, 22050)
        self.assertEqual(list(self.service.cache.iterdir()), [])
        self.assertEqual(self.service.cache_writes, 0)
        self.write(11025)
        self.touch(self.stamp)
        self.assertEqual(self.service.audio(self.q)['frames'], 11025)

    def test_hot_revision_change_preserves_valid_previous_preview(self):
        q = dict(self.q, preview=True)
        hot = self.service.audio(q)
        check = self.service.cache_info

        def change(*args):
            data = check(*args)
            self.touch(self.stamp + 2_000_000_000)  # Only the timestamp changed.
            return data

        with mock.patch.object(self.service, 'cache_info', side_effect=change):
            reply = self.service.response(q, cache_only=True)
        self.assertFalse(reply['ok'])
        self.assertIn('重试', reply['error'])
        self.touch(self.stamp)
        self.assertEqual(self.service.audio(q, cache_only=True), hot)
        self.assertEqual(self.service.cache_writes, 1)

    def test_deleted_source_discards_new_fx_wav_and_orphaned_sidecar_only(self):
        dry = self.service.audio(self.q)
        path = Path(self.service.audio(self.wet)['path'])
        path.unlink()
        apply = server.stretch.apply_fx

        def remove(*args):
            data = apply(*args)
            self.src.unlink()
            return data

        with mock.patch.object(server.stretch, 'apply_fx', side_effect=remove):
            reply = self.service.response(self.wet)
        self.assertFalse(reply['ok'])
        self.assertIn('不存在', reply['error'])
        self.assertFalse(path.exists())
        self.assertFalse(path.with_suffix('.json').exists())
        self.assertIsNotNone(self.service.cache_info(Path(dry['path'])))
        self.assertEqual(self.service.cache_writes, 2)

    def test_complete_fx_hit_skips_evicted_or_locked_dry_cache(self):
        dry = Path(self.service.audio(self.q)['path'])
        hot = self.service.audio(self.wet)
        with self.service.cache_lock(dry.stem):
            self.assertEqual(self.service.audio(self.wet, cache_only=True), hot)
        dry.unlink()
        dry.with_suffix('.json').unlink()
        with mock.patch.object(server.stretch, '_load', wraps=server.stretch._load) as decode:
            self.assertEqual(self.service.audio(self.wet, cache_only=True), hot)
            self.assertEqual(self.service.audio(self.wet), hot)
            decode.assert_not_called()
        self.assertEqual(self.service.cache_writes, 2)

    def test_concurrent_fx_misses_share_one_dry_and_one_render_per_effect(self):
        other = dict(self.wet, fx={'delay': .4})
        with mock.patch.object(server.stretch, 'render', wraps=server.stretch.render) as dry, \
             mock.patch.object(server.stretch, 'apply_fx', wraps=server.stretch.apply_fx) as fx, \
             ThreadPoolExecutor(4) as pool:
            jobs = [pool.submit(self.service.audio, q) for q in (self.wet, other) * 2]
            a, b, c, d = [job.result(timeout=5) for job in jobs]
        self.assertEqual((a, b), (c, d))
        self.assertNotEqual(a['path'], b['path'])
        self.assertEqual(a['beats'], self.service.audio(self.q)['beats'])
        dry.assert_called_once()
        self.assertEqual(fx.call_count, 2)

    def test_superseded_mix_waiting_for_slot_yields_same_key_to_current_request(self):
        waiting = threading.Event()

        class Slots(threading.BoundedSemaphore):
            def acquire(self, *args, **kwargs):
                waiting.set()
                return super().acquire(*args, **kwargs)

            __enter__ = acquire

        slots = Slots(1)
        with mock.patch.object(server.stretch, '_SLOTS', slots), \
             mock.patch.object(server.stretch, '_load', wraps=server.stretch._load) as decode, \
             ThreadPoolExecutor(2) as pool:
            with slots:
                waiting.clear()
                old = pool.submit(self.service.audio, dict(self.q, mixGen=1))
                self.assertTrue(waiting.wait(5))
                with self.service.gen_lock:
                    self.service.mix_gen = 2
                new = pool.submit(self.service.audio, dict(self.q, mixGen=2))
            self.assertEqual(old.result(timeout=5), {'cancelled': True})
            self.assertEqual(new.result(timeout=5)['frames'], 11025)
            decode.assert_called_once()
        self.assertEqual(self.service.cache_writes, 1)

    def test_superseded_mix_releases_worker_while_key_is_still_locked(self):
        hot = self.service.audio(self.q)
        key = Path(hot['path']).stem
        lock = self.service.cache_lock(key)
        waiting = threading.Event()

        def observe(code):
            self.assertEqual(code, key)
            waiting.set()
            return lock

        with mock.patch.object(self.service, 'cache_lock', side_effect=observe), ThreadPoolExecutor(1) as pool:
            with lock:
                old = pool.submit(self.service.audio, dict(self.q, mixGen=1))
                self.assertTrue(waiting.wait(5))
                with self.service.gen_lock:
                    self.service.mix_gen = 2
                self.assertIn(old, wait([old], timeout=2).done)
            self.assertEqual(old.result(timeout=5), {'cancelled': True})
        self.assertEqual(self.service.audio(self.q), hot)


if __name__ == '__main__':
    unittest.main()
