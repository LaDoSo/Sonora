"""Check recommendation intent and timeline stability on isolated fixtures."""
from __future__ import annotations

import unittest
from unittest.mock import patch

import numpy as np

from test_style_boundary import CatalogueCase, recommend
import arrangement
import ear


class IntentSelectionTests(CatalogueCase):
    def query(self, text, style='', **options):
        return recommend(self.cat, dict(group='drums', mode='smart', style=style,
            bpm=150, bars=4, keyMode='auto', seed=2, limit=24, intent=text, **options))

    def assert_target(self, text, group, expected, **options):
        page = self.query(text, **options)
        self.assertEqual(page['intentGroup'], group)
        self.assertEqual([item['id'] for item in page['items'][:1]], [expected])

    def test_style_name_leaves_the_instrument_or_bed_intact(self):
        chords = self.add('Future Bass', 'synth', ['Chord'], 'Chord')
        chop = self.add('Future Bass', 'vocal', ['Vocal Chop'], 'Vocal Chop')
        bed = self.add('Drum & Bass', 'ambient', ['Atmosphere'], 'Atmosphere')
        self.add('Future Bass', 'bass', ['Bass'], 'Bass')
        for text, group, target in (
            ('Future Bass 和弦', 'melody', chords),
            ('Future Bass vocal chop', 'vocal', chop),
            ('Drum & Bass 氛围', 'fx', bed),
            ('鼓打贝斯 氛围', 'fx', bed),
            ('Heavy Bass 氛围细节', 'fx', bed),
        ):
            with self.subTest(text=text):
                self.assert_target(text, group, target)

    def test_selected_style_takes_precedence_over_prompt_style(self):
        self.add('Future Bass', 'synth', ['Chord'], 'Chord A')
        selected = self.add('Drum & Bass', 'synth', ['Chord'], 'Chord B')
        for text in ('和弦', 'Future Bass 和弦'):
            with self.subTest(text=text):
                page = self.query(text, style='DnB', supplement=False)
                results = [(i['id'], i['match']) for i in page['items']]
                self.assertEqual(results, [(selected, 'exact')])

    def test_bass_is_still_an_instrument_outside_style_names(self):
        self.add('Drum & Bass', 'synth', ['Chord'], 'Chord')
        bass = self.add('Drum & Bass', 'bass', ['Sub Bass'], 'Sub Bass')
        for text in ('Bass', '贝斯', 'sub bass', 'DnB Bass'):
            with self.subTest(text=text):
                self.assert_target(text, 'bass', bass)

    def test_plain_targets_and_ambient_bed(self):
        chord = self.add('Future Bass', 'synth', ['Chord'], 'Chord')
        chop = self.add('Future Bass', 'vocal', ['Vocal Chop'], 'Vocal Chop')
        bed = self.add('Drum & Bass', 'ambient', ['Atmosphere'], 'Atmosphere')
        rise = self.add('Drum & Bass', 'fx', ['Riser'], 'Riser')
        hit = self.add('Drum & Bass', 'fx', ['Impact'], 'Impact')
        for text, group, target in (('和弦', 'melody', chord), ('vocal chop', 'vocal', chop),
                ('氛围', 'fx', bed), ('上升', 'fx', rise), ('冲击', 'fx', hit)):
            with self.subTest(text=text):
                self.assert_target(text, group, target)

    def test_ambient_qualifies_the_requested_transition(self):
        self.add('Drum & Bass', 'ambient', ['Atmosphere'], 'Atmosphere')
        rise = self.add('Drum & Bass', 'fx', ['Riser'], 'Riser')
        hit = self.add('Drum & Bass', 'fx', ['Impact'], 'Impact')
        for text, target in (('氛围上升', rise), ('氛围冲击', hit), ('ambient riser', rise)):
            with self.subTest(text=text):
                self.assert_target(text, 'fx', target)
        with self.subTest(text='氛围转场'):
            results = self.query('氛围转场')['items']
            self.assertTrue(results)
            self.assertIn(results[0]['id'], (rise, hit))

    def test_matching_tags_survive_a_large_generic_pool(self):
        # The literal terms are in the tags alone. Generic clips have a competing
        # user preference and can fill several pages before tags are considered.
        ordinary = [self.add('Dubstep', 'bass', ['Bass'], f'Plain {i}', flexible=True)
                    for i in range(220)]
        for tag in ('Growl', 'Wobble'):
            target = self.add('Dubstep', 'bass', [tag], 'Special')
            for pool, exclude in (('small', ordinary[:-3]), ('full', [])):
                with self.subTest(tag=tag, pool=pool):
                    self.assert_target(tag.lower(), 'bass', target, style='Heavy Bass',
                                       supplement=True, exclude=exclude)


class TrackOrderTests(unittest.TestCase):
    def overlaps(self, count):
        # Two equal-gain bass clips occupy disjoint halves. The new sound
        # overlaps only the second clip, whichever is listed first.
        fingerprints = {}

        def fingerprint(i, beats, band, onset=0):
            power = np.zeros((beats * 4, 5), np.float32)
            power[onset * 4:, band] = 1
            zero = np.zeros(beats * 4, np.float32)
            fingerprints[str(i)] = ear.Fingerprint(zero, zero, power,
                np.zeros((beats * 4, 12), np.float32), zero)

        def clip(i, role, category, band, gain, beats=16, offset=0):
            fingerprint(i, beats, band)
            return arrangement.track(dict(gain=gain, beats=beats, offset=offset, repeat=0),
                dict(id=i, path=str(i), wave=bytes([100]) * 240), 145, 16, 145, 0, role, category)

        early = clip(1, 'low', 'bass', 0, .75, 8)
        late = clip(2, 'low', 'bass', 0, .75, 8, 8)
        roles = [('groove', 'drums'), ('chords', 'keys'), ('line', 'synth'), ('bed', 'ambient'),
                 ('arp', 'synth'), ('vox', 'vocal'), ('top', 'hat'), ('accent', 'fx')]
        other = [clip(i + 3, *roles[i % len(roles)], i % 4 + 1, .8 if i < 7 else .22)
                 for i in range(count - 2)]
        candidate = dict(id=99, path='99', wave=bytes(120) + bytes([100]) * 120,
                         beats=16, effectiveTempo=145, pitch=0, role='mid', category='bass')
        fingerprint(99, 16, 0, onset=8)

        def compare(tracks):
            scene = arrangement.Scene(tracks, 145, 16, 'bass', lambda row: True)
            scene.analyse(None)
            _, _, evidence = next(scene.comparisons([candidate], None))
            return evidence['subOverlap']

        with patch.object(ear, 'listen', lambda path, *args, **kwargs: fingerprints[path]):
            return compare([early, *other, late]), compare([late, *other, early])

    def test_eight_tracks_detect_the_late_bass_in_either_order(self):
        first, second = self.overlaps(8)
        self.assertGreater(first, 0)
        self.assertAlmostEqual(first, second)

    def test_reordering_twenty_four_tracks_preserves_bass_overlap(self):
        first, second = self.overlaps(24)
        self.assertGreater(first, 0)
        self.assertAlmostEqual(first, second)


if __name__ == '__main__':
    unittest.main()
