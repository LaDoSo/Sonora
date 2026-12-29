"""Read ordinary audio and RIFF-wrapped Ogg Vorbis without rewriting files."""
from __future__ import annotations

import io
import os
import struct

import soundfile as sf


def _wrapped_vorbis(path):
    # Some DAWs save an entire Ogg stream inside a WAV data chunk. The outer
    # format is unsupported by libsndfile even when the inner stream is valid.
    with open(path, 'rb') as raw:
        header = raw.read(12)
        if len(header) != 12:
            return None
        riff, length, kind = struct.unpack('<4sI4s', header)
        end = os.fstat(raw.fileno()).st_size
        declared = length + 8
        if (riff, kind) != (b'RIFF', b'WAVE'):
            return None
        # A few DAW writers omit one alignment byte from the RIFF size. Only
        # accept a single null at that boundary and still validate every chunk.
        if end != declared:
            if declared % 2 != 1 or end != declared + 1:
                return None
            raw.seek(declared)
            if raw.read(1) != b'\x00':
                return None
            raw.seek(12)
        fmt = data = None
        padded = False
        for _ in range(1024):
            if raw.tell() == end:
                break
            chunk = raw.read(8)
            if len(chunk) != 8:
                return None
            name, size = struct.unpack('<4sI', chunk)
            start = raw.tell()
            following = start + size
            if following > end:
                return None
            # An odd terminal chunk can end at EOF without its alignment byte.
            if following < end and size & 1:
                following += 1
                padded = True
            if name == b'fmt ':
                if fmt is not None or size < 16:
                    return None
                codec, channels, rate = struct.unpack('<HHI', raw.read(8))
                if codec != 0x674F or not 1 <= channels <= 128 or not 1 <= rate <= 768000:
                    return None
                fmt = (channels, rate)
            elif name == b'data':
                if data is not None or not 35 <= size <= 64 * 1024**2:
                    return None
                if raw.read(5) != b'OggS\x00':
                    return None
                data = (start, size)
            raw.seek(following)
        if not fmt or not data or raw.tell() != end or (end != declared and not padded):
            return None
        raw.seek(data[0])
        payload = raw.read(data[1])
        if len(payload) != data[1]:
            return None
    stream = sf.SoundFile(io.BytesIO(payload), mode='r')
    if (stream.format != 'OGG' or stream.subtype != 'VORBIS'
            or (stream.channels, stream.samplerate) != fmt or len(stream) <= 0):
        stream.close()
        return None
    return stream


def _open_stream(path):
    """Return a read-only SoundFile, retaining the native error on failure."""
    try:
        return sf.SoundFile(path, mode='r')
    except sf.SoundFileError:
        if isinstance(path, (str, bytes, os.PathLike)):
            try:
                stream = _wrapped_vorbis(path)
            except (OSError, sf.SoundFileError, ValueError, struct.error):
                stream = None
            if stream is not None:
                return stream
        raise


def open_read(path):
    stream = _open_stream(path)
    # VBR and tagged MP3s may only have a byte-rate length estimate. Read
    # short clips once to a bounded float buffer. Use the number of frames
    # actually returned both in the index and in the time-stretch renderer.
    # Never relax the exact-frame checks on PCM work files or on exports.
    if (stream.subtype != 'MPEG_LAYER_III' or stream.channels not in (1, 2)
            or not 8000 <= stream.samplerate <= 48000
            or not 0 < len(stream) <= 125 * stream.samplerate):
        return stream
    with stream:
        rate, channels, estimate = stream.samplerate, stream.channels, len(stream)
        # This private decoder only moves forward. SoundFile otherwise seeks
        # after every buffer_read_into, which resets MP3 decoder state
        # and can insert silence or glitches at 65,536-frame boundaries.
        stream.seekable = lambda: False
        payload = io.BytesIO()
        count, limit = 0, 126 * rate
        while count < limit:
            frames = min(limit - count, 65536)
            buf = bytearray(frames * channels * 4)
            got = stream.buffer_read_into(buf, dtype='float32')
            payload.write(memoryview(buf)[:got * channels * 4])
            count += got
            if got != frames:
                break
        if not count:
            raise ValueError('MP3 中没有可解码的音频帧')
        # Ignore small bitrate/metadata errors, but never silently accept
        # a grossly incomplete recording as a usable short loop.
        if estimate - count > max(rate, estimate * .04):
            raise ValueError('MP3 解码长度明显短于标注，请检查文件完整性')
        if count >= limit:
            return _open_stream(path)
        payload.seek(0)
        return sf.SoundFile(payload, mode='r', samplerate=rate, channels=channels,
                            format='RAW', subtype='FLOAT', endian='CPU')


def explain_failure(path, error):
    """Give the browser a short, localised diagnosis. Never guess a track."""
    if isinstance(error, FileNotFoundError):
        return '文件已移动或暂时离线，请重新定位采样目录'
    if isinstance(error, PermissionError):
        return '没有读取该文件的权限，或文件正被占用'
    try:
        with open(path, 'rb') as src:
            head = src.read(512)
    except (OSError, ValueError, TypeError):
        return str(error)[:450]
    if not head:
        return '空文件（0 字节），请从原采样包恢复'
    if head[4:8] == b'ftyp':
        return '实际为 MP4 或兼容容器，请选取需要的音轨另存为 PCM WAV'
    if head[:4] == b'wvpk':
        return '实际为 WavPack，请先另存为 PCM WAV 或 FLAC'
    if head[:4] == b'RIFF' and head[8:12] == b'WAVE':
        off = 12
        while off + 8 <= len(head):
            name, size = struct.unpack_from('<4sI', head, off)
            off += 8
            if name == b'data' and size == 0:
                return 'WAV 中的音频数据为空，请从原采样包恢复'
            if name == b'fmt ' and size >= 16:
                codec = head[off:off+2]
                if codec == b'\xfe\xff' and size >= 40:
                    codec = head[off+24:off+26]
                if codec == b'\xff\x00':
                    return 'WAV 内封装了 AAC，请先另存为 PCM WAV 或 FLAC'
            off += size + size % 2
    if isinstance(error, sf.SoundFileError):
        if head.startswith(b'ID3') or str(path).casefold().endswith('.mp3'):
            return 'MP3 无法完整解码，请检查文件或从原采样包恢复'
        return '无法识别音频格式，请检查文件内容或另存为 PCM WAV'
    return str(error)[:450]
