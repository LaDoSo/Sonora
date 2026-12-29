"""Local, non-destructive comparison against what the workbench will play.

The full timeline uses the indexed peak envelope. Only the measured part of
an event contributes onsets, spectral levels or pitch evidence. No synthetic
continuation of a long recording is generated when its analysis runs out.
"""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import math

import numpy as np

import ear
from character import shape
from stretch import RATE, _position_events, _timing


_TONAL = {'low', 'mid', 'line', 'arp', 'chords', 'vox', 'chop'}
_BASS = {'low', 'mid'}
_REFERENCE_LIMIT = 8
_AUDIBLE = .035
_WORKERS = 3
_READERS = ThreadPoolExecutor(_WORKERS, thread_name_prefix='sonora-listen')
# Pitch-class interval affinities. Close dissonances matter more than an
# occasional passing 2nd. No inference is made from a key label here.
_INTERVALS = np.array([1, -1.3, -.18, .62, .65, .76, -.9, .76, .65, .62, -.18, -1.3], np.float32)
_AFFINITY = _INTERVALS[(np.arange(12)[:, None] - np.arange(12)) % 12]


def _number(value, default, lo=0., hi=1.):
    try:
        v = float(value)
        if math.isfinite(v):
            return min(hi, max(lo, v))
    except (TypeError, ValueError, OverflowError):
        pass
    return default


@dataclass
class Track:
    row: dict
    role: str
    category: str
    pitch: int
    source: float
    duration: float        # effective beats, including any DAW tail trim
    gain: float
    pan: float
    events: tuple          # (sixteenth-note grid location, velocity)

    @property
    def priority(self):
        # Choose loud, sustained references before a single very quiet accent.
        length = sum(v for _, v in self.events) * self.duration
        return self.gain * min(1., math.sqrt(length / 4))


def track(t, row, tempo, length, source, pitch, role, category):
    """Interpret explicit zero repeat as one event. Missing repeat is legacy."""
    gain = _number(t.get('gain'), .75, 0, 1.5)
    offset = 0. if 'positions' in t else _number(t.get('offset'), 0., 0, length)
    if gain <= 0 or t.get('muted') or t.get('mute') or offset >= length:
        return None
    # Workbench settings can override the catalogue's detected type and BPM.
    loop = (t.get('kind') or row.get('kind')) == 'loop'
    source = (_number(t.get('source'), source if 'source' not in t else None, 1, 1200)
              if loop else None) or tempo
    duration = _number(t.get('beats'), 0., 0, 2400)
    if duration <= 0:
        duration = _number(t.get('duration'), 0., 0, 120) * tempo / 60
    if duration <= 0 and row.get('seconds'):
        seconds = row['seconds']
        duration = seconds * source / 60
        if loop:
            try:
                duration = _timing(round(seconds * RATE), source, tempo)[0]
            except (ValueError, OverflowError):
                pass
    steps = t.get('steps')
    if 'positions' in t:
        try:
            events = _position_events(t['positions'], length, 4, clamp_end=True)
        except ValueError:
            return None
    elif isinstance(steps, list) and steps:
        if len(steps) != 16:
            return None
        events = tuple((round(4 * offset) + i, v) for i in range(length * 4)
                       if 4 * offset + i < 4 * length and (v := _number(steps[i % 16], 0.)) > 0)
    else:
        repeat = _number(t.get('repeat'), duration if loop else 0., 0, 1e6)
        # Multiple events within one analysis cell form one occupied cell.
        step = max(.25, repeat) if repeat else length
        events = tuple((round(4 * (offset + i * step)), 1.) for i in range(math.ceil((length - offset) / step)))
    events = tuple((min(length * 4 - 1, p), v) for p, v in events)
    if not events:
        return None
    return Track(row, role, category, pitch, source, duration, gain,
                 _number(t.get('pan'), 0., -1, 1), events)


def _level(t):
    s = shape(t.row.get('data'))
    # Indexed peak and crest provide a bounded, approximate relative level,
    # not LUFS. Fader, velocity and panning are applied separately.
    db = min(2., max(-32., (s.peak - .45 * s.crest + 7.) if s else 0.))
    return t.gain / .75 * 10 ** (db / 30.)


def _mapping(t, cells, available):
    """Map all events to source cells, clipping at their real end."""
    span = min(cells, available, max(1, round(4 * t.duration)))
    if len(t.events) == 1:
        pos, v = t.events[0]
        n = min(cells - pos, span)
        return np.arange(pos, pos + n), np.arange(n), np.full(n, v, np.float32)
    positions, velocities = zip(*t.events)
    grid = np.asarray(positions)[:, None] + np.arange(span)
    events, source = np.nonzero(grid < cells)
    return grid[events, source], source, np.asarray(velocities, np.float32)[events]


def _envelope(t, cells):
    wave = t.row.get('wave')
    if not isinstance(wave, bytes) or len(wave) != 240 or t.duration <= 0:
        return None
    peaks = np.frombuffer(wave, np.uint8).astype(np.float32)
    top = peaks.max()
    if top == 0:
        return None
    count = max(1, round(4 * t.duration))
    starts = np.arange(min(count, cells)) * len(peaks) // count
    end = min(len(peaks), max(1, math.ceil(len(starts) * len(peaks) / count)))
    loud = np.maximum.reduceat(peaks[:end], starts) / top
    # Ignore residual noise and treat sustained notes as occupied cells.
    occupancy = np.clip((loud - .045) / .40, 0, 1)
    dst, src, v = _mapping(t, cells, len(occupancy))
    result = np.zeros(cells, np.float32)
    np.maximum.at(result, dst, occupancy[src] * v)
    return result


@dataclass
class View:
    onset: np.ndarray
    kick: np.ndarray
    power: np.ndarray
    notes: np.ndarray
    observed: np.ndarray


def _view(t, cells):
    fp = ear.listen(t.row['path'], t.source, pitch=t.pitch)
    if fp is None or t.duration <= 0:
        return None
    dst, src, vel = _mapping(t, cells, len(fp.onsets))
    onset, kick, valid = np.zeros((3, cells), np.float32)
    power = np.zeros((cells, 5), np.float32)
    notes = np.zeros((cells, 12), np.float32)
    # Gaps between triggers are known silence. Cells past the decoded
    # prefix of an event are unknown, even if a second trigger overlaps.
    valid.fill(1)
    span = min(cells, max(1, round(4 * t.duration)))
    if span > len(fp.onsets):
        for start, _ in t.events:
            valid[start + len(fp.onsets):start + span] = 0
    np.maximum.at(onset, dst, fp.onsets[src] * vel)
    np.maximum.at(kick, dst, fp.kicks[src] * vel)
    np.maximum.at(power, dst, fp.power[src] * vel[:, None])
    if t.role in _TONAL:
        confidence = np.clip((fp.tonal[src] - .32) * 1.65, 0, 1)
        confidence *= np.minimum(1, fp.power[src].max(axis=1) * 3) * vel
        chroma = np.roll(fp.chroma, t.pitch, axis=1) if t.pitch else fp.chroma
        np.add.at(notes, dst, chroma[src] * confidence[:, None])
    unknown = valid == 0
    onset[unknown] = kick[unknown] = 0
    power[unknown] = notes[unknown] = 0
    return View(onset, kick, power, notes, valid)


def _views(tracks, cells, cancelled):
    """Overlap independent file reads without sharing a DB connection.

    Keep at most one batch in flight. Return in shortlist order regardless
    of I/O timing so a fixed seed is reproducible on a cold disk too.
    """
    for i in range(0, len(tracks), _WORKERS):
        if cancelled and cancelled():
            return
        batch = tracks[i:i + _WORKERS]
        if len(batch) == 1:
            yield batch[0], _view(batch[0], cells)
            continue
        tasks = [_READERS.submit(_view, t, cells) for t in batch]
        try:
            for t, task in zip(batch, tasks):
                if cancelled and cancelled():
                    return
                yield t, task.result()
        finally:
            for task in tasks:
                task.cancel()


def _drum(t):
    return t.role == 'groove' or t.category == 'kick'


def _event_mask(t, cells):
    # Without a usable waveform we know the trigger times, not the spectrum.
    active = np.zeros(cells, bool)
    span = max(1, round(t.duration * 4))
    for start, velocity in t.events:
        if velocity * t.gain > _AUDIBLE:
            active[start:start + span] = True
    return active


def _references(references, roles):
    def order(ref):
        priority, t, _ = ref
        return (-priority, str(t.row['path']), t.events, t.pitch, t.source, t.duration,
                t.pan, t.gain, t.role or '', t.category or '')

    pending = sorted((r for r in references if r[0] > _AUDIBLE), key=order)
    if len(pending) <= _REFERENCE_LIMIT:
        return pending, []
    selected, covered = [], {}

    def take(index):
        ref = pending.pop(index)
        selected.append(ref)
        _, t, active = ref
        if t.role in covered:
            covered[t.role] |= active
        else:
            covered[t.role] = active.copy()

    # Preserve each important role before adding layers of the same part.
    for role in roles:
        for i, (_, t, _) in enumerate(pending):
            if t.role == role or (role == 'groove' and _drum(t)):
                take(i)
                break

    def rank(index):
        priority, t, active = pending[index]
        # Keep bass in complementary sections even under louder full-length
        # layers. For other parts favour audible extensions of a chosen role.
        if t.role in covered:
            extra = np.count_nonzero(active & ~covered[t.role])
        else:
            extra = np.count_nonzero(active) if t.role in _BASS else 0
        return (t.role in _BASS and extra > 0, priority * (1 + extra / active.size))

    while len(selected) < _REFERENCE_LIMIT:
        take(max(range(len(pending)), key=rank))
    return selected, pending


def _lock(bass, kicks, both):
    """Reward a shared pulse or answering offbeats. A drone has no pulse."""
    b, k = np.maximum(bass - .19, 0) * both, np.maximum(kicks - .20, 0) * both
    if np.count_nonzero(b > .10) < 2 or np.count_nonzero(k > .10) < 2:
        return None
    norm = float(np.linalg.norm(b) * np.linalg.norm(k))
    same = float(b @ k) / norm
    reply = max(float(b[2:] @ k[:-2]), float(k[2:] @ b[:-2])) / norm
    brush = max(float(b[1:] @ k[:-1]), float(k[1:] @ b[:-1])) / norm
    # Preference for deliberate interlock rather than lots of generic attacks.
    return min(1., max(same, .65 * reply) - .4 * max(0., brush - same))


def _harmonic(a, b):
    weights = a.sum(axis=1) * b.sum(axis=1)
    weight = float(weights.sum())
    if weight < 1.2 or np.count_nonzero(weights > .05) < 2:
        return None
    signed = ((a @ _AFFINITY) * b).sum(axis=1)
    # Penalise repeated local clashes, even if averages across a bar agree.
    bad = float(np.minimum(0., signed + .12 * weights).sum())
    strength = min(1., weight / (.35 * max(1., float(a.sum()))))
    return strength * max(-1., min(1., (float(signed.sum()) + .35 * bad) / weight))


class Scene:
    """A bounded set of detailed references plus every audible track's envelope."""
    def __init__(self, tracks, tempo, length, group, usable, cancelled=None):
        self.tempo, self.length, self.cells = tempo, length, length * 4
        self.group, self.anchors = group, []
        self.load = np.zeros(self.cells, np.float32)
        self.tonal = np.zeros((self.cells, 12), np.float32)
        self.occupied = {}
        self.by_category = {}
        # Free space requires all audible parts to be known. A conflict
        # measured on even one part remains evidence in an incomplete mix.
        self._fully_known = np.ones(self.cells, np.float32)
        self._any_known = np.zeros(self.cells, np.float32)
        valid = []
        for t in tracks:
            if cancelled and cancelled():
                break
            if not t.row or not usable(t.row):
                if t.priority > _AUDIBLE:
                    self._fully_known[_event_mask(t, self.cells)] = 0
                continue
            envelope = _envelope(t, self.cells)
            if envelope is None:
                valid.append((t.priority, t, _event_mask(t, self.cells)))
                continue
            weighted = envelope * min(1.2, _level(t))
            valid.append((t.priority, t, weighted > _AUDIBLE))
            self.load += weighted
            for table, key in ((self.occupied, t.role), (self.by_category, t.category)):
                if key not in table:
                    table[key] = np.zeros(self.cells, np.float32)
                table[key] += weighted
        self.density = float(np.mean(self.load))
        # Estimate the effective number of layers of this role. A single
        # quiet accent should not close off the role for an entire section.
        self.layers = {role: float(values.mean()) for role, values in self.occupied.items()}
        self.crowded = max(self.density, float(np.percentile(self.load, 75))) >= 4.25
        self._pending = valid

    def analyse(self, cancelled):
        # Bound decoder work independently of track count.
        priority = {'bass': ('groove', 'low', 'chords', 'mid', 'line'),
                    'drums': ('low', 'groove', 'mid', 'top'),
                    'melody': ('chords', 'low', 'line', 'arp', 'vox', 'mid'),
                    'vocal': ('chords', 'line', 'vox', 'low', 'arp'),
                    'fx': ('bed', 'low', 'chords', 'groove')}.get(self.group, ())
        selected, omitted = _references(self._pending, priority)
        for _, _, active in omitted:
            self._fully_known[active] = 0
        tracks = [t for _, t, _ in selected]
        for (_, _, active), (t, view) in zip(selected, _views(tracks, self.cells, cancelled)):
            if view is None:
                self._fully_known[active] = 0
                continue
            self._fully_known *= view.observed
            np.maximum(self._any_known, view.observed, out=self._any_known)
            level = min(1.4, _level(t))
            self.anchors.append((t, view, level))
            if t.role in _TONAL:
                self.tonal += view.notes * level * (1.25 if t.role in ('low', 'chords') else 1.)

    def advice(self):
        if self.crowded:
            return '多轨持续重叠，建议先留白，或用短音替换已有声部。'
        roles = {'bass': ('low', 'mid'), 'melody': ('chords', 'line', 'arp'),
                 'vocal': ('vox', 'chop'), 'drums': ('groove', 'top'), 'fx': ('bed',)}.get(self.group, ())
        busy = [r for r in roles if r in self.occupied and self.occupied[r].mean() > .45]
        if len(busy) >= 2 or ('low' in busy and self.occupied['low'].mean() > 1.2):
            return '同类声部已占用较多拍位，建议替换试听，或错开段落。'
        return ''

    def comparisons(self, rows, cancelled):
        tracks = [track(dict(beats=row['beats']), row, self.tempo, self.length,
                        row['effectiveTempo'], row['pitch'], row['role'], row['category']) for row in rows]
        if not self.anchors:
            for t in tracks:
                yield self.compare(t, None)
            return
        for t, v in _views(tracks, self.cells, cancelled):
            yield self.compare(t, v)

    def compare(self, t, v):
        env = _envelope(t, self.cells)
        evidence, hints, score = {}, [], 0.
        if env is not None and np.any(env):
            fill = float(env.mean())
            evidence['coverage'] = round(fill, 3)
            table, key = ((self.by_category, t.category) if t.role in ('hit', 'top', 'accent')
                          else (self.occupied, t.role))
            if key in table:
                overlap = float(env @ np.minimum(table[key], 1)) / max(1., float(env.sum()))
                score -= overlap * (18 if t.role in _TONAL or t.role == 'groove' else 8)
                evidence['roleOverlap'] = round(overlap, 3)
                if overlap > .70 and t.role in _TONAL:
                    hints.append('同声部重叠，建议替换')
            if self.crowded:
                busy = float(np.mean(env * np.clip(self.load / 5, 0, 1)))
                score -= 26 * busy
                if busy < .19 and fill < .42:
                    hints.append('短促留白' if t.duration <= 2 else '避开密集拍位')
        if v is None:
            return score, hints, evidence
        harmonic = _harmonic(v.notes, self.tonal) if t.role in _TONAL else None
        if harmonic is not None:
            score += 32 * harmonic
            evidence['harmony'] = round(harmonic, 3)
            if harmonic >= .32:
                hints.append('分拍音高相合')
            elif harmonic < -.14:
                hints.insert(0, '局部音高冲突')
        energy = np.zeros_like(v.power)
        rhythms = []
        sustained = 0.
        for ref, other, gain in self.anchors:
            # A centred candidate overlaps less with a hard-panned part.
            pan = 1. - .34 * abs(ref.pan)
            bands = other.power * (gain * pan)
            if ref.role in _BASS and not _drum(t):
                # Relative share alone misses a loud, bright mid-bass with a
                # continuous sub underneath it. Compare sub amplitudes on
                # simultaneous cells, counting only measured time. Ignore
                # isolated attacks and avoid multiplying penalties per track.
                both = v.observed * other.observed
                common = np.minimum(bands[:, 0], v.power[:, 0] * _level(t))
                pressure = np.clip((common - .20) / .46, 0., 1.) * both
                run = np.minimum(pressure[1:], pressure[:-1])
                joint = float(run.sum()) / max(4., float((both[1:] * both[:-1]).sum()))
                sustained = max(sustained, joint)
            if (t.role in _BASS and _drum(ref)) or (_drum(t) and ref.role in _BASS):
                bass, drum = (v, other) if t.role in _BASS else (other, v)
                lock = _lock(bass.onset, drum.kick, bass.observed * drum.observed)
                if lock is not None and gain > .06:
                    rhythms.append((lock, gain))
                    # A shared short kick attack is intentional. Only relax
                    # its first cell, never a tail or a second bass layer.
                    if lock > .44:
                        attack = np.clip(1.25 * np.minimum(bass.onset, drum.kick), 0., 1.)
                        bands[:, :2] *= (1. - .65 * attack[:, None])
            energy += bands ** 2
        if rhythms:
            lock = sum(s * g for s, g in rhythms) / sum(g for _, g in rhythms)
            score += 23 * (lock - .22) * min(1., sum(g for _, g in rhythms) / .5)
            evidence['groove'] = round(lock, 3)
            if lock > .44:
                hints.append('鼓与贝斯起音呼应')
        if sustained > .01:
            evidence['sustainedSub'] = round(sustained, 3)
            score -= 34 * sustained
            if sustained > .35:
                hints.insert(0, '持续低频与贝斯重叠')
        # Missing audio cannot establish that the candidate has space.
        share = v.power ** 2 * v.observed[:, None]
        total = float(share.sum())
        per_cell = share.sum(axis=1)
        if total > 1e-5 and float(per_cell @ self._any_known) > 1e-5:
            conflict = share * np.minimum(1., np.sqrt(energy))
            overlap, low = float(conflict.sum()) / total, float(conflict[:, 0].sum()) / total
            evidence.update(bandOverlap=round(overlap, 3), subOverlap=round(low, 3))
            score -= 17 * overlap + 19 * low
            known_coverage = float(per_cell @ self._fully_known) / total
            if env is not None and env.sum() > 0:
                known_coverage = min(known_coverage, float(env @ v.observed) / float(env.sum()))
            evidence['knownCoverage'] = round(known_coverage, 3)
            if low > .48 and sustained <= .35:
                hints.append('低频同时占用较多')
            elif (overlap < .13 and sustained < .10 and np.any(energy)
                  and known_coverage >= .60):
                hints.append('频段重叠少')
        return score, hints, evidence
