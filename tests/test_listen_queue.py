"""Exercise the stdio dispatcher with deterministic barriers, without a live catalog."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import gc
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest import mock
import weakref

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import server  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


class ListenQueueTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.src = Path(tmp.name) / 'source.wav'
        sf.write(self.src, np.zeros((1024, 2), np.float32), 44100, subtype='PCM_24')
        # Exercise the production constructor and cache locks. Only the catalog
        # and its background scanner are replaced, before any RPC workers start.
        catalog = mock.Mock(dir=self.src.parent, stop=threading.Event(), db=None)
        with mock.patch.object(server, 'Catalog', return_value=catalog), mock.patch.object(threading, 'Thread'):
            self.service = server.Service(self.src.parent)
        self.service.wake.clear()
        self.release = threading.Event()
        self.changed = threading.Condition()
        self.replies = defaultdict(list)

    def audio(self, i, bpm=120, **extra):
        return dict(id=i, op='audio', path=str(self.src), bpm=bpm, **extra)

    def listen(self, i, bpm):
        return self.audio(i, bpm, listenGen=i)

    def reply(self, i):
        with self.changed:
            self.assertTrue(self.changed.wait_for(lambda: i in self.replies, timeout=5), i)
            return self.replies[i][0]

    def serve(self, requests):
        ids = []

        def lines():
            try:
                for q in requests():
                    ids.append(q['id'])
                    yield json.dumps(q) + '\n'
            finally:
                self.release.set()

        def send(reply):
            with self.changed:
                self.replies[reply['id']].append(reply)
                self.changed.notify_all()

        with mock.patch.object(server.sys, 'stdin', lines()), mock.patch.object(server, 'send', send):
            self.service.serve()
        self.assertCountEqual(ids, [i for i, replies in self.replies.items() for _ in replies])
        self.assertTrue(self.service.catalog.stop.is_set())
        self.assertTrue(self.service.wake.is_set())
        self.service.thread.join.assert_called_once()
        self.assertFalse(any(t.name.startswith('listen-') for t in threading.enumerate()))

    def test_cached_probe_ignores_a_collision_in_the_old_41_buckets(self):
        # At most 42 distinct entries guarantee a collision for any hash seed.
        buckets = {}
        for bpm in range(120, 162):
            q = self.audio(0, bpm)
            hot = self.service.audio(q)
            code = Path(hot['path']).stem
            bucket = hash(code) % 41
            if bucket in buckets:
                break
            buckets[bucket] = code
        self.assertNotEqual(code, buckets[bucket])
        with self.service.cache_lock(buckets[bucket]):
            self.assertEqual(self.service.audio(q, cache_only=True), hot)
        with self.service.cache_lock(code):
            self.assertIsNone(self.service.audio(q, cache_only=True))

    def test_listen_shares_an_inflight_render_of_the_same_file(self):
        started, waiting = threading.Event(), threading.Event()
        original = server.stretch.render
        lookup = self.service.cache_lock

        def render(*args):
            started.set()
            if not self.release.wait(8):
                raise TimeoutError()
            return original(*args)

        def observe(code):
            lock = lookup(code)
            if threading.current_thread().name == 'listen-work':
                waiting.set()
            return lock

        def requests():
            yield self.audio(1)
            self.assertTrue(started.wait(5))
            yield self.listen(2, 120)
            self.assertTrue(waiting.wait(5))
            self.release.set()
            self.assertEqual(self.reply(1)['result']['path'], self.reply(2)['result']['path'])

        with mock.patch.object(server.stretch, 'render', side_effect=render) as rendering, \
             mock.patch.object(self.service, 'cache_lock', side_effect=observe):
            self.serve(requests)
        rendering.assert_called_once()

    def test_unused_cache_locks_are_reclaimed(self):
        refs = [weakref.ref(self.service.cache_lock(str(i))) for i in range(512)]
        gc.collect()
        self.assertTrue(all(ref() is None for ref in refs))

    def test_cancelled_auditions_leave_busy_slots_without_decoding(self):
        self.service.audio(self.audio(0))  # Precache the dry input to reach apply_fx.
        waiting = threading.Event()

        class Slots(threading.BoundedSemaphore):
            def acquire(self, *args, **kwargs):
                waiting.set()
                return super().acquire(*args, **kwargs)

            __enter__ = acquire

        slots = Slots(1)
        requests = (self.listen(1, 130), self.audio(2, preview=True), self.audio(3, fx={'delay': .2}))
        with mock.patch.object(server.stretch, '_SLOTS', slots), \
             mock.patch.object(server.stretch, '_load', wraps=server.stretch._load) as decode, \
             ThreadPoolExecutor(1) as pool:
            for q in requests:
                with self.subTest(q=q), slots:
                    waiting.clear()
                    cancelled = threading.Event()
                    job = pool.submit(self.service.audio, q, cancelled=cancelled)
                    self.assertTrue(waiting.wait(5))
                    cancelled.set()
                    self.assertEqual(job.result(timeout=1), {'cancelled': True})
            decode.assert_not_called()
        self.assertEqual(self.service.cache_writes, 1)
        self.assertEqual(len(list(self.service.cache.iterdir())), 2)

    def test_cancel_at_slot_grant_preserves_a_claimed_waiter(self):
        granted, waiting = threading.Event(), threading.Event()
        release = self.release

        class Slots(threading.BoundedSemaphore):
            def acquire(self, *args, **kwargs):
                if granted.is_set():
                    waiting.set()
                acquired = super().acquire(*args, **kwargs)
                if acquired and not granted.is_set():
                    granted.set()
                    release.wait(8)
                return acquired

            __enter__ = acquire

        def requests():
            yield self.listen(1, 130)
            self.assertTrue(granted.wait(5))
            yield self.listen(2, 131)
            self.assertTrue(waiting.wait(5))
            yield dict(id=20, op='claimListen', listenGen=2)
            self.assertTrue(self.reply(20)['result']['claimed'])
            yield self.listen(3, 132)
            self.assertEqual(self.reply(1)['result'], {'cancelled': True})

        slots = Slots(1)
        with mock.patch.object(server.stretch, '_SLOTS', slots), \
             mock.patch.object(server.stretch, '_load', wraps=server.stretch._load) as decode:
            self.serve(requests)
            self.assertEqual(decode.call_count, 2)
        self.assertTrue(slots.acquire(blocking=False))
        self.assertEqual(self.service.cache_writes, 2)
        for i in (2, 3):
            self.assertIsNotNone(self.service.cache_info(Path(self.reply(i)['result']['path'])))

    def test_cached_selection_bypasses_busy_workers_and_stale_renders_reply_once(self):
        hot = self.service.audio(self.audio(0))
        started = {1: threading.Event(), 2: threading.Event()}
        original = server.stretch._load

        def load(*args, **kwargs):
            # Both workers have obtained a slot and are already decoding.
            job = decoding.call_count
            started[job].set()
            if not self.release.wait(8):
                raise TimeoutError()
            if job == 2:
                raise ValueError('late error')
            return original(*args, **kwargs)

        def requests():
            for i in (1, 2):
                yield self.listen(i, 129 + i)
                self.assertTrue(started[i].wait(5))
            for i in range(3, 60):
                yield self.listen(i, 129 + i)
            yield self.listen(60, 120)
            self.assertEqual(self.reply(60)['result']['path'], hot['path'])
            for i in range(1, 60):
                self.assertEqual(self.reply(i)['result'], {'cancelled': True})

        with mock.patch.object(server.stretch, '_load', side_effect=load) as decoding:
            self.serve(requests)
            # A render which already started may finish, with a reusable WAV and sidecar.
            result = self.service.audio(self.audio(61, 130))
            self.assertIsNotNone(self.service.cache_info(Path(result['path'])))
            self.assertEqual(decoding.call_count, 2)

    def test_only_latest_pending_inspect_runs_and_same_generation_audio_follows(self):
        started = {i: threading.Event() for i in (1, 2)}

        def inspect(i):
            if i in started:
                started[i].set()
                self.release.wait(8)
            return {'clip': i}

        def requests():
            for i in range(1, 30):
                yield dict(id=i, op='inspect', clip=i, listenGen=i)
                if i in started:
                    self.assertTrue(started[i].wait(5))
            yield dict(id=30, op='cancelListen', listenGen=28)
            self.assertFalse(self.reply(30)['result']['cancelled'])
            self.release.set()
            self.assertEqual(self.reply(29)['result'], {'clip': 29})
            yield self.audio(31, listenGen=29, preview=True)

        self.service.catalog.inspect.side_effect = inspect
        self.serve(requests)
        self.assertEqual(self.service.catalog.inspect.call_args_list, [mock.call(i) for i in (1, 2, 29)])
        self.assertIn('path', self.reply(31)['result'])
        self.assertFalse(self.reply(31)['result']['truncated'])

    def test_cancel_running_and_pending_without_disturbing_legacy_mix_or_export(self):
        started = {i: threading.Event() for i in (1, 2)}

        def inspect(i):
            if i in started:
                started[i].set()
                self.release.wait(8)
            return {'clip': i}

        def requests():
            for i in (1, 2, 3):
                yield dict(id=i, op='inspect', clip=i, listenGen=i)
                if i in started:
                    self.assertTrue(started[i].wait(5))
                if i != 2:
                    yield dict(id=i+10, op='cancelListen', listenGen=i)
                    self.assertTrue(self.reply(i+10)['result']['cancelled'])
                    self.assertEqual(self.reply(i)['result'], {'cancelled': True})
            yield self.audio(20)
            yield self.audio(21, mixGen=7)
            self.assertIn('path', self.reply(21)['result'])
            yield self.audio(22, mixGen=6)
            yield dict(id=23, op='inspect', clip=23)
            for i, op in enumerate(('clips', 'headroom', 'export'), 24):
                yield dict(id=i, op=op)
                self.assertEqual(self.reply(i)['result'], op)
            self.assertIn('path', self.reply(20)['result'])
            self.assertTrue(self.reply(22)['result']['cancelled'])
            self.assertEqual(self.reply(23)['result'], {'clip': 23})

        self.service.catalog.inspect.side_effect = inspect
        for op in ('clips', 'headroom', 'export'):
            setattr(self.service, op, mock.Mock(return_value=op))
        self.serve(requests)
        self.assertEqual(self.service.catalog.inspect.call_args_list, [mock.call(i) for i in (1, 2, 23)])

    def test_error_and_eof_drain(self):
        def requests():
            yield dict(self.listen(1, 120), path=str(self.src.with_name('missing.wav')))
            self.assertFalse(self.reply(1)['ok'])
            self.assertIn('不存在', self.reply(1)['error'])
            yield self.listen(2, 125)

        self.serve(requests)
        self.assertIn('path', self.reply(2)['result'])

    def test_claimed_running_and_queued_auditions_keep_the_original_reply(self):
        hot = self.service.audio(self.audio(0))
        started = {130: threading.Event(), 131: threading.Event()}
        original = server.stretch.render

        def render(src, dst, source, bpm, kind, pitch):
            if bpm in started:
                started[bpm].set()
                self.release.wait(8)
            return original(src, dst, source, bpm, kind, pitch)

        def requests():
            for i, bpm in enumerate((130, 131, 132), 1):
                yield self.listen(i, bpm)
                if bpm in started:
                    self.assertTrue(started[bpm].wait(5))
                yield dict(id=i+10, op='claimListen', listenGen=i)
                self.assertTrue(self.reply(i+10)['result']['claimed'])
            # A third audition waiting behind both in-flight renders moves
            # to the regular audio pool when the user adds it as a track.
            self.assertIn('path', self.reply(3)['result'])
            yield dict(id=20, op='cancelListen', listenGen=2)
            self.assertFalse(self.reply(20)['result']['cancelled'])
            yield self.listen(4, 120)
            self.assertEqual(self.reply(4)['result']['path'], hot['path'])

        with mock.patch.object(server.stretch, 'render', side_effect=render) as rendering:
            self.serve(requests)
        self.assertEqual(rendering.call_count, 3)
        for i in (1, 2, 3):
            self.assertIsNotNone(self.service.cache_info(Path(self.reply(i)['result']['path'])))

    def test_claim_during_cache_read_and_stale_claim(self):
        hot = self.service.audio(self.audio(0))
        started = threading.Event()
        original = self.service.cache_info

        def check(*args):
            if not started.is_set():
                started.set()
                self.release.wait(8)
            return original(*args)

        def requests():
            yield self.listen(1, 120)
            self.assertTrue(started.wait(5))
            yield dict(id=2, op='claimListen', listenGen=9)
            self.assertFalse(self.reply(2)['result']['claimed'])
            yield dict(id=3, op='claimListen', listenGen=1)
            self.assertTrue(self.reply(3)['result']['claimed'])
            yield self.listen(4, 120)

        with mock.patch.object(self.service, 'cache_info', side_effect=check):
            self.serve(requests)
        self.assertEqual(self.reply(1)['result']['path'], hot['path'])
        self.assertEqual(self.reply(4)['result']['path'], hot['path'])
        self.assertEqual(self.service.cache_writes, 1)


if __name__ == '__main__':
    unittest.main()
