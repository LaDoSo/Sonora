"""Local beat alignment, bounded previews and offline 4/4 mixdown.

All internal buffers use planar float32. Only complete stereo PCM24 WAV files
become visible to the caller. Input files are always opened read-only.
"""
from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import CancelledError
from contextlib import contextmanager
from contextvars import ContextVar
from functools import lru_cache
import math
import os
from pathlib import Path
import re
import struct
import tempfile
import threading

import numpy as np
import soundfile as sf
import dsp
from safeaudio import open_read


RATE = 44100
MAX_SECONDS = 120
_MAX_FRAMES = MAX_SECONDS * RATE
_BLOCK = 65536
_PEAK = 0.98
# Reserve extra sample headroom for reconstructed peaks in the workbench.
# This is a sample-peak ceiling, not a true-peak limiter.
_MIX_PEAK = 0.8
_MIX_EDGE = round(RATE * .002)
_DRUMS = re.compile(r'drum|perc|kick|clap|snare|h[ia][ -]?hat|hat|cymbal|shaker|鼓|打击|镲', re.I)
# Large requests are bounded across all request threads, not just per request.
RENDER_WORKERS = min(4, max(2, (os.cpu_count() or 4) // 2))
_SLOTS = threading.BoundedSemaphore(RENDER_WORKERS)
render_cancelled = ContextVar('render_cancelled', default=None)
_PCM_LOCK = threading.Lock()
_PCM_CACHE: OrderedDict[tuple, np.ndarray] = OrderedDict()
_PCM_BYTES = 0
_PCM_MAX_ITEMS = 40
_PCM_MAX_BYTES = 96 * 1024 * 1024


@contextmanager
def _render_slot(slots=None):
    """Drop superseded auditions before decoding, even when all slots are busy."""
    slots = _SLOTS if slots is None else slots
    cancelled = render_cancelled.get()
    if cancelled is None:
        with slots:
            yield
        return
    while not slots.acquire(timeout=.025):
        if cancelled.is_set():
            raise CancelledError
    try:
        # A slot can become free in the same instant as cancellation.
        if cancelled.is_set():
            raise CancelledError
        yield
    finally:
        slots.release()


def _load_cached(path, preview_seconds=None):
    """LRU cache for already-44.1kHz Preview WAVs to avoid repeated disk decode in headroom/mix."""
    global _PCM_BYTES
    try:
        st = os.stat(path)
        key = (path, st.st_size, st.st_mtime_ns, preview_seconds)
    except OSError:
        key = None
    if key is not None:
        with _PCM_LOCK:
            hit = _PCM_CACHE.get(key)
            if hit is not None:
                _PCM_CACHE.move_to_end(key)
                return hit.copy()
    data, _, _, _ = _load(path, preview_seconds)
    if key is not None and data.nbytes <= 24 * 1024 * 1024:
        frozen = data.copy()
        frozen.setflags(write=False)
        with _PCM_LOCK:
            old = _PCM_CACHE.pop(key, None)
            if old is not None:
                _PCM_BYTES -= old.nbytes
            _PCM_CACHE[key] = frozen
            _PCM_BYTES += frozen.nbytes
            while len(_PCM_CACHE) > _PCM_MAX_ITEMS or _PCM_BYTES > _PCM_MAX_BYTES:
                _, evicted = _PCM_CACHE.popitem(last=False)
                _PCM_BYTES -= evicted.nbytes
    return data


def _number(value, name, low, high):
    try:
        x = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f'{name} 需要有效数字') from None
    if not low <= x <= high:
        raise ValueError(f'{name} 超出范围（{low} 至 {high}）')
    return x


def semitones(value):
    if type(value) is not int or not -12 <= value <= 12:
        raise ValueError('变调必须是 -12 至 +12 之间的整数半音')
    return value


def _different_files(src, out):
    if os.path.exists(out) and os.path.samefile(src, out):
        raise ValueError('导出位置不能与原始采样相同')


def _read_block(stream, length):
    # Let a single short in-flight decode populate the cache. Long
    # sources yield at block boundaries as soon as selection changes.
    cancelled = render_cancelled.get()
    if cancelled is not None and stream.frames > 2 * stream.samplerate and cancelled.is_set():
        raise CancelledError
    raw = stream.read(length, dtype='float32', always_2d=True)
    if len(raw) != length:
        raise ValueError('采样未读完，请检查文件是否损坏')
    if not np.isfinite(raw).all() or np.max(np.abs(raw), initial=0) > 1e6:
        raise ValueError('采样包含异常振幅或无效数值')
    if stream.channels > 2:
        # Fold alternating channels down with equal weighting.
        raw = np.column_stack((raw[:, ::2].mean(axis=1), raw[:, 1::2].mean(axis=1)))
    return raw.T


@lru_cache(maxsize=8)
def _kernels(sr):
    """Phase-indexed, DC-normalized low-pass sinc with a Kaiser window."""
    ratio = min(1.0, RATE / sr)
    radius = math.ceil(64 / ratio)
    phases = min(1024, RATE // math.gcd(sr, RATE))
    delta = np.arange(1 - radius, radius + 1) - np.arange(phases + 1)[:, None] / phases
    window = np.i0(9 * np.sqrt(np.maximum(0, 1 - (delta / radius) ** 2)))
    bank = np.sinc(delta * (0.95 * ratio)) * window
    return (bank / bank.sum(axis=1, keepdims=True)).astype(np.float32)


def _decode(stream, n):
    """Sequential decoder. Keep only the filter overlap at the original rate."""
    sr, nc = stream.samplerate, min(stream.channels, 2)
    size = max(1, round(n * RATE / sr))
    data = np.empty((nc, size), np.float32)
    if sr == RATE:
        for i in range(0, size, _BLOCK):
            data[:, i:i + _BLOCK] = _read_block(stream, min(_BLOCK, size - i))
        return data

    bank = _kernels(sr)
    radius = bank.shape[1] // 2
    up = RATE // math.gcd(sr, RATE)
    down = sr // math.gcd(sr, RATE)
    positions = np.arange(up, dtype=np.int64) * down
    centers, fractions = np.divmod(positions, up)
    phases = (fractions * (len(bank) - 1) + up // 2) // up
    # Standard rates repeat a small set of phases. Each block starts with
    # phase zero, making every dot product a strided view without fancy copies.
    hop = max(1, _BLOCK // down) * up
    tail = np.zeros((nc, radius - 1), dtype=np.float32)
    consumed = 0
    for start in range(0, size, hop):
        count = min(hop, size - start)
        stop = ((start + count - 1) * down) // up + radius + 1
        end = min(n, stop)
        raw = _read_block(stream, end - consumed)
        block = np.concatenate((tail, raw, np.zeros((nc, stop - end), np.float32)), axis=1)
        windows = np.lib.stride_tricks.sliding_window_view(block, 2 * radius, axis=1)
        if up <= 1024:
            for j in range(min(count, up)):
                out = data[:, start + j:start + count:up]
                slices = windows[:, centers[j]::down, :][:, :out.shape[1], :]
                np.einsum('cft,t->cf', slices, bank[phases[j]], out=out)
        else:
            # Unusual rates with very long phase periods use a bounded gather.
            for j in range(0, count, 1024):
                idx = np.arange(j, min(j + 1024, count))
                pos = centers[idx % up] + (idx // up) * down
                w = bank[phases[idx % up]]
                data[:, start + j:start + j + len(idx)] = np.einsum('cft,ft->cf', windows[:, pos, :], w)
        consumed = end
        tail = block[:, hop // up * down:].copy()
    return data


def _load(path, preview_seconds=None, *, tempo=None, full_length=False):
    try:
        with open_read(path) as stream:
            sr, frames = stream.samplerate, stream.frames
            if not (1000 <= sr <= 384000 and 1 <= stream.channels <= 32 and frames > 0):
                raise ValueError('音频为空，或采样率、声道数不受支持')
            if preview_seconds is None and frames > sr * MAX_SECONDS:
                raise ValueError('采样超过 120 秒，可原速试听开头。请截短后再加入混音')
            n = min(frames, max(1, round(sr * preview_seconds))) if preview_seconds else frames
            # Check the stretched length from metadata before allocating or decoding.
            plan = _timing(max(1, round(n * RATE / sr)), *tempo, full_length=full_length) if tempo else None
            return _decode(stream, n), frames / sr, n < frames, plan
    except sf.SoundFileError as error:
        raise ValueError(f'无法读取音频「{Path(path).name}」，请检查格式和文件完整性') from error


def _fade_end(audio):
    # Only apply to an artificial cut. Never fade in the attack of a drum hit.
    count = min(112, audio.shape[1] // 8)
    if count > 1:
        audio[:, -count:] *= np.linspace(1, 0, count, dtype=np.float32)


def _peak(audio):
    peak = max(abs(float(np.min(audio))), abs(float(np.max(audio))))
    if not math.isfinite(peak):
        raise ValueError('音频处理后出现无效数值')
    return peak


_KEY_MIDI = {'C': 60, 'C#': 61, 'D': 62, 'D#': 63, 'E': 64, 'F': 65, 'F#': 66, 'G': 67, 'G#': 68, 'A': 69, 'A#': 70, 'B': 71}


def _midi_root(key):
    if not key:
        return None
    s = str(key).strip().replace('♭', 'b').replace('♯', '#')
    m = re.match(r'^([A-Ga-g])([#b]?)', s)
    if not m:
        return None
    letter, acc = m.group(1).upper(), m.group(2)
    notes = ('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B')
    idx = ('C D EF G A B'.index(letter) + (1 if acc == '#' else -1 if acc else 0)) % 12
    return _KEY_MIDI[notes[idx]]


def _append_acid_chunk(wav_path, bpm, beats, root_note=None):
    """Append a standard 24-byte RIFF 'acid' loop chunk (flags=0x00: loop + stretch on) so FL Studio auto-locks tempo and bar length."""
    if not bpm or not beats or bpm <= 0 or beats <= 0:
        return
    # Sonic Foundry / FL Studio ACID WAV flags: bit 0 (0x01) = one-shot, bit 2 (0x04) = stretch OFF.
    # flags=0x00 with root=60 (C5) matches FL Studio's native tempo-synced loops so FL auto-locks bars
    # at any project BPM while preserving the Studio pitch already baked into the exported audio.
    flags = 0x00
    root = 60
    payload = struct.pack('<IHHfIHHf', flags, root, 0x0080, 0.0, max(1, int(round(beats))), 4, 4, float(bpm))
    chunk = b'acid' + struct.pack('<I', len(payload)) + payload
    with open(wav_path, 'r+b') as f:
        hdr = f.read(12)
        if len(hdr) < 12 or hdr[:4] != b'RIFF' or hdr[8:12] != b'WAVE':
            return
        riff_size = struct.unpack('<I', hdr[4:8])[0]
        f.seek(0, os.SEEK_END)
        file_len = f.tell()
        pad = b'\x00' if (file_len & 1) else b''
        f.write(pad + chunk)
        f.seek(4)
        f.write(struct.pack('<I', riff_size + len(pad) + len(chunk)))


def _save(audio, out_path, *, shared_gain=1., ceiling=_PEAK, acid_bpm=None, acid_beats=None, acid_root=None):
    dest = Path(out_path)
    length = audio.shape[1]
    peak = _peak(audio)
    gain = ceiling / peak if peak > ceiling else 1.0
    gain = min(gain, _number(shared_gain, '总线增益', 0, 1))
    dest.parent.mkdir(exist_ok=True, parents=True)
    fd, temporary = tempfile.mkstemp(dir=dest.parent, prefix='.mix-', suffix='.tmp')
    os.close(fd)
    try:
        with sf.SoundFile(temporary, 'w', RATE, 2, format='WAV', subtype='PCM_24') as wav:
            for i in range(0, length, _BLOCK):
                frames = audio[:, i:i + _BLOCK].T
                if frames.shape[1] == 1:
                    frames = np.repeat(frames, 2, axis=1)
                wav.write(frames if gain == 1 else frames * gain)
        if acid_bpm and acid_beats:
            _append_acid_chunk(temporary, acid_bpm, acid_beats, acid_root)
        os.replace(temporary, dest)
    finally:
        Path(temporary).unlink(missing_ok=True)
    return {'duration': length / RATE, 'frames': length, 'sample_rate': RATE,
            'peak': peak * gain, 'output_gain': gain}


def _timing(length, source, target, *, full_length=False):
    original_beats = length * source / (RATE * 60)
    whole = round(original_beats)
    extra = original_beats - whole
    # Match the sixteenth-note grid before trimming a possible DAW release.
    # Otherwise a final quarter of a beat can disappear at ordinary tempos.
    steps = round(4 * original_beats)
    if full_length:
        # A DAW clip keeps the complete tail, even very near a beat boundary.
        beats = original_beats
    elif steps and abs(4 * original_beats - steps) < .04:
        beats = steps / 4
    elif whole > 0 and -0.075 <= extra <= min(0.32, source * 0.003):
        beats = float(whole)
    else:
        beats = original_beats
    wanted = max(1, round(RATE * 60 * beats / target))
    if wanted > _MAX_FRAMES:
        raise ValueError('变速后超过 120 秒，请提高目标 BPM 或截短采样')
    return beats, round(RATE * 60 * beats / source), wanted


_workers = None
_short_dsp = threading.BoundedSemaphore(1)


def trim_workers():
    pool = _workers
    if pool is not None:
        pool.trim()


def isolated():
    return _workers is not None


@contextmanager
def isolated_dsp(size=RENDER_WORKERS, warm=2):
    global _workers
    pool = dsp.Pool(size + 1)
    try:
        pool.warm(warm)
        _workers = pool
        yield
    finally:
        _workers = None
        pool.close()


def _transform(audio, wanted, name, pitch):
    """Use the same deterministic transform in-process and in isolated workers."""
    if wanted == audio.shape[1] and not pitch:
        return audio
    drums = bool(_DRUMS.search(name))
    pool = _workers
    if pool is not None:
        return pool.run(audio, wanted, drums, pitch, render_cancelled.get())
    return dsp.process(audio, wanted, drums, pitch)


@contextmanager
def _quick_slot():
    # Borrow a full slot only when it is free. Two seconds of audio should
    # not sit behind a multi-minute loop, or serialize with every other hit.
    if _SLOTS.acquire(blocking=False):
        try:
            cancelled = render_cancelled.get()
            if cancelled is not None and cancelled.is_set():
                raise CancelledError
            yield
        finally:
            _SLOTS.release()
    else:
        with _render_slot(_short_dsp):
            yield


def quick_clip(src_path, out_path, bpm, preview, source_bpm, kind, pitch):
    """Allow a short, bounded WAV to bypass busy full-length render slots.

    Check the input on the decoding handle and both sides of any stretch.
    Compressed formats, unusual sample rates and long material use _load.
    """
    if not isolated() or Path(src_path).suffix.lower() != '.wav':
        return None
    _different_files(src_path, out_path)
    pitch = semitones(pitch)
    plan = None
    try:
        with sf.SoundFile(src_path, 'r') as stream:
            if (stream.format not in ('WAV', 'WAVEX') or
                    stream.subtype not in ('PCM_16', 'PCM_24', 'PCM_32', 'FLOAT') or
                    stream.channels not in (1, 2) or stream.samplerate not in (RATE, 48000) or
                    not 0 < stream.frames <= stream.samplerate * 2):
                return None
            if not preview:
                if kind not in ('shot', 'loop'):
                    raise ValueError('采样类型必须为 shot 或 loop')
                target = _number(bpm, '目标 BPM', 20, 400)
                if kind == 'loop' and source_bpm:
                    source = _number(source_bpm, '原始 BPM', 20, 400)
                    plan = _timing(max(1, round(stream.frames * RATE / stream.samplerate)), source, target)
                    if max(plan[1:]) > 2 * RATE:
                        return None
            data = _decode(stream, stream.frames)
            duration = stream.frames / stream.samplerate
    except sf.SoundFileError:
        return None  # The standard decoder also handles RIFF-wrapped Vorbis.
    if plan or pitch:
        with _quick_slot():
            if plan:
                data, _ = _align(data, plan, Path(src_path).stem, pitch)
            else:
                data = _transform(data, data.shape[1], Path(src_path).stem, pitch)
    cancelled = render_cancelled.get()
    if cancelled is not None and cancelled.is_set():
        raise CancelledError
    info = dict(_save(data, out_path), source_duration=duration, truncated=False, pitch=pitch)
    if not preview:
        info.update(beats=plan[0] if plan else data.shape[1] * target / (RATE * 60), synced=bool(plan))
    return info


def _align(audio, plan, name, pitch=0):
    beats, exact, wanted = plan
    length = audio.shape[1]
    if exact < length:
        audio = audio[:, :exact]
        if length - exact > 2:
            _fade_end(audio)
    elif exact > length:
        audio = np.pad(audio, ((0, 0), (0, exact - length)))
    return _transform(audio, wanted, name, pitch), beats


def preview(src_path: str, out_path: str, seconds: float = 30, pitch: int = 0) -> dict:
    """Decode the beginning of a long source at its original tempo."""
    seconds = _number(seconds, '试听时长', 0.001, MAX_SECONDS)
    pitch = semitones(pitch)
    _different_files(src_path, out_path)
    with _render_slot():
        data, duration, truncated, _ = _load(src_path, seconds)
        data = _transform(data, data.shape[1], Path(src_path).stem, pitch)
        if truncated:
            _fade_end(data)
        return dict(_save(data, out_path), source_duration=duration, truncated=truncated, pitch=pitch)


def clip_length(value):
    return None if value is None else _number(value, '拉伸拍数', .01, 64)


def clip_trim(value):
    """Fractional window in the fully synchronized, dry clip, never a speed change."""
    if value is None:
        return None
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError('裁剪范围格式无效')
    first = _number(value[0], '裁剪起点', 0, 1)
    last = _number(value[1], '裁剪终点', 0, 1)
    first, last = round(first, 8), round(last, 8)
    if not first < last:
        raise ValueError('裁剪终点必须大于起点')
    return None if first == 0 and last == 1 else (first, last)


def render(src_path: str, out_path: str, source_bpm: float | None,
           target_bpm: float, kind: str, pitch: int = 0, *, full_length=False, stretch_beats=None, trim=None) -> dict:
    """Shots and untagged loops retain duration. Full DAW clips skip grid trimming."""
    if kind not in ('shot', 'loop'):
        raise ValueError('采样类型必须为 shot 或 loop')
    _different_files(src_path, out_path)
    pitch = semitones(pitch)
    target = _number(target_bpm, '目标 BPM', 20, 400)
    source = _number(source_bpm, '原始 BPM', 20, 400) if kind == 'loop' and source_bpm else None
    length = clip_length(stretch_beats)
    trim = clip_trim(trim)
    if length is not None:
        wanted = round(RATE * 60 * length / target)
        if wanted > _MAX_FRAMES:
            raise ValueError('拉伸后超过 120 秒，请缩短片段')
    with _render_slot():
        tempo = (source, target) if source and length is None else None
        # A trimmed DAW clip uses the same aligned dry window as playback.
        # Without a trim, the existing full-length DAW behavior is unchanged.
        data, duration, _, plan = _load(src_path, tempo=tempo, full_length=full_length and trim is None)
        if length is not None:
            beats = length
            data = _transform(data, wanted, Path(src_path).stem, pitch)
        elif plan:
            data, beats = _align(data, plan, Path(src_path).stem, pitch)
        else:
            data = _transform(data, data.shape[1], Path(src_path).stem, pitch)
            beats = data.shape[1] * target / (RATE * 60)
        full_frames = data.shape[1]
        full_beats = beats
        if trim is not None:
            start = min(full_frames - 1, round(full_frames * trim[0]))
            end = max(start + 1, min(full_frames, round(full_frames * trim[1])))
            data = data[:, start:end]
            beats = data.shape[1] * target / (RATE * 60)
        # Leave a dry file at unity unless it would otherwise exceed full scale.
        return dict(_save(data, out_path, ceiling=1. if full_length else _PEAK,
                          acid_bpm=target if (full_length and source is not None) else None,
                          acid_beats=beats if (full_length and source is not None) else None),
                    source_duration=duration, beats=beats, pitch=pitch,
                    **({'trim': list(trim), 'full_frames': full_frames,
                        'clip_frames': data.shape[1], 'full_beats': full_beats} if trim is not None else {}),
                    synced=source is not None, truncated=False)


def fx_options(settings):
    """Canonical active settings for the rendered-audio cache."""
    if settings is None:
        return None
    if not isinstance(settings, dict) or not isinstance(settings.get('bypass', False), bool):
        raise ValueError('无效的轨道效果设置')
    if settings.get('bypass'):
        return None
    hp = _number(settings.get('hp', 0), '高通频率', 0, 2000)
    lp = _number(settings.get('lp', 20000), '低通频率', 2000, 20000)
    delay = _number(settings.get('delay', 0), '延时量', 0, 1)
    beat = _number(settings.get('beat', .5), '延时拍数', .25, 2)
    verb = _number(settings.get('verb', 0), '混响量', 0, 1)
    if beat not in (.25, .5, .75, 1, 1.5, 2):
        raise ValueError('无效的延时拍数')
    if hp or lp < 20000 or delay or verb:
        return dict(hp=max(20., hp) if hp else 0., lp=lp, delay=delay,
                    beat=beat if delay else .5, verb=verb)
    return None


def _echo(audio, tempo, amount, beat):
    # Calculate every tap from its absolute beat so fractional tempos do not
    # accumulate a frame of drift per repeat. The attack stays at frame zero.
    positions = [round(RATE * 60 / tempo * beat * i) for i in range(1, 5)]
    size = audio.shape[1] + positions[-1]
    result = np.zeros((len(audio), min(_MAX_FRAMES, size)), np.float32)
    result[:, :audio.shape[1]] = audio
    for i, start in enumerate(positions):
        count = min(audio.shape[1], result.shape[1] - start)
        if count > 0:
            result[:, start:start + count] += audio[:, :count] * (.62 * amount * .5**i)
    return result, size > _MAX_FRAMES


@lru_cache(maxsize=1)
def _room():
    """Short stereo room, with distinct early reflections and damped tails."""
    n = round(RATE * .45)
    ir = np.zeros((2, n), np.float64)
    rng = np.random.default_rng(41)
    for channel in range(2):
        start = round(RATE * .031)
        noise = np.convolve(rng.standard_normal(n - start), [.08, .24, .36, .24, .08], 'same')
        noise *= np.exp(np.arange(len(noise)) * (-7.0 / len(noise)))
        ir[channel, start:] = noise * (.6 / np.sqrt(np.dot(noise, noise)))
        for i, (time, level) in enumerate(((.011, .36), (.017, -.29), (.022, .23), (.028, .18))):
            ir[channel, round(time * RATE) + (channel ^ (i % 2)) * 47] = level
    return ir


def _filter_room(audio, hp, lp, verb):
    # One overlap-add pass applies the causal second-order Butterworth filters
    # and the stereo impulse response. Even at 20 Hz the filter response is
    # below PCM24 precision by the end of the 32768-sample overlap.
    nfft, hop = _BLOCK, _BLOCK // 2
    response = 1.
    tail = 0
    if hp or lp < 20000:
        z = np.exp(-2j * np.pi * np.fft.rfftfreq(nfft))
        for freq, sign in ((hp, -1), (lp if lp < 20000 else 0, 1)):
            if not freq:
                continue
            w = 2 * math.pi * freq / RATE
            alpha, c = math.sin(w) / math.sqrt(2), math.cos(w)
            response *= .5 * (1 - sign * c) * (1 + sign * z)**2 / (1 + alpha - 2*c*z + (1-alpha)*z*z)
            tail += math.ceil(4 * RATE / min(freq, RATE / 2 - freq))
    if verb:
        room = _room()
        response = response * (1 + .68 * verb * np.fft.rfft(room, nfft))
        tail += room.shape[1] - 1
    size = audio.shape[1] + tail
    length = min(size, _MAX_FRAMES)
    result = np.zeros((2 if verb else len(audio), length), np.float32)
    for start in range(0, audio.shape[1], hop):
        spectrum = np.fft.rfft(audio[:, start:start + hop], nfft)
        block = np.fft.irfft(spectrum * response, nfft)
        count = min(nfft, length - start)
        result[:, start:start + count] += block[:, :count]
    return result, size > _MAX_FRAMES


def apply_fx(src_path, out_path, bpm, settings):
    """Process the aligned PCM cache once for both playback and mixdown."""
    _different_files(src_path, out_path)
    tempo = _number(bpm, '目标 BPM', 20, 400)
    fx = fx_options(settings)
    with _render_slot():
        audio, _, cut, _ = _load(src_path)
        if fx and fx['delay']:
            audio, cut = _echo(audio, tempo, fx['delay'], fx['beat'])
        if fx and (fx['hp'] or fx['lp'] < 20000 or fx['verb']):
            audio, truncated = _filter_room(audio, fx['hp'], fx['lp'], fx['verb'])
            cut = cut or truncated
        if cut:
            _fade_end(audio)
        return dict(_save(audio, out_path), truncated=cut)


def _pan(data, pan):
    """StereoPannerNode's stereo input law, including center at unity gain."""
    if len(data) == 1:
        data = np.repeat(data, 2, axis=0)
    if pan:
        near, far = (0, 1) if pan < 0 else (1, 0)
        angle = abs(pan) * math.pi / 2
        data[near] += data[far] * math.sin(angle)
        data[far] *= math.cos(angle)
    return data


def _position_events(positions, beats, units_per_beat, *, clamp_end=False):
    """Project an explicit beat list onto unique absolute frames or analysis cells."""
    if not isinstance(positions, list) or len(positions) > 512:
        raise ValueError('触发位置必须是最多包含 512 项的数组')
    end = round(beats * units_per_beat)
    starts = set()
    for i, value in enumerate(positions):
        if type(value) not in (int, float):
            raise ValueError(f'第 {i + 1} 个触发位置必须是数字')
        beat = _number(value, f'第 {i + 1} 个触发位置', 0, 1e6)
        if beat < beats:
            start = round(beat * units_per_beat)
            if start < end:
                starts.add(start)
            elif clamp_end:
                starts.add(end - 1)
    return tuple((start, 1.) for start in sorted(starts))


def _step_events(steps, offset, bars, frames_per_beat, length):
    if not isinstance(steps, list) or len(steps) != 16:
        raise ValueError('步进序列必须是包含 16 个力度值的数组')
    pattern = []
    for i, value in enumerate(steps):
        if type(value) not in (int, float):
            raise ValueError(f'第 {i + 1} 步的力度必须是 0 至 1 的数字')
        velocity = _number(value, f'第 {i + 1} 步的力度', 0, 1)
        if velocity:
            pattern.append((i / 4, velocity))

    hits = []
    for bar in range(bars):
        for step, velocity in pattern:
            beat = offset + (bar * 4 + step)
            start = round(beat * frames_per_beat)
            if beat >= bars * 4 or start >= length:
                return hits
            hits.append((start, velocity))
    return hits


def _mix_hits(total, data, hits):
    # A long sample may overlap itself at all 256 grid positions. Share one
    # decoded clip and bound temporary storage for velocity scaling to 512 KiB.
    scratch = None
    for start, velocity in hits:
        # A metering block can begin in the middle of a sustained hit.
        source = data
        if start < 0:
            source = data[:, -start:]
            start = 0
        count = min(total.shape[1] - start, source.shape[1])
        if count <= 0:
            break
        if velocity == 1:
            total[:, start:start + count] += source[:, :count]
            continue
        if scratch is None:
            scratch = np.empty((2, min(_BLOCK, total.shape[1], data.shape[1])), dtype=np.float32)
        for pos in range(0, count, _BLOCK):
            n = min(_BLOCK, count - pos)
            scaled = scratch[:, :n]
            np.multiply(source[:, pos:pos + n], velocity, out=scaled)
            total[:, start + pos:start + pos + n] += scaled


def export_clip(track, out_path):
    """Keep a synchronized clip's natural length and bake in its channel strip."""
    path = track['path']
    _different_files(path, out_path)
    gain = _number(track.get('gain', 1), '音量', 0, 1.5)
    pan = _number(track.get('pan', 0), '声像', -1, 1)
    with _SLOTS:
        data, _, _, _ = _load(path)
        data = _pan(data, pan)
        data *= gain
        return _save(data, out_path)


def _mix_size(tracks, bpm, bars):
    tempo = _number(bpm, '目标 BPM', 20, 400)
    measures = _number(bars, '小节数', 1, 16)
    if not measures.is_integer():
        raise ValueError('小节数必须是整数')
    if not tracks:
        raise ValueError('请先加入至少一条采样')
    frames_per_beat = RATE * 60 / tempo
    length = round(measures * 4 * frames_per_beat)
    return tempo, int(measures), frames_per_beat, length


def _mix_measured_track(total, data, hits):
    """Add one track and return its isolated peak, including any overlapping hits."""
    hits = list(hits)
    start = hits[0][0]
    stop = min(total.shape[1], hits[-1][0] + data.shape[1])
    if start >= stop:
        return 0.
    width = data.shape[1]
    # The loudest complete hit and at most one clipped tail cover all
    # non-overlapping cases. Match the float32 velocity scaling in _mix_hits.
    peak = velocity = 0.
    end = 0
    for t, v in hits:
        if t < end:
            break
        end = t + width
        if end <= stop:
            velocity = max(velocity, v)
        elif t < stop:
            peak = float(np.float32(_peak(data[:, :stop - t])) * np.float32(v))
    else:
        _mix_hits(total, data, hits)
        if velocity:
            peak = max(peak, float(np.float32(_peak(data)) * np.float32(velocity)))
        return peak

    # Overlap may move the peak. Keep just one 512 KiB block, carrying any
    # hits still sounding across block boundaries and skipping silent gaps.
    scratch = np.empty((2, min(_BLOCK, stop - start)), dtype=np.float32)
    first = last = 0
    while start < stop:
        end = min(start + _BLOCK, stop)
        while last < len(hits) and hits[last][0] < end:
            last += 1
        block = scratch[:, :end - start]
        block.fill(0)
        _mix_hits(block, data, ((t - start, v) for t, v in hits[first:last]))
        peak = max(peak, _peak(block))
        total[:, start:end] += block
        while first < last and hits[first][0] + width <= end:
            first += 1
        if first == len(hits):
            break
        start = max(end, hits[first][0])
    return peak


def _mix_buffer(tracks, size, out_path=None, *, track_peaks=None):
    _, measures, frames_per_beat, length = size
    total = np.zeros((2, length), dtype=np.float32)
    for track in tracks:
        path = track.get('path')
        if not path:
            raise ValueError('轨道缺少音频路径')
        if out_path is not None:
            _different_files(path, out_path)
        gain = _number(track.get('gain', 1), '音量', 0, 1.5)
        pan = _number(track.get('pan', 0), '声像', -1, 1)
        if 'positions' in track:
            hits = _position_events(track['positions'], measures * 4, frames_per_beat)
        else:
            offset = _number(track.get('offset', 0), '偏移', 0, 1e6)
            steps = track.get('steps')
            hits = _step_events(steps, offset, measures, frames_per_beat, length) if steps is not None else None
        if hits is not None:
            if not hits or gain == 0:
                continue
            available = length - hits[0][0]
        else:
            repeat = _number(track.get('repeat', 0), '间隔', 0, 1e6)
            if offset >= measures * 4 or gain == 0:
                continue
            if repeat and repeat < 1 / 96:
                raise ValueError('重复间隔过短，请设置为至少 1/96 拍')
            events = math.ceil((measures * 4 - offset) / repeat) if repeat else 1
            # Rounding each absolute timestamp prevents cumulative drift.
            hits = ((round((offset + i * repeat) * frames_per_beat), 1.) for i in range(events))
            available = length
        data = _load_cached(path, min(MAX_SECONDS, available / RATE))
        data = _pan(data, pan)
        data *= gain
        if track_peaks is None:
            _mix_hits(total, data, hits)
        else:
            track_peaks.append(_mix_measured_track(total, data, hits))
        del data
    return total


def headroom(tracks, bpm, bars):
    """Share one attenuation across monitoring, master, group and track exports.

    Opposing signals can hide a loud track in a group or a loud group in the
    master. A one-track group's peak already covers the isolated track.
    """
    size = _mix_size(tracks, bpm, bars)
    groups = {}
    for track in tracks:
        groups.setdefault(track.get('group', 'mix'), []).append(track)
    with _SLOTS:
        total = None
        peak = 0.
        for members in groups.values():
            track_peaks = []
            stem = _mix_buffer(members, size, track_peaks=track_peaks if len(members) > 1 else None)
            peak = max(peak, _peak(stem), *track_peaks)
            if total is None:
                total = stem
            else:
                total += stem
            del stem
        if len(groups) > 1:
            peak = max(peak, _peak(total))
        return dict(peak=peak, output_gain=_MIX_PEAK / peak if peak > _MIX_PEAK else 1.)


def mix(tracks: list[dict], out_path: str, bpm: float, bars: int, *, shared_gain=None, key=None) -> dict:
    """Mix by absolute beat. Supplying a bus gain opts into workbench export."""
    size = _mix_size(tracks, bpm, bars)
    root = _midi_root(key)
    with _SLOTS:
        total = _mix_buffer(tracks, size, out_path)
        if shared_gain is None:
            result = _save(total, out_path, acid_bpm=size[0], acid_beats=size[1] * 4, acid_root=root)
        else:
            # Apply one identical envelope after summing so stems remain additive.
            # Leave the source attacks and tails in cached and single clips intact.
            ramp = np.linspace(0, 1, _MIX_EDGE, dtype=np.float32)
            total[:, :_MIX_EDGE] *= ramp
            total[:, -_MIX_EDGE:] *= ramp[::-1]
            result = _save(total, out_path, shared_gain=shared_gain, ceiling=_MIX_PEAK,
                           acid_bpm=size[0], acid_beats=size[1] * 4, acid_root=root)
        return dict(result, bpm=size[0], bars=size[1])
