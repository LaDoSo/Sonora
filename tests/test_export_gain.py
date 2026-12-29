"""The monitor, master, group stems and track files must share one gain."""
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ENGINE = Path(__file__).resolve().parents[1] / 'engine'
sys.path.insert(0, str(ENGINE))

import server  # noqa: E402
import stretch  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


LSB = 2 ** -23
BPM = 150
BEAT = stretch.RATE * 60 // BPM


class ExportGainTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        # Use the real cache validator and export methods without starting the
        # library scanner or touching a user database.
        self.service = s = server.Service.__new__(server.Service)
        s.cache = Path(tmp.name) / 'Preview'
        s.cache.mkdir()
        s.exports = Path(tmp.name) / 'Exports'
        s.locks = [threading.Lock()]
        s.level_lock = threading.Lock()
        s.export_lock = threading.Lock()
        s.last_headroom = None
        self.seq = 0

    def track(self, amplitude, group='drums', *, tail=None, **kwargs):
        self.seq += 1
        path = self.service.cache / f'{self.seq}.wav'
        data = np.zeros((512 + (tail or 0), 2), np.float32)
        data[256] = amplitude
        if tail:
            data[256 + tail] = amplitude
        sf.write(path, data, stretch.RATE, subtype='PCM_24')
        meta = dict(frames=len(data), sample_rate=stretch.RATE,
                    duration=len(data) / stretch.RATE, beats=len(data) / BEAT,
                    peak=abs(amplitude), output_gain=1)
        path.with_suffix('.json').write_text(json.dumps(meta), 'utf8')
        return dict(path=str(path), group=group, **kwargs)

    def check_mix(self, tracks, peak):
        q = dict(tracks=tracks, scope=tracks, bpm=BPM, bars=1)
        level = self.service.headroom(q)
        expected = .8 / peak if peak > .8 else 1.
        self.assertAlmostEqual(level['peak'], peak)
        self.assertAlmostEqual(level['output_gain'], expected)
        master = self.service.export(q)
        self.assertAlmostEqual(master['output_gain'], expected)
        reference, rate = sf.read(master['path'])
        self.assertEqual(rate, stretch.RATE)
        self.assertEqual(reference.shape, (4 * BEAT, 2))
        groups = {t['group'] for t in tracks}
        for mode, count in [('tracksMode', len(tracks)), ('stems', len(groups))]:
            export = self.service.export(dict(q, **{mode: True}))
            self.assertEqual(len(export['paths']), count)
            self.assertAlmostEqual(export['output_gain'], expected)
            total = np.zeros_like(reference)
            for path in export['paths']:
                data, rate = sf.read(path)
                self.assertEqual(rate, stretch.RATE)
                self.assertEqual(data.shape, reference.shape)
                self.assertLessEqual(abs(data).max(), .8 + LSB)
                total += data
            # Each PCM24 file can contribute up to one quantization step.
            self.assertLessEqual(abs(total - reference).max(), (count + 1) * LSB)
        return reference

    def test_placed_hit_only_once_over_repeating_loop(self):
        # Each fixture's transient is 256 frames into the sample. At 120 BPM
        # beat three begins exactly one second into the arrangement.
        loop = self.track(.5, repeat=4)
        hit = self.track(.25, offset=2, repeat=0)
        q = dict(tracks=[loop, hit], scope=[loop, hit], bpm=120, bars=2)
        master, rate = sf.read(self.service.export(q)['path'])
        tracks = self.service.export(dict(q, tracksMode=True))['paths']
        self.assertEqual(len(tracks), 2)
        self.assertEqual(rate, 44100)

        def attacks(wav):
            return (np.flatnonzero(abs(wav[:, 0]) > .1) - 256).tolist()

        self.assertEqual(attacks(master), [0, 44100, 88200])
        self.assertCountEqual([attacks(sf.read(p)[0]) for p in tracks], [[0, 88200], [44100]])

    def test_opposite_polarities_within_one_group(self):
        tracks = [self.track(.875, gain=1.5), self.track(-.625, gain=1.5)]
        master = self.check_mix(tracks, 1.3125)
        self.assertAlmostEqual(master[256, 0], .375 * .8 / 1.3125, delta=LSB)

    def test_group_can_exceed_track_and_master_peaks(self):
        self.check_mix([self.track(.625), self.track(.5), self.track(-.75, 'fx')], 1.125)

    def test_master_can_exceed_group_and_track_peaks(self):
        self.check_mix([self.track(.625), self.track(.5, 'fx')], 1.125)

    def test_overlapping_steps_with_velocity_and_pan(self):
        spec = dict(tail=BEAT // 4, steps=[.5, 1] + [0] * 14, pan=1, gain=1.5)
        self.check_mix([self.track(.5, **spec), self.track(-.375, **spec)], 2.25)

    def test_overlapping_repeats(self):
        spec = dict(tail=BEAT, repeat=1, offset=.5)
        self.check_mix([self.track(.75, **spec), self.track(-.5, **spec)], 1.5)

    def test_overlap_across_metering_block_boundary(self):
        # The two hits coincide after the 65536-frame boundary. The second
        # velocity scales more frames than the first carry-over in that block.
        spec = dict(tail=BEAT // 4, steps=[0] * 14 + [.5, .75])
        self.check_mix([self.track(.875, **spec), self.track(-.75, **spec)], 1.09375)

    def test_loudest_isolated_step_can_be_cut_off(self):
        spec = dict(steps=[.5] + [0] * 14 + [1], offset=.24)
        self.check_mix([self.track(.875, **spec), self.track(-.75, **spec)], .4375)

    def test_quiet_mix_ignores_muted_and_clipped_events(self):
        self.check_mix([self.track(.25), self.track(.875, gain=0),
                        self.track(.875, offset=3.99), self.track(.875, steps=[0] * 16),
                        self.track(.875, gain=1.5, offset=4)], .25)

    def test_32_tracks_in_six_groups(self):
        groups = ('drums', 'bass', 'melody', 'fx', 'vocal', 'other')
        tracks = [self.track(value, groups[pair % len(groups)], gain=1.5)
                  for pair in range(16) for value in (.875, -.859375)]
        self.check_mix(tracks, 1.3125)


if __name__ == '__main__':
    unittest.main()
