"""Offline audio fixtures for beat-aligned recommendation measurements."""
from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import ear  # noqa: E402


class EarTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(ear._cached.cache_clear)
        self.path = Path(temp.name) / '波形.wav'

    def measure(self, x, rate=44100, bpm=120, beats=16):
        sf.write(self.path, x, rate, subtype='FLOAT')
        ear._cached.cache_clear()
        fp = ear.listen(self.path, bpm, beats)
        self.assertIsInstance(fp, ear.Fingerprint)
        n = len(fp.onsets)
        self.assertTrue(1 <= n <= 64)
        for a, shape in zip(fp, ((n,), (n,), (n, 5), (n, 12), (n,))):
            self.assertEqual(a.shape, shape)
            self.assertEqual(a.dtype, np.float32)
            self.assertFalse(a.flags.writeable)
            self.assertTrue(np.all((a >= 0) & (a <= 1)))
        mass = fp.chroma.sum(axis=1)
        self.assertTrue(np.all((mass == 0) | np.isclose(mass, 1)))
        return fp

    def test_deep_bass_is_stable_across_sample_rates(self):
        for rate in (8000, 44100, 48000, 96000):
            for hz, note in ((32.703, 0), (41.203, 4), (55., 9)):
                with self.subTest(rate=rate, hz=hz):
                    t = np.arange(rate) / rate
                    fp = self.measure(.5 * np.sin(2 * np.pi * hz * t), rate)
                    self.assertGreater(fp.power[:, 0].mean(), .85)
                    self.assertGreater(fp.chroma[:, note].mean(), .95)
                    self.assertGreater(fp.tonal.mean(), .85)
                    self.assertLess(fp.kicks[1:].max(), .12)

    def test_chord_retains_all_three_pitch_classes_and_stereo(self):
        t = np.arange(48000) / 48000
        c, e, g = (.25 * np.sin(2 * np.pi * f * t) for f in (261.6256, 329.6276, 391.9954))
        for x in (np.column_stack((c + e, g)), np.column_stack((c, -c))):
            fp = self.measure(x, 48000)
            self.assertGreater(fp.tonal.mean(), .8)
            self.assertLess(fp.kicks.max(), .2)
            self.assertLess(fp.onsets[1:].max(), .15)
            if np.allclose(x[:, 0], -x[:, 1]):
                self.assertGreater(fp.chroma[:, 0].mean(), .98)
            else:
                chord = fp.chroma[:, [0, 4, 7]].mean(axis=0)
                self.assertGreater(chord.min(), .24)
                self.assertGreater(chord.sum(), .98)

    def test_downbeat_and_offset_kicks_follow_source_tempo(self):
        for bpm in (120, 150, 174):
            for offset in (0, 1, 2, 3):
                with self.subTest(bpm=bpm, offset=offset):
                    t = np.arange(round(44100 * 240 / bpm)) / 44100
                    phase = (t - offset * 15 / bpm) % (60 / bpm)
                    x = np.where(phase < .08, np.exp(-25 * phase) * np.sin(2 * np.pi * 60 * phase), 0)
                    fp = self.measure(x, bpm=bpm)
                    self.assertEqual(len(fp.kicks), 16)
                    expected = np.arange(offset, 16, 4)
                    for a in (fp.onsets, fp.kicks):
                        np.testing.assert_array_equal(np.flatnonzero(a > .48), expected)

    def test_multiple_bands_share_one_level_reference(self):
        t = np.arange(12000) / 48000
        tones = [.4 * np.sin(2 * np.pi * f * t) for f in (55, 200, 500, 2000, 6500)]
        fp = self.measure(np.concatenate(tones + [tones[2] * .25, t * 0]), 48000)
        np.testing.assert_array_equal(fp.power[:10:2].argmax(axis=1), np.arange(5))
        self.assertAlmostEqual(float(fp.power.max()), 1)
        self.assertAlmostEqual(float(fp.power[10, 2] / fp.power[4, 2]), .25, delta=.04)
        self.assertFalse(fp.power[-2:].any())
        self.assertFalse(fp.tonal[-2:].any())

    def test_pitch_changes_band_distribution_but_keeps_source_chroma(self):
        for rate in (16000, 44100, 48000):
            t = np.arange(rate // 2) / rate
            tones = [.4 * np.sin(2 * np.pi * hz * t) for hz in (86, 175, 540, 2800, 5200)]
            source = self.measure(np.concatenate(tones), rate)
            self.assertIs(ear.listen(self.path, 120, pitch=0), source)
            np.testing.assert_array_equal(source.power[2::4].argmax(axis=1), np.arange(5))
            for pitch, bands in ((12, [1, 2, 3, 4, 4]), (-12, [0, 0, 1, 3, 3]), (5, [1, 1, 2, 3, 4])):
                with self.subTest(rate=rate, pitch=pitch):
                    fp = ear.listen(self.path, 120, pitch=pitch)
                    self.assertIs(ear.listen(self.path, 120, 16, pitch), fp)
                    np.testing.assert_array_equal(fp.power[2::4].argmax(axis=1), bands)
                    np.testing.assert_array_equal(fp.chroma, source.chroma)
                    self.assertFalse(any(a.flags.writeable for a in fp))

    def test_transposition_changes_low_attack_strength_on_the_same_beats(self):
        for rate in (16000, 44100, 48000):
            phase = (np.arange(2 * rate) / rate) % .5
            env = np.where(phase < .125, np.exp(-14 * phase), 0)
            for hz, pitch in ((88, 12), (175, -12)):
                with self.subTest(rate=rate, hz=hz):
                    source = self.measure(env * np.sin(2 * np.pi * hz * phase), rate)
                    shifted = ear.listen(self.path, 120, pitch=pitch)
                    low, high = (source, shifted) if pitch > 0 else (shifted, source)
                    for strength in (low.onsets, high.onsets, low.kicks):
                        np.testing.assert_array_equal(np.flatnonzero(strength > .5), [0, 4, 8, 12])
                    self.assertLess(high.kicks.max(), .4)
                    self.assertGreater(low.power[::4, 0].min(), .9)
                    self.assertLess(high.power[::4, 0].max(), .2)

    def test_pitch_rejects_invalid_semitones_before_decoding(self):
        sf.write(self.path, np.ones(44100) * .1, 44100)
        with patch.object(ear, 'open_read', wraps=ear.open_read) as reader:
            for bad in (None, '1', False, True, 0., 1.5, float('nan'), -13, 13):
                with self.subTest(pitch=bad):
                    self.assertIsNone(ear.listen(self.path, 120, pitch=bad))
            reader.assert_not_called()

    def test_clicks_and_high_tones_do_not_score_as_kicks(self):
        x = np.zeros(48000)
        x[::12000] = .8
        fp = self.measure(x, 48000)
        np.testing.assert_array_equal(np.flatnonzero(fp.onsets > .4), [0, 2, 4, 6])
        self.assertLess(fp.kicks.max(), .15)
        self.assertLess(fp.tonal.mean(), .05)
        fp = self.measure(.4 * np.sin(2 * np.pi * 6500 * np.arange(48000) / 48000), 48000)
        self.assertLess(fp.kicks.max(), .05)
        self.assertLess(fp.tonal.mean(), .05)

    def test_noise_and_silence_are_not_confident_notes(self):
        noise = np.random.default_rng(11).normal(0, .1, 96000)
        spectrum = np.fft.rfft(noise)
        hz = np.fft.rfftfreq(len(noise), 1 / 48000)
        for x in (noise, np.fft.irfft(spectrum / np.sqrt(np.maximum(hz, 20))),
                  np.fft.irfft(spectrum * (hz < 200))):
            self.assertLess(self.measure(x, 48000).tonal.mean(), .2)
        for a in self.measure(np.zeros(32000), 32000):
            self.assertFalse(a.any())

    def test_short_clip_fractional_beats_and_partial_tail(self):
        self.assertEqual(len(self.measure(np.zeros(1)).power), 1)
        self.assertEqual(len(self.measure(np.zeros(44100 + 200)).power), 9)
        self.assertEqual(len(self.measure(np.zeros(44100), beats=1).power), 4)
        self.assertEqual(len(self.measure(np.zeros(44100), beats=1.25).power), 5)
        self.assertEqual(len(self.measure(np.zeros(44100), beats=.5).power), 2)
        t = np.arange(12000) / 48000
        x = np.where(t < .08, np.sin(2 * np.pi * 60 * t), 0)
        fp = self.measure(x, 48000)
        self.assertEqual(len(fp.power), 2)
        self.assertFalse(fp.power[1].any())
        self.assertFalse(fp.chroma[1].any())

    def test_prefix_is_bounded_and_actual_decoded_frames_win(self):
        self.path.write_bytes(b'fixture')
        with patch.object(ear, 'open_read') as reader:
            stream = reader.return_value.__enter__.return_value
            stream.samplerate, stream.channels = 48000, 2
            stream.read.return_value = np.zeros((24000, 2), np.float32)
            fp = ear.listen(self.path, 60, 48)
            self.assertEqual(len(fp.power), 2)
            self.assertEqual(stream.read.call_args.args[0], 8 * 48000)
            ear.listen(self.path, 240, 48)
            self.assertEqual(stream.read.call_args.args[0], 4 * 48000)
            ear.listen(self.path, 120, 1.25)
            self.assertEqual(stream.read.call_args.args[0], 30000)
            with patch.object(ear, '_MAX_SECONDS', .25):
                ear.listen(self.path, 120, 1.25)
                self.assertEqual(stream.read.call_args.args[0], 12000)

    def test_cache_respects_file_identity_stat_timing_and_parameters(self):
        sf.write(self.path, np.ones(44100) * .1, 44100)
        with patch.object(ear, 'open_read', wraps=ear.open_read) as reader:
            first = ear.listen(self.path, 120)
            self.assertIs(ear.listen(str(self.path), 120.), first)
            self.assertIsNot(ear.listen(self.path, 120, 1), first)
            self.assertIsNot(ear.listen(self.path, 90), first)
            st = self.path.stat()
            os.utime(self.path, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))
            newer = ear.listen(self.path, 120)
            self.assertIsNot(newer, first)
            st = self.path.stat()
            sf.write(self.path, np.zeros(22050), 44100)
            os.utime(self.path, ns=(st.st_atime_ns, st.st_mtime_ns))
            self.assertEqual(len(ear.listen(self.path, 120).onsets), 4)
            self.assertEqual(reader.call_count, 5)
            self.path.unlink()
            self.assertIsNone(ear.listen(self.path, 120))

    def test_bad_or_missing_files_and_invalid_timing_fall_back(self):
        for bad in (None, self.path, self.path.parent, 'bad\x00path'):
            self.assertIsNone(ear.listen(bad, 120))
        for payload in (b'', b'not a wave file'):
            self.path.write_bytes(payload)
            self.assertIsNone(ear.listen(self.path, 120))
        sf.write(self.path, np.array([np.nan, np.inf, 0.]), 44100, subtype='FLOAT')
        self.assertIsNone(ear.listen(self.path, 120))
        sf.write(self.path, np.zeros(4000), 44100)
        for bad in (None, 'bad', 0, -1, float('inf'), float('nan')):
            self.assertIsNone(ear.listen(self.path, bad))
            self.assertIsNone(ear.listen(self.path, 120, bad))


if __name__ == '__main__':
    unittest.main()
