"""Explicit trigger positions must agree across the audio and analysis paths."""
import unittest

import numpy as np
import soundfile as sf

import test_export_gain as audio
import arrangement
import stretch


def analyse(**settings):
    return arrangement.track(dict(beats=.25, **settings), {}, 120, 4, 120, 0, 'hit', 'kick')


class PositionsTests(unittest.TestCase):
    def setUp(self):
        # Reuse the real cache, meter and export fixture without starting a scanner.
        self.audio = audio.ExportGainTests()
        self.addCleanup(self.audio.doCleanups)
        self.audio.setUp()

    def test_absolute_frames_in_mix_and_track_export(self):
        beats = [0, .375, 1.125, 3.45]
        positions = [3.45, .375, 0, .375, .37500001, 1.125, 4, 6]
        t = self.audio.track(.5, positions=positions, steps=[1], offset=99, repeat=-1)
        bpm = 137.25
        q = dict(tracks=[t], scope=[t], bpm=bpm, bars=1)
        service = self.audio.service
        master = sf.read(service.export(q)['path'])[0]
        stem = sf.read(service.export(dict(q, tracksMode=True))['paths'][0])[0]
        np.testing.assert_array_equal(stem, master)
        expected = [round(beat * (stretch.RATE * 60 / bpm)) + 256 for beat in beats]
        self.assertEqual(np.flatnonzero(master[:, 0]).tolist(), expected)
        np.testing.assert_array_equal(master[expected, 0], .5)

    def test_overlap_meter_and_shared_gain(self):
        spec = dict(positions=[1, 0, 1], tail=audio.BEAT)
        self.audio.check_mix([self.audio.track(.75, **spec), self.audio.track(-.5, **spec)], 1.5)

    def test_silence_and_legacy_defaults(self):
        for positions in ([], [4, 12]):
            t = self.audio.track(.5, positions=positions, repeat=1)
            self.assertFalse(self.audio.check_mix([t], 0.).any())
            self.assertIsNone(analyse(positions=positions, repeat=1))
        self.assertEqual(analyse(offset=1, repeat=2).events, ((4, 1.), (12, 1.)))
        self.assertEqual(analyse(steps=[0, .5] + [0] * 14).events, ((1, .5),))

    def test_analysis_merges_cells_and_clamps_last_hit(self):
        track = analyse(positions=[3.99, .52, 0, .5, 3.75, 4], offset=8, steps=[1], repeat=1)
        self.assertEqual(track.events, ((0, 1.), (2, 1.), (15, 1.)))

    def test_invalid_lists_and_limit(self):
        t = self.audio.track(.5)
        for bad in (None, '1', [True], ['1'], [-.01], [float('nan')], [float('inf')],
                    [1e7], [0] * 513):
            with self.subTest(positions=str(bad)[:24]):
                with self.assertRaises(ValueError):
                    stretch.headroom([dict(t, positions=bad)], 120, 1)
                self.assertIsNone(analyse(positions=bad))
        self.assertEqual(stretch.headroom([dict(t, positions=[0] * 512)], 120, 1)['peak'], .5)


if __name__ == '__main__':
    unittest.main()
