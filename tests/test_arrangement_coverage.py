"""Bounded reference selection and conservative claims about spectral space."""
import unittest
from unittest.mock import patch

import numpy as np

from test_arrangement import Sounds, STEP, tone
import arrangement
import ear


class ReferenceCoverage(unittest.TestCase):
    def setUp(self):
        self.audio = {}
        self.reads = []

        def listen(path, *args, **kwargs):
            self.reads.append(path)
            return self.audio[path]

        self.enterContext(patch.object(ear, 'listen', listen))

    def clip(self, path, role='accent', band=4, gain=.8, offset=0, beats=16):
        size = beats * 4
        power = np.zeros((size, 5), np.float32)
        power[:, band] = 1
        zero = np.zeros(size, np.float32)
        self.audio[path] = ear.Fingerprint(zero, zero, power, np.zeros((size, 12), np.float32), zero)
        return arrangement.track(dict(gain=gain, offset=offset, beats=beats, repeat=0),
            dict(path=path, wave=bytes([100]) * 240), 120, 16, 120, 0, role, 'test')

    def scene(self, tracks, group='bass', cancelled=None):
        self.reads.clear()
        scene = arrangement.Scene(tracks, 120, 16, group, lambda row: row['path'] != 'offline')
        scene.analyse(cancelled)
        self.assertLessEqual(len(self.reads), 8)
        return scene

    def compare(self, scene, band=0, offset=0, beats=16):
        t = self.clip('probe', 'mid', band, offset=offset, beats=beats)
        return scene.compare(t, arrangement._view(t, scene.cells))

    def test_duplicate_early_basses_cannot_evict_late_bass(self):
        # Same sample, different offsets. Several tracks are exact duplicates.
        tracks = [self.clip('a', 'low', 0, .8, beats=8) for _ in range(9)]
        tracks += [self.clip(str(i), gain=.9) for i in range(22)]
        tracks.append(self.clip('a', 'low', 0, .7, offset=8, beats=8))
        for order in (tracks, tracks[::-1]):
            scene = self.scene(order)
            self.assertEqual(len(self.reads), 8)
            _, hints, evidence = self.compare(scene, offset=8, beats=8)
            self.assertGreater(evidence['subOverlap'], .90)
            self.assertIn('持续低频与贝斯重叠', hints)
            self.assertNotIn('频段重叠少', hints)

    def test_non_bass_extensions_are_stable_and_do_not_invent_sub(self):
        tracks = [self.clip(str(i)) for i in range(20)]
        tracks += [self.clip('a', 'line', 2, .75, beats=8),
                   self.clip('b', 'line', 2, .75, offset=8, beats=8)]
        def evaluate(order):
            scene = self.scene(order, 'melody')
            refs = [t.row['path'] for t, _, _ in scene.anchors]
            _, hints, evidence = self.compare(scene, 2, offset=8, beats=8)
            self.assertEqual(evidence['bandOverlap'], 1.)
            self.assertEqual(evidence['subOverlap'], 0.)
            self.assertNotIn('sustainedSub', evidence)
            return refs, hints, evidence
        self.assertEqual(evaluate(tracks), evaluate(tracks[::-1]))

    def test_omitted_waveform_only_limits_its_audible_half(self):
        late = self.clip('omitted', band=0, gain=.45)
        late.row['wave'] = bytes(120) + bytes([100]) * 120
        scene = self.scene([late] + [self.clip(str(i)) for i in range(8)])
        self.assertNotIn('omitted', self.reads)
        for start, duration, known in ((0, 8, 1.), (0, 16, .5), (8, 8, 0.)):
            _, hints, evidence = self.compare(scene, offset=start, beats=duration)
            self.assertEqual(evidence['knownCoverage'], known)
            self.assertEqual(evidence['subOverlap'], 0.)
            self.assertEqual('频段重叠少' in hints, known == 1.)

    def test_failed_read_leaves_an_observed_conflict_intact(self):
        missing = self.clip('bad', 'low', 0, offset=8, beats=8)
        self.audio['bad'] = None
        for band in (4, 0):
            scene = self.scene([missing, self.clip('valid', 'low', band)])
            _, hints, evidence = self.compare(scene)
            self.assertEqual(evidence['knownCoverage'], .5)
            self.assertEqual(evidence['subOverlap'], 1. if band == 0 else 0.)
            self.assertEqual('持续低频与贝斯重叠' in hints, band == 0)
            self.assertNotIn('频段重叠少', hints)

    def test_missing_peak_index_falls_back_to_trigger_times(self):
        missing = arrangement.track(dict(gain=.6, beats=.25, steps=[1, 0, 0, 0] * 4),
            dict(path='bad'), 120, 16, 120, 0, 'low', 'bass')
        self.audio['bad'] = None
        scene = self.scene([missing, self.clip('ok')])
        self.assertEqual(self.compare(scene)[2]['knownCoverage'], .75)

    def test_unusable_tracks_are_never_decoded(self):
        missing = self.clip('offline', 'low', 0, beats=8)
        unknown = self.clip('unknown', 'low', 0, offset=8, beats=8)
        unknown.row = {}
        scene = self.scene([missing, unknown, self.clip('ok')])
        self.assertEqual(self.reads, ['ok'])
        _, hints, evidence = self.compare(scene)
        self.assertEqual(evidence['knownCoverage'], 0.)
        self.assertEqual(evidence['subOverlap'], 0.)
        self.assertNotIn('频段重叠少', hints)
        empty = self.scene([missing, unknown])
        row = dict(path='probe', beats=16, effectiveTempo=120, pitch=0, role='low', category='bass')
        self.assertEqual(next(empty.comparisons([row], None)), (0., [], {}))
        self.assertEqual(self.reads, [])

    def test_inaudible_track_does_not_close_a_known_gap(self):
        scene = self.scene([self.clip('quiet', 'low', 0, gain=.01), self.clip('ok')])
        self.assertEqual(self.reads, ['ok'])
        _, hints, evidence = self.compare(scene)
        self.assertEqual(evidence['knownCoverage'], 1.)
        self.assertIn('频段重叠少', hints)

    def test_cancel_before_decoder_submission(self):
        self.scene([self.clip(str(i)) for i in range(24)], cancelled=lambda: True)
        self.assertEqual(self.reads, [])


class DecodedOrder(Sounds):
    def test_real_wav_analysis_preserves_the_late_bass_in_24_tracks(self):
        early, late = [dict(id=self.audio(tone(hz, 32), 'low', 'bass'), offset=offset,
                            beats=8, repeat=0, gain=.75) for hz, offset in ((65, 0), (70, 8))]
        others = [dict(id=self.audio(tone(550 + i * 12, 64), 'bed', 'ambient'),
                       repeat=0, gain=.8 if i < 7 else .22) for i in range(22)]
        probe = self.audio(np.r_[np.zeros(32 * STEP), tone(71, 32)], 'mid', 'bass')
        for active in ([early, *others, late], [late, *others, early]):
            row, = self.ask(active, group='bass')['items']
            self.assertEqual(row['id'], probe)
            self.assertGreater(row['evidence']['subOverlap'], .8)
            self.assertIn('持续低频', row['fit'])
            self.assertNotIn('频段重叠少', row['fit'])


if __name__ == '__main__':
    unittest.main()
