"""Verify responsiveness by holding lower-priority work, without timing assertions."""
from concurrent.futures import CancelledError
from pathlib import Path
import sys
import threading
import unittest
from unittest import mock

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_listen_queue as fixture

server = fixture.server
stretch = server.stretch


class PriorityTests(unittest.TestCase):
    setUp = fixture.ListenQueueTests.setUp
    audio = fixture.ListenQueueTests.audio
    listen = fixture.ListenQueueTests.listen
    reply = fixture.ListenQueueTests.reply
    serve = fixture.ListenQueueTests.serve

    def write(self, frames=1000, channels=2, rate=44100, fmt='WAV', subtype='PCM_16'):
        samples = np.random.default_rng(201).uniform(-.6, .6, (frames, channels)).astype('f')
        samples[0, 0] = .998
        sf.write(self.src, samples, rate, format=fmt, subtype=subtype)

    def quick(self, bpm=120, preview=False, source=None, kind='shot', pitch=0):
        return stretch.quick_clip(self.src, self.src.with_name('fast.wav'), bpm, preview, source, kind, pitch)

    def test_short_outputs_and_metadata_match_standard_decoder(self):
        other = self.src.with_name('normal.wav')
        with stretch.isolated_dsp(size=1, warm=0):
            for n, channels, rate, fmt, subtype in (
                (15000, 1, 44100, 'WAV', 'PCM_16'), (24020, 2, 48000, 'WAV', 'PCM_24'),
                (7800, 2, 44100, 'WAVEX', 'PCM_32'), (33030, 1, 48000, 'WAV', 'FLOAT'),
                (88200, 2, 44100, 'WAV', 'PCM_24')):
                self.write(n, channels, rate, fmt, subtype)
                for preview, source, kind, pitch in ((True, None, 'shot', 0), (True, None, 'shot', -2),
                                                       (False, None, 'loop', 0), (False, 120, 'loop', 3),
                                                       (False, 120, 'shot', 0), (False, 90, 'loop', 0)):
                    with self.subTest(n=n, preview=preview, source=source, kind=kind, pitch=pitch):
                        result = self.quick(144, preview, source, kind, pitch)
                        expected = (stretch.preview(self.src, other, 30, pitch) if preview else
                                    stretch.render(self.src, other, source, 144, kind, pitch))
                        self.assertEqual(result, expected)
                        self.assertEqual(self.src.with_name('fast.wav').read_bytes(), other.read_bytes())

    def test_fallback_before_decode_for_long_or_unusual_material(self):
        self.assertIsNone(self.quick())
        with mock.patch.object(stretch, 'isolated', return_value=True), \
                mock.patch.object(stretch, '_decode') as decode:
            for spec in ((88201,), (96001, 2, 48000), (16, 1, 32000), (1024, 3),
                         (120, 2, 44100, 'WAV', 'DOUBLE'), (256, 1, 44100, 'FLAC')):
                self.write(*spec)
                self.assertIsNone(self.quick())
            self.write(88200)
            self.assertIsNone(self.quick(60, False, 120, 'loop'))
            self.src.write_bytes(b'broken')
            self.assertIsNone(self.quick())
            decode.assert_not_called()
            self.assertFalse(self.src.with_name('fast.wav').exists())

    @mock.patch.object(stretch, 'isolated', return_value=True)
    def test_quick_path_keeps_validation(self, _):
        for spec in (dict(bpm=0), dict(bpm=401), dict(bpm='unknown'), dict(kind='noise'),
                     dict(source=-1, kind='loop'), dict(pitch=True), dict(pitch=-13)):
            with self.subTest(spec=spec), self.assertRaises(ValueError):
                self.quick(**spec)
        with self.assertRaises(ValueError):
            stretch.quick_clip(self.src, self.src, 120, False, None, 'shot', 0)
        sf.write(self.src, np.array([np.nan], 'f'), 44100, subtype='FLOAT')
        with self.assertRaises(ValueError):
            self.quick()
        self.assertFalse(self.src.with_name('fast.wav').exists())

    @mock.patch.object(stretch, 'isolated', return_value=True)
    def test_cancelled_quick_never_publishes_or_crosses_requests(self, _):
        cancelled = threading.Event()
        decode = stretch._decode
        def stop(*args):
            cancelled.set()
            return decode(*args)
        for pitch in (0, 1):
            cancelled.clear()
            with mock.patch.object(stretch, '_decode', side_effect=stop):
                result = self.service.audio(self.audio(1, pitch=pitch), cancelled=cancelled,
                                            cache_only=server._SHORT_PROBE)
                self.assertEqual(result, {'cancelled': True})
            self.assertIsNone(stretch.render_cancelled.get())
            self.assertEqual(list(self.service.cache.glob('*')), [])
        self.assertIn('path', self.service.audio(self.audio(2), cache_only=server._SHORT_PROBE))

    def test_long_decode_stops_at_block_boundary(self):
        self.write(145000, 2, 48000)
        cancelled = threading.Event()
        read = sf.SoundFile.read
        def stop(stream, *args, **kwargs):
            cancelled.set()
            return read(stream, *args, **kwargs)
        token = stretch.render_cancelled.set(cancelled)
        try:
            with mock.patch.object(sf.SoundFile, 'read', autospec=True, side_effect=stop) as reader:
                with self.assertRaises(CancelledError):
                    stretch.preview(self.src, self.src.with_name('normal.wav'))
                reader.assert_called_once()
        finally:
            stretch.render_cancelled.reset(token)
        self.assertFalse(self.src.with_name('normal.wav').exists())

    @mock.patch.object(stretch, 'isolated', return_value=True)
    def test_source_swapped_after_short_read_does_not_keep_old_sidecar(self, _):
        save = stretch._save
        def change(*args, **kwargs):
            info = save(*args, **kwargs)
            self.write(4200)
            return info
        with mock.patch.object(stretch, '_save', side_effect=change):
            with self.assertRaisesRegex(ValueError, '变动'):
                self.service.audio(self.audio(1), cache_only=server._SHORT_PROBE)
        self.assertEqual(list(self.service.cache.glob('*')), [])
        self.assertEqual(self.service.audio(self.audio(2), cache_only=server._SHORT_PROBE)['frames'], 4200)

    def test_contending_hot_reads_have_a_bounded_retry_only_in_pipeline(self):
        q = self.audio(1)
        hit = self.service.audio(q)
        for probe in (True, server._HOT_PROBE, server._SHORT_PROBE):
            lock = mock.Mock()
            lock.acquire.side_effect = [False, True]
            with mock.patch.object(self.service, 'cache_lock', return_value=lock):
                result = self.service.audio(q, cache_only=probe)
            if probe is True:
                self.assertIsNone(result)
                lock.acquire.assert_called_once_with(blocking=False)
                lock.release.assert_not_called()
            else:
                self.assertEqual(result, hit)
                self.assertEqual(lock.acquire.call_args_list[0], mock.call(blocking=False))
                self.assertTrue(0 < lock.acquire.call_args.kwargs['timeout'] <= .01)
                lock.release.assert_called_once()
        lock = mock.Mock()
        lock.acquire.return_value = False
        with mock.patch.object(self.service, 'cache_lock', return_value=lock):
            self.assertIsNone(self.service.audio(self.audio(2, 66), cache_only=server._HOT_PROBE))
        lock.acquire.assert_called_once_with(blocking=False)

    @mock.patch.object(stretch, 'isolated', return_value=True)
    def test_busy_batch_full_and_short_slots_do_not_block_clicks_or_cache(self, _):
        batch = threading.Barrier(3)
        heavy = threading.Barrier(stretch.RENDER_WORKERS + 1)
        quick, render = stretch.quick_clip, stretch.render
        def short(src, out, bpm, *args):
            if bpm >= 200:
                return None
            if bpm in (91, 92):
                batch.wait(5)
                if not self.release.wait(10):
                    raise TimeoutError()
            return quick(src, out, bpm, *args)
        def full(src, out, source, bpm, *args):
            if bpm >= 200:
                heavy.wait(5)
                if not self.release.wait(10):
                    raise TimeoutError()
            return render(src, out, source, bpm, *args)
        cached = self.service.audio(self.audio(0))
        def requests():
            for i in range(stretch.RENDER_WORKERS):
                yield self.audio(i+1, 200+i)
            heavy.wait(5)
            for bpm in (91, 92, 93, 94):
                yield self.audio(bpm, bpm)
            batch.wait(5)
            yield self.audio(11, 120)
            yield self.audio(12, 123, interactive=True)
            yield self.listen(13, 125)
            self.assertEqual(self.reply(11)['result'], cached)
            for i in (12, 13):
                self.assertIn('path', self.reply(i)['result'])
            self.assertFalse(self.release.is_set())
            self.assertTrue(set(self.replies).isdisjoint({1, 91, 92, 93, 94}))
            self.release.set()
        with mock.patch.object(stretch, 'quick_clip', side_effect=short), \
                mock.patch.object(stretch, 'render', side_effect=full):
            self.serve(requests)
        self.assertTrue(all(a[0]['ok'] for a in self.replies.values()))

    @mock.patch.object(stretch, 'isolated', return_value=True)
    def test_claim_while_short_stage_running_finishes_with_original_rpc_id(self, _):
        for miss in (False, True):
            with self.subTest(miss=miss):
                self.setUp()
                started = threading.Event()
                quick = stretch.quick_clip
                def short(src, out, bpm, *args):
                    if bpm == 121:
                        started.set()
                        if not self.release.wait(10):
                            raise TimeoutError()
                        if miss:
                            return None
                    return quick(src, out, bpm, *args)
                def requests():
                    yield self.listen(1, 121)
                    self.assertTrue(started.wait(5))
                    yield dict(op='claimListen', id=2, listenGen=1)
                    self.assertTrue(self.reply(2)['result']['claimed'])
                    yield self.listen(3, 120)
                    yield dict(op='cancelListen', id=4, listenGen=1)
                    self.assertFalse(self.reply(4)['result']['cancelled'])
                    # EOF drains the claimed request, fallback (if any) and new listen.
                with mock.patch.object(stretch, 'quick_clip', side_effect=short):
                    self.serve(requests)
                self.assertIn('path', self.reply(1)['result'])
                self.assertIn('path', self.reply(3)['result'])
                self.assertNotEqual(self.reply(1)['result']['path'], self.reply(3)['result']['path'])

    @mock.patch.object(stretch, 'isolated', return_value=True)
    def test_stale_edits_cancel_before_short_decode_and_eof_drains_failures(self, _):
        started = threading.Event()
        quick = stretch.quick_clip
        def short(src, out, bpm, *args):
            if bpm == 111:
                started.set()
                if not self.release.wait(10):
                    raise TimeoutError()
            return quick(src, out, bpm, *args)
        def requests():
            yield self.audio(1, 111, mixGen=1, interactive=True)
            self.assertTrue(started.wait(5))
            yield self.audio(2, 123, mixGen=1, interactive=True)
            yield self.audio(3, 91, mixGen=2, interactive=True)
            yield self.audio(4, 888, interactive=True)
        with mock.patch.object(stretch, 'quick_clip', side_effect=short):
            self.serve(requests)
        for i in (1, 2):
            self.assertEqual(self.reply(i)['result'], {'cancelled': True})
        self.assertIn('path', self.reply(3)['result'])
        self.assertFalse(self.reply(4)['ok'])
        self.assertIn('BPM', self.reply(4)['error'])


if __name__ == '__main__':
    unittest.main()
