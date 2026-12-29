"""Native worker lifecycle and output parity. All signals are local synthetic noise."""
from concurrent.futures import CancelledError, ThreadPoolExecutor
from pathlib import Path
import sys
import threading
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import dsp
import numpy as np


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.pool = dsp.Pool(2)
        self.addCleanup(self.pool.close)
        self.x = np.random.default_rng(52).normal(0, .05, (2, 12312)).astype(np.float32)
        self.args = self.x, 13879, False, 2

    def assert_local(self, *args):
        audio = args[0].copy()
        output = self.pool.run(*args)
        expected = dsp.process(*args)
        self.assertEqual(output.dtype, np.float32)
        np.testing.assert_array_equal(output, expected)
        np.testing.assert_array_equal(audio, args[0])

    def test_reuse_unchanged_stereo_and_mono_strided_inputs(self):
        with self.assertRaises(ValueError):
            dsp.Pool(0)
        self.pool.warm(2)
        procs = {w.proc for w in self.pool._idle}
        self.assertEqual(len(procs), 2)
        self.assertNotIn(None, procs)
        for x in [self.x, self.x[:1, ::2], self.x[:, ::-2]]:
            for n, drums, pitch in [(19731, False, 3), (5120, True, -4), (7727, False, 0)]:
                with self.subTest(channels=x.shape[0], wanted=n, pitch=pitch):
                    self.assert_local(x, n, drums, pitch)
        self.pool.warm(5)
        self.assertEqual({w.proc for w in self.pool._idle}, procs)
        self.pool.trim(0)
        self.assertEqual(sum(p.poll() is None for p in procs), 1)
        self.pool.close()
        self.pool.close()
        self.assertTrue(all(p.poll() is not None for p in procs))
        with self.assertRaises(RuntimeError):
            self.pool.run(*self.args)

    def test_launch_error_falls_back_before_any_processing(self):
        with mock.patch.object(dsp.subprocess, 'Popen', side_effect=PermissionError) as spawn:
            self.pool.warm(2)
            self.assert_local(*self.args)
            self.assert_local(*self.args)
            spawn.assert_called_once()
        self.assertTrue(self.pool._local)
        self.assertTrue(all(w.proc is None for w in self.pool._idle))

    def test_reader_start_failure_reaps_child(self):
        spawned = []
        popen = dsp.subprocess.Popen
        def record(*args, **kwargs):
            spawned.append(popen(*args, **kwargs))
            return spawned[-1]
        with mock.patch.object(dsp.subprocess, 'Popen', side_effect=record), \
                mock.patch.object(threading.Thread, 'start', side_effect=RuntimeError):
            self.assert_local(*self.args)
        self.assertEqual(len(spawned), 1)
        self.assertIsNotNone(spawned[0].poll())
        self.assertTrue(spawned[0].stdin.closed and spawned[0].stdout.closed)

    def test_failed_handshake_reaps_child_before_local_fallback(self):
        self.pool.warm(1)
        worker = self.pool._idle[-1]
        child = worker.proc
        with mock.patch.object(worker, 'await_token', side_effect=TimeoutError):
            self.assert_local(*self.args)
        self.assertIsNotNone(child.poll())
        self.assertTrue(self.pool._local)

    def test_mapping_error_is_local_to_one_request(self):
        with mock.patch.object(dsp, 'SharedMemory', side_effect=OSError):
            self.assert_local(*self.args)
        self.assertFalse(self.pool._local)
        self.assert_local(*self.args)
        self.assertTrue(self.pool._idle[-1].ready)

    def test_render_timeout_is_never_replayed_and_new_pipe_is_clean(self):
        worker = self.pool._idle[-2]
        worker.prepare()
        child = worker.proc
        with mock.patch.object(dsp, '_RENDER_TIMEOUT', 0), \
                mock.patch.object(dsp, 'process', side_effect=AssertionError('replayed')):
            with self.assertRaises(TimeoutError):
                self.pool.run(self.x, 441000, False, 4)
        self.assertIsNotNone(child.poll())
        self.assertFalse(self.pool._local)
        self.assert_local(*self.args)

    def test_exit_mid_render_then_idle_exit_are_recoverable(self):
        worker = self.pool._idle[-2]
        worker.prepare()
        child = worker.proc
        original = worker.await_token
        def terminate(*args):
            child.kill()
            child.wait(5)
            return original(*args)
        with mock.patch.object(worker, 'await_token', side_effect=terminate):
            with self.assertRaises(BrokenPipeError):
                self.pool.run(self.x, 441000, False, -4)
        self.assertFalse(self.pool._local)
        self.assert_local(*self.args)
        stale = self.pool._idle[-1].proc
        stale.kill()
        stale.wait(5)
        self.assert_local(*self.args)
        self.assertIsNot(stale, self.pool._idle[-1].proc)

    def test_cancellation_before_submit_and_after_short_reply(self):
        cancel = threading.Event()
        cancel.set()
        with self.assertRaises(CancelledError):
            self.pool.run(*self.args, cancel)
        self.assertTrue(all(w.proc is None for w in self.pool._idle))
        cancel.clear()
        worker = self.pool._idle[-1]
        worker.prepare()
        child = worker.proc
        original = worker.await_token
        def complete(*args):
            cancel.set()
            return original(*args)
        with mock.patch.object(worker, 'await_token', side_effect=complete):
            with self.assertRaises(CancelledError):
                self.pool.run(*self.args, cancel)
        self.assertIs(child, worker.proc)
        self.assert_local(*self.args)

    def test_cancel_after_long_write_discards_process_and_mapping(self):
        cancel = threading.Event()
        worker = self.pool._idle[-2]
        worker.prepare()
        child = worker.proc
        original = worker.await_token
        def abandon(*args):
            cancel.set()
            return original(*args)
        memories = []
        constructor = dsp.SharedMemory
        def remember(*args, **kwargs):
            mem = constructor(*args, **kwargs)
            memories.append(mem.name)
            return mem
        with mock.patch.object(worker, 'await_token', side_effect=abandon), \
                mock.patch.object(dsp, 'SharedMemory', side_effect=remember):
            with self.assertRaises(CancelledError):
                self.pool.run(self.x, 44100 * 16, True, 0, cancel)
        self.assertEqual(len(memories), 1)
        with self.assertRaises(FileNotFoundError):
            constructor(memories[0], track=False)
        self.assertIsNotNone(child.poll())
        self.assert_local(*self.args)

    def test_close_releases_waiter_and_busy_worker_reaps_on_return(self):
        pool = dsp.Pool(1)
        self.addCleanup(pool.close)
        worker = pool._idle[0]
        worker.prepare()
        child = worker.proc
        running, release = threading.Event(), threading.Event()
        original = worker.run
        def busy(*args):
            running.set()
            self.assertTrue(release.wait(5))
            return original(*args)
        with mock.patch.object(worker, 'run', side_effect=busy), ThreadPoolExecutor(3) as executor:
            first = executor.submit(pool.run, *self.args)
            try:
                self.assertTrue(running.wait(5))
                cancel = threading.Event()
                waiting = executor.submit(pool.run, *self.args, cancel)
                cancel.set()
                with self.assertRaises(CancelledError):
                    waiting.result(3)
                last = executor.submit(pool.run, *self.args)
                pool.trim(0)
                pool.close()
                with self.assertRaises(RuntimeError):
                    last.result(3)
                self.assertIsNone(child.poll())
            finally:
                release.set()
            np.testing.assert_array_equal(first.result(5), dsp.process(*self.args))
        self.assertIsNotNone(child.poll())
        self.assertFalse(pool._idle)


if __name__ == '__main__':
    unittest.main()
