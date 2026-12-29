"""Bounded native stretch workers. One request per child and shared float32 buffer."""
from concurrent.futures import CancelledError
import json
from multiprocessing.shared_memory import SharedMemory
import os
import queue
import subprocess
import sys
import threading
import time

import numpy as np
from python_stretch import Signalsmith


_START_TIMEOUT = 10.
_RENDER_TIMEOUT = 30.


def process(audio, wanted, drums, pitch):
    # This binding holds CPython's GIL through the complete native call. Keep
    # the algorithm and seed identical in the worker and the local fallback.
    dsp = Signalsmith.Stretch(42)
    if drums:
        dsp.configure(audio.shape[0], 2048, 384)
    else:
        dsp.preset(audio.shape[0], 44100)
    if pitch:
        dsp.setTransposeSemitones(pitch)
    dsp.timeFactor = audio.shape[1] / wanted
    result = dsp.process(np.ascontiguousarray(audio))
    if result.shape[1] < wanted:
        result = np.pad(result, ((0, 0), (0, wanted - result.shape[1])))
    return result[:, :wanted]


def _view(shm, channels, frames):
    return np.ndarray((channels, frames), np.float32, buffer=shm.buf)


def worker():
    print('ready', flush=True)
    for line in sys.stdin.buffer:
        name, channels, frames, wanted, drums, pitch = json.loads(line)
        memory = SharedMemory(name, track=False)
        try:
            result = process(_view(memory, channels, frames), wanted, drums, pitch)
            _view(memory, channels, wanted)[:] = result
            del result
        finally:
            memory.close()
        print('ok', flush=True)


def _read(stream, replies):
    try:
        for line in stream:
            replies.put(line.strip())
    except (OSError, ValueError):
        pass
    finally:
        replies.put(None)


def _check(cancel):
    if cancel is not None and cancel.is_set():
        raise CancelledError


class _Worker:
    def __init__(self):
        self.proc = self.reader = None
        self.ready = False
        self.last_used = time.monotonic()

    def start(self):
        if self.proc is not None:
            if self.proc.poll() is None:
                return
            self.close()
        command = [sys.executable]
        if not getattr(sys, 'frozen', False):
            command += ['-B', os.path.abspath(__file__)]
        self.proc = subprocess.Popen(command + ['--stretch-worker'], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     creationflags=getattr(subprocess, 'DETACHED_PROCESS', 0))
        self.replies = queue.SimpleQueue()
        self.reader = threading.Thread(target=_read, args=(self.proc.stdout, self.replies),
                                       name='stretch-replies', daemon=True)
        self.reader.start()

    def close(self, abort=False):
        if self.proc is None:
            return
        proc, reader = self.proc, self.reader
        self.proc = self.reader = None
        self.ready = False
        try:
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=0 if abort else .4)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=2)
        finally:
            if reader is not None and reader.ident is not None:
                reader.join(timeout=1)
            proc.stdout.close()

    def await_token(self, expected, seconds, cancel=None):
        deadline = time.monotonic() + seconds
        while True:
            _check(cancel)
            left = max(0., deadline - time.monotonic())
            try:
                if self.replies.get(timeout=min(.025, left) if cancel is not None else left) != expected:
                    raise BrokenPipeError('变速进程意外退出，请重试')
                return
            except queue.Empty:
                if time.monotonic() >= deadline:
                    raise TimeoutError('音频变速超时，请重试') from None

    def prepare(self):
        self.start()
        if not self.ready:
            self.await_token(b'ready', _START_TIMEOUT)
            self.ready = True

    def run(self, memory, audio, wanted, drums, pitch, cancel):
        channels, frames = audio.shape
        _view(memory, channels, frames)[:] = audio
        _check(cancel)
        args = (memory.name, channels, frames, wanted, drums, pitch)
        try:
            self.proc.stdin.write((json.dumps(args) + '\n').encode('ascii'))
            self.proc.stdin.flush()
            # Reuse the process after short work. Long obsolete jobs can
            # occupy the whole pool for seconds, so interrupt those instead.
            # Every unconsumed reply retires its pipe with the process.
            interrupt = cancel if max(frames, wanted) >= 44100 * 16 else None
            self.await_token(b'ok', _RENDER_TIMEOUT, interrupt)
        except (OSError, ValueError, CancelledError):
            self.close(abort=True)
            raise
        _check(cancel)
        return _view(memory, channels, wanted).copy()


class Pool:
    """One pool per engine. The service drains its request threads before closing."""
    def __init__(self, size):
        if size < 1:
            raise ValueError('变速进程数至少为 1')
        self._idle = [_Worker() for _ in range(size)]
        self._changed = threading.Condition()
        self._closed = self._local = False

    def _start(self, item, wait):
        try:
            if wait:
                item.prepare()
            else:
                item.start()
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            # No sample has been sent. A machine that disallows subprocesses
            # can still use the same DSP locally. Never replay a native crash.
            self._local = True
            item.close(abort=True)

    def warm(self, count):
        with self._changed:
            for item in self._idle[::-1][:max(0, count)]:
                if self._local or self._closed:
                    break
                self._start(item, False)

    def trim(self, idle_seconds=90):
        cutoff = time.monotonic() - idle_seconds
        with self._changed:
            # The last item is reused first and stays ready for interactive play.
            items = [w for w in self._idle[:-1] if w.proc is not None and w.last_used <= cutoff]
            for item in items:
                self._idle.remove(item)
        try:
            for item in items:
                item.close()
        finally:
            with self._changed:
                if not self._closed:
                    self._idle[:0] = items
                    self._changed.notify_all()

    def close(self):
        with self._changed:
            self._closed = True
            items, self._idle = self._idle, []
            self._changed.notify_all()
        for item in items:
            item.close()

    def run(self, audio, wanted, drums, pitch, cancel=None):
        with self._changed:
            while not self._idle and not self._closed:
                _check(cancel)
                self._changed.wait(.025)
            if self._closed:
                raise RuntimeError('音频引擎已关闭')
            _check(cancel)
            # Prefer the warmest child for short transforms. A long one can
            # start in parallel without taking the last ready child away.
            large = max(wanted, audio.shape[1]) > 44100 // 2
            index = -2 if large and len(self._idle) >= 2 else -1
            item = self._idle.pop(index)
        try:
            _check(cancel)
            if not self._local:
                self._start(item, True)
            _check(cancel)
            if self._local:
                result = process(audio, wanted, drums, pitch)
                _check(cancel)
                return result
            size = max(wanted, audio.shape[1]) * audio.shape[0] * 4
            try:
                memory = SharedMemory(create=True, size=size, track=False)
            except OSError:
                result = process(audio, wanted, drums, pitch)
                _check(cancel)
                return result
            try:
                return item.run(memory, audio, wanted, drums, pitch, cancel)
            finally:
                memory.close()
                memory.unlink()
        finally:
            with self._changed:
                if not self._closed:
                    item.last_used = time.monotonic()
                    if item.proc is not None:
                        self._idle.append(item)
                    else:
                        self._idle.insert(0, item)
                    self._changed.notify()
                    item = None
            if item is not None:
                item.close()


if __name__ == '__main__' and sys.argv[1:] == ['--stretch-worker']:
    worker()
