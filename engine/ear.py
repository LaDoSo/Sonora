"""Bounded, beat-aligned measurements for shortlisting local audio clips."""
from __future__ import annotations

from functools import lru_cache
import math
import os
import stat
from typing import NamedTuple

import numpy as np

from safeaudio import open_read


class Fingerprint(NamedTuple):
    """Four cells per source beat. Cached arrays are read-only float32."""
    onsets: np.ndarray    # attack strength near each grid point
    kicks: np.ndarray     # low-frequency attack strength, not a drum classifier
    power: np.ndarray     # five band amplitudes, normalised across the whole clip
    chroma: np.ndarray    # C through B, L1 normalised where pitch evidence exists
    tonal: np.ndarray     # confidence in that evidence, not a key signature


_MAX_SECONDS = 8.0
_MAX_SAMPLES = 4_000_000  # across all decoded channels


def listen(path, bpm, beats=16, pitch=0) -> Fingerprint | None:
    """Measure bands at playback pitch, retaining source BPM and unshifted chroma."""
    try:
        if type(pitch) is not int or not -12 <= pitch <= 12:
            return None
        bpm, beats = float(bpm), float(beats)
        if not 1 <= bpm <= 1200 or not math.isfinite(beats) or beats <= 0:
            return None
        path = os.path.abspath(os.fspath(path))
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode) or not info.st_size:
            return None
        return _cached(path, info.st_mtime_ns, info.st_size, bpm, min(16., beats), _MAX_SECONDS, pitch)
    except (OSError, ValueError, TypeError, RuntimeError, ArithmeticError):
        # Do not cache transient failures such as a file being moved mid-read.
        return None


@lru_cache(maxsize=768)
def _cached(path, mtime_ns, size, bpm, beats, max_seconds, pitch=0):
    # safeaudio can prebuffer MP3s internally. Our own input and FFTs always
    # use only this prefix, irrespective of the duration in the file header.
    with open_read(path) as stream:
        rate, channels = stream.samplerate, stream.channels
        if not 4000 <= rate <= 384000 or not 1 <= channels <= 128:
            return None
        count = min(round(rate * min(max_seconds, beats * 60 / bpm)), _MAX_SAMPLES // channels)
        pcm = stream.read(count, dtype='float32', always_2d=True)
    if not len(pcm) or not np.isfinite(pcm).all():
        return None
    peak = max(abs(float(pcm.min())), abs(float(pcm.max())))
    if peak > 1:
        pcm /= peak
    if channels == 1:
        mono = pcm[:, 0]
    elif channels == 2:
        # Preserve panned notes, falling back to a real channel for inverted stereo.
        mono = pcm[:, 0] + pcm[:, 1]
        if np.abs(mono).max() < min(peak, 1) * .25:
            mono = pcm[:, 0]
    else:
        mono = pcm[:, np.abs(pcm).max(axis=0).argmax()]
    step = rate * 15 / bpm
    # Tolerate half a sample of rounding at an exact bar boundary. Keep a
    # partial final cell, never extend a short clip by repeating it.
    cells = max(1, min(math.ceil(4 * beats), math.ceil((len(mono) - .5) / step)))
    shape = Fingerprint(*(np.zeros(s, np.float32) for s in
                          (cells, cells, (cells, 5), (cells, 12), cells)))
    if peak >= 1e-6:
        stride = max(1, rate // 40000)
        x = _average(mono, stride)
        _rhythm(x, rate / stride, step / stride, shape, pitch)
        _pitch(x, rate / stride, step / stride, shape)
    for a in shape:
        a.setflags(write=False)
    return shape


def _average(x, stride):
    """Box filter before decimation. Sum strided views without a large index array."""
    if stride == 1 or len(x) < stride:
        return x
    end = len(x) // stride * stride
    result = x[:end:stride].copy()
    for i in range(1, stride):
        result += x[i:end:stride]
    result /= stride
    return result


@lru_cache(maxsize=48)
def _window(size):
    return np.hanning(size).astype(np.float32)


def _rhythm(x, rate, step, fp, pitch=0):
    # Overlapping short frames keep even the first attack observable. Positive
    # changes in each band can expose a quiet hit over a sustained bass note.
    n = 1 << round(math.log2(min(.044 * rate, step)))
    hop = n // 2
    # Pitching up narrows the source interval below 100 Hz. Aim for four
    # bins in that band when the grid permits, keeping the same onset hop.
    shifted_rate = rate * 2. ** (pitch / 12)
    if pitch > 0:
        n *= math.ceil(min(shifted_rate / 25, step) / n)
    padded = np.pad(x, (n // 2, n // 2 + hop - 1))
    frames = np.lib.stride_tricks.sliding_window_view(padded, n)[::hop]
    spectrum = np.abs(np.fft.rfft(frames * _window(n)))
    spectrum **= 2
    cuts = np.ceil(np.array([0, 100, 300, 1000, 4000]) * n / shifted_rate).astype(int)
    bands = np.add.reduceat(spectrum, cuts[cuts < spectrum.shape[1]], axis=1)
    times = np.arange(len(bands)) * (hop / step)
    cells = len(fp.onsets)
    ix = np.minimum(times.astype(int), cells - 1)
    np.add.at(fp.power[:, :bands.shape[1]], ix, bands)
    # A centre near a cell edge can see a neighbouring transient. Use the
    # actual sample energy of each interval for its level and the short FFTs
    # only for the distribution between bands. Silent intervals stay silent.
    starts = np.minimum((np.arange(cells) * step).astype(int), len(x) - 1)
    energy = np.add.reduceat(x * x, starts) / np.diff(np.append(starts, len(x)))
    fp.power[:] = np.sqrt(fp.power * (energy / np.maximum(fp.power.sum(axis=1), 1e-12))[:, None])
    fp.power[:] /= max(float(fp.power.max()), 1e-12)

    amp = np.sqrt(bands)
    rise = amp.copy()
    rise[1:] -= 1.08 * amp[:-1]
    np.maximum(rise, 0, out=rise)
    # A cut at EOF spills energy into neighbouring frequencies. Do not count
    # those padded frames as attacks unless their overall energy also rises.
    tail = max(1, (len(x) - n // 2) // hop + 1)
    rising = bands[tail:].sum(axis=1) > bands[tail - 1:-1].sum(axis=1)
    rise[tail:] *= rising[:, None]
    # Sum adjacent changes before snapping to the nearest grid point so that
    # a transient straddling two windows still has a single strong attack.
    rise[1:] += rise[:-1]
    ticks = np.minimum((times + .5 - .5 * hop / step).astype(int), cells - 1)
    np.maximum.at(fp.onsets, ticks, np.sqrt(np.sum(rise * rise, axis=1)))
    np.maximum.at(fp.kicks, ticks, rise[:, 0])
    fp.kicks[:] *= np.minimum(1, 3 * fp.power[:, 0] / np.maximum(fp.power.max(axis=1), 1e-8))
    scale = max(float(fp.onsets.max()), .20 * float(amp.max()), 1e-12)
    fp.onsets[:] /= scale
    # Avoid turning a little sub-band leakage in a hi-hat into a full kick.
    fp.kicks[:] /= max(float(fp.kicks.max()), .4 * scale)


def _pitch(x, rate, step, fp):
    # A longer, centred window resolves bass notes. Limit the search to the
    # strongest local peaks so multiple notes in a chord survive together.
    if len(x) < .035 * rate:
        return
    stride = max(1, int(rate // 10000))
    y = _average(x, stride)
    rate, step = rate / stride, step / stride
    width = round(min(.17 * rate, max(.115 * rate, 1.25 * step)))
    nfft = 1 << (width - 1).bit_length()
    centers = np.minimum(((np.arange(len(fp.tonal)) + .5) * step).astype(int), len(y) - 1)
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(y, width // 2), width)[centers]
    frames -= frames.mean(axis=1, keepdims=True)
    power = np.abs(np.fft.rfft(frames * _window(width), n=nfft)) ** 2
    total = power.sum(axis=1)
    hz = rate / nfft
    radius = round(2 * nfft / width)
    lo = max(1, round(30 / hz))
    hi = min(power.shape[1] - radius - 1, round(2000 / hz))
    mid = power[:, lo:hi]
    peaks = np.where((mid > power[:, lo-1:hi-1]) & (mid >= power[:, lo+1:hi+1]), mid, 0)
    bins = np.argpartition(peaks, -8, axis=1)[:, -8:]
    rows = np.arange(len(centers))[:, None]
    strength = peaks[rows, bins]
    strength[strength < np.maximum(1e-12, .02 * strength.max(axis=1, keepdims=True))] = 0
    # Interpolate log power around each selected peak before folding octaves.
    k = bins + lo
    left, top, right = (np.log(np.maximum(power[rows, k + d], 1e-18)) for d in (-1, 0, 1))
    offset = np.clip(.5 * (right - left) / np.maximum(2 * top - left - right, 1e-8), -.5, .5)
    note = np.rint(69 + 12 * np.log2((k + offset) * hz / 440)).astype(int) % 12
    np.add.at(fp.chroma, (rows, note), np.sqrt(strength))
    fp.chroma[:] /= np.maximum(fp.chroma.sum(axis=1, keepdims=True), 1e-12)
    # Discount peaks sitting in continuous noise, including hiss and low rumble.
    side = (np.minimum(power[rows, np.abs(k - radius)], power[rows, np.abs(k - radius - 1)]) +
            np.minimum(power[rows, k + radius], power[rows, k + radius + 1]))
    prominence = strength / np.maximum(strength + 9 * side, 1e-12)
    # A Hann-windowed sinusoid spreads energy over ~1.5 unpadded bins.
    fraction = (strength * prominence).sum(axis=1) * (1.5 * nfft / width) / np.maximum(total, 1e-12)
    confidence = np.clip((fraction - .14) / .60, 0, 1)
    pitched = np.sum(fp.power[:, :4] ** 2, axis=1)
    full = pitched + fp.power[:, 4] ** 2
    fp.chroma[full < 1e-8] = 0
    fp.tonal[:] = confidence * np.sqrt(pitched / np.maximum(full, 1e-8))
