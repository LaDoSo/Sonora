"""Local acoustic references, independent of the current page of suggestions.

Only labels from the catalogue supply reference groups. A sound can be
close to several groups. Distance never creates a label or bypasses a filter.
"""
from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
import math

import numpy as np

from character import shape


# A family is a search preference. Every result keeps its original genre.
FAMILIES = {'heavy bass': ('heavy dubstep', 'tearout', 'riddim', 'dubstep')}


def _vector(sig, seconds, tempo):
    # Compare attack density per beat on loops. Long clips were indexed using
    # a bounded prefix, so never divide its onset count by the whole duration.
    units = max(.25, min(seconds, 16.) * (tempo or 60) / 60)
    return (math.sqrt(max(0., sig.low)), math.sqrt(max(0., sig.high)), sig.narrow,
            sig.crest, math.log1p(sig.hits / units),
            math.log1p(max(0, sig.attack - sig.lead)) if not tempo else sig.lead / 1000,
            min(1., (sig.end - sig.lead) / (1000 * min(16., seconds))))


@lru_cache(maxsize=4096)
def _pulse(wave, beats):
    """Accent pattern from the full indexed envelope, folded to one bar."""
    if not isinstance(wave, bytes) or len(wave) != 240 or not beats or beats % 4 or not 4 <= beats <= 32:
        return None
    # Keep the location of a rise, including the transition across a loop seam.
    a = np.frombuffer(wave, np.uint8).astype(np.float32)
    rise = np.maximum(a - np.roll(a, 1), 0)
    bins = np.rint(np.arange(240) * (beats / 60)).astype(int) % 16
    pattern = np.bincount(bins, weights=rise, minlength=16)
    pattern -= np.mean(pattern)
    norm = float(np.linalg.norm(pattern))
    return pattern / norm if norm > 55 else None


@dataclass
class Profile:
    centre: tuple
    scale: tuple
    trust: float
    pulse: object = None

    def proximity(self, sig, seconds, tempo):
        v = _vector(sig, seconds, tempo)
        # Bound outliers (e.g. a different release length on the same drum).
        distance = sum(min(3., abs(x - mu) / sd)
                       for x, mu, sd in zip(v, self.centre, self.scale)) / len(v)
        return self.trust * max(-10., 12. - 13. * distance)

    def rhythm(self, row):
        if self.pulse is None:
            return 0.
        p = _pulse(row['wave'], row['beats'])
        if p is None:
            return 0.
        return 7. * float(p @ self.pulse) * self.trust


def effective_tempo(source, target):
    """Use one half/double-time decision for ranking, profiles and playback."""
    if not source or source <= 0:
        return None, 1.0
    best, multiple, error = source, 1.0, abs(math.log(source / target))
    for scale in (2.0, .5):
        candidate = source * scale
        distance = abs(math.log(candidate / target))
        if distance < error - .08:
            best, multiple, error = candidate, scale, distance
    return best, multiple


def _bars(seconds, source, target):
    if not source or not 1 <= source <= 1200:
        return 0
    tempo, _ = effective_tempo(source, target)
    beats = seconds * tempo / 60.
    return round(beats) if abs(beats - round(beats)) < .08 else 0


def references(db, forms, where, params, target, cancelled):
    """Draw same-instrument, same-role references even when all are excluded.

    Use a bounded number of indexed shapes and only a handful of envelopes.
    This also works with pre-upgrade libraries, without writes or a rescan.
    """
    if not forms:
        return {}
    sql = f'''SELECT s.id,s.data,s.ident,s.category,s.kind,s.role,s.tempo,s.seconds
              FROM origins o CROSS JOIN signals s USING(id)
              WHERE o.style IN ({','.join('?' for _ in forms)}) AND ({where})
              AND s.role<>'skip' AND s.seconds BETWEEN .018 AND 120
              ORDER BY o.style, o.id LIMIT 4096'''
    groups = defaultdict(dict)
    for i, r in enumerate(db.execute(sql, [*forms, *params])):
        if not i % 128 and cancelled and cancelled():
            return {}
        k = r['category'], r['kind'], r['role']
        sig = shape(r['data'])
        if (not sig or sig.peak < -48 or sig.crest < 1 or sig.lead >= sig.end
                or not all(math.isfinite(v) for v in (sig.peak, sig.crest, sig.low, sig.high, sig.narrow))):
            continue
        group = groups[k]
        identity = (r['ident'], r['data'], r['seconds'])
        if identity in group:
            continue
        tempo = r['tempo'] if r['kind'] == 'loop' else None
        vector = _vector(sig, r['seconds'], effective_tempo(tempo, target)[0])
        group[identity] = (r['id'], vector, _bars(r['seconds'], tempo, target))

    result, samples = {}, {}
    for k, rows in groups.items():
        if len(rows) < 3:
            continue
        entries = list(rows.values())
        # Deterministic sampling across the catalogue, not just the first pack.
        if len(entries) > 128:
            entries = [entries[i] for i in np.linspace(0, len(entries) - 1, 128, dtype=int)]
        v = np.array([e[1] for e in entries])
        centre = np.median(v, axis=0)
        mad = np.median(np.abs(v - centre), axis=0)
        scale = np.maximum(mad * 1.48, (.12, .115, .14, 3.5, .32, .09 if k[1] == 'loop' else 1.2, .18))
        result[k] = Profile(tuple(map(float, centre)), tuple(map(float, scale)), min(1., len(entries) / 7))
        if k[1] == 'loop' and k[2] in ('groove', 'top', 'low', 'mid', 'arp', 'chords', 'line'):
            valid = [e for e in entries if e[2] and e[2] % 4 == 0 and 4 <= e[2] <= 32]
            for i in np.linspace(0, len(valid) - 1, min(16, len(valid)), dtype=int):
                clip, _, beats = valid[i]
                samples[clip] = k, beats
    if samples and not (cancelled and cancelled()):
        patterns = defaultdict(list)
        for i, wave in db.execute('SELECT id,wave FROM clips WHERE id IN (' +
                                  ','.join('?' for _ in samples) + ')', tuple(samples)):
            k, beats = samples[i]
            pulse = _pulse(wave, beats)
            if pulse is not None:
                patterns[k].append(pulse)
        for k, bars in patterns.items():
            if len(bars) >= 3:
                centre = np.mean(bars, axis=0)
                norm = float(np.linalg.norm(centre))
                # Diffuse accent patterns carry little genre evidence.
                if norm > max(.30, 1.1 / math.sqrt(len(bars))):
                    result[k].pulse = centre / max(.60, norm)
    return result
