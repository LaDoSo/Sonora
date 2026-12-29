"""Counterfactual tests. A pair shares catalogue descriptors but differs in sound."""
import json
import os
import wave
from unittest.mock import patch

import numpy as np

from test_style_boundary import CatalogueCase, recommend, _SCHEMA
import arrangement
import ear
import guidance


RATE = 16000
STEP = RATE // 8   # 120 bpm at four cells per beat


def tone(hz, cells=16):
    return .52 * np.sin(2 * np.pi * hz / RATE * np.arange(cells * STEP))


def pulses(hz, at, cells=16):
    x = np.zeros(STEP * cells)
    for i in at:
        x[i * STEP:(i + 1) * STEP] = tone(hz, 1) * np.exp(-np.arange(STEP) / 500.)
    return x


class Sounds(CatalogueCase):
    def audio(self, sound, role, category, *, style='DnB', key=None, kind='loop', tempo=120,
              low=.26, high=.18, crest=7., title='Audio'):
        # Deliberately neutral, equal signal features. The engine must open
        # the matching catalogue entry to tell two recordings apart.
        i = self.add(style, category, [], title)
        path = self.cat.db.execute('SELECT path FROM clips WHERE id=?', (i,)).fetchone()[0]
        with wave.open(path, 'wb') as f:
            f.setparams((1, 2, RATE, 0, 'NONE', ''))
            f.writeframes(np.rint(sound * 30000).astype('<i2').tobytes())
        st = os.stat(path)
        seconds = len(sound) / RATE
        peaks = np.maximum.reduceat(np.abs(sound), np.arange(240) * len(sound) // 240)
        packed = np.rint(255 * peaks / max(peaks.max(), .01)).astype('uint8').tobytes()
        data = _SCHEMA.pack(-3., crest, 0, 10, round(seconds * 1000), 4, low, high, .44, i)
        bpm = tempo if kind == 'loop' else None
        with self.cat.write, self.cat.db:
            self.cat.db.execute('''UPDATE clips SET size=?,stamp=?,wave=?,duration=?,rate=?,
                                    kind=?,bpm=?,key=? WHERE id=?''',
                                (st.st_size, st.st_mtime_ns, packed, seconds, RATE, kind, bpm, key, i))
            styles = [style] if style else []
            meta = dict(category=category, kind=kind, duration=seconds, rate=RATE, channels=1,
                        wave=packed, tags=[], styles=styles, key=key, bpm=bpm, key_source='', bpm_source='')
            guidance.store(self.cat.db, i, path, 'fixture', meta, {'styles': styles} if styles else {}, data)
            self.cat.db.execute('''UPDATE signals SET role=?,kind=?,tempo=?,seconds=?,note=?,mode=?,
                                     data=?,ident=? WHERE id=?''',
                                (role, kind, bpm, seconds, key, bool(key), data, i, i))
        return i

    def ask(self, active=(), **extra):
        q = dict(group='melody', active=list(active), style='D&B', mode='smart', bpm=120,
                 bars=4, keyMode='any', seed=1, limit=24)
        q.update(extra)
        return recommend(self.cat, q)


class AudioPairs(Sounds):
    def test_same_tempo_and_labels_but_different_attacks(self):
        drum = self.audio(pulses(55, [0, 4, 8, 12]), 'groove', 'drums')
        late = self.audio(pulses(82, [1, 5, 9, 13]), 'low', 'bass')
        on = self.audio(pulses(82, [0, 4, 8, 12]), 'low', 'bass')
        for seed in (0, 1, 47):
            for shift, expected in ((0, on), (.25, late)):
                items = self.ask([dict(id=drum, offset=shift)], group='bass', seed=seed)['items']
                self.assertEqual(items[0]['id'], expected)
                self.assertGreater(items[0]['evidence']['groove'], .70)
                self.assertGreater(items[0]['evidence']['groove'], items[1]['evidence']['groove'])

    def test_kick_steps_and_gain_are_part_of_the_comparison(self):
        kick = self.audio(pulses(60, [0], 1), 'hit', 'kick', kind='shot')
        a = self.audio(pulses(82, [0, 4, 8, 12]), 'low', 'bass')
        b = self.audio(pulses(82, [1, 5, 9, 13]), 'low', 'bass')
        for ix, expected in enumerate((a, b)):
            grid = [int(i % 4 == ix) for i in range(16)]
            item = self.ask([dict(id=kick, steps=grid)], group='bass')['items'][0]
            self.assertEqual(item['id'], expected)
            self.assertIn('groove', item['evidence'])
        for silent in (dict(steps=[0] * 16), dict(gain=0), dict(offset=16), dict(muted=True)):
            result = self.ask([dict(id=kick, **silent)], group='bass')
            self.assertFalse(result['hasKick'])
            self.assertNotIn('groove', result['items'][0]['evidence'])

    def test_temporal_harmony_beats_identical_key_and_pitch_histogram(self):
        c, cs = tone(261.626, 8), tone(277.183, 8)
        chord = self.audio(np.r_[c, cs], 'chords', 'keys', key='C')
        wrong = self.audio(np.r_[cs, c], 'line', 'synth', key='C')
        right = self.audio(np.r_[c, cs], 'line', 'synth', key='C')
        for offset, best in ((0, right), (2, wrong)):
            x, y = self.ask([dict(id=chord, offset=offset)], keyMode='auto')['items']
            self.assertEqual(x['id'], best)
            self.assertGreater(x['evidence']['harmony'], .6)
            self.assertLess(y['evidence']['harmony'], -.6)
            self.assertIn('冲突', y['fit'])

    def test_repeated_kick_gaps_are_known_and_one_hit_is_not_a_groove(self):
        drum = self.audio(pulses(60, [0], 1), 'hit', 'kick', kind='shot')
        self.audio(pulses(82, [1, 5, 9, 13]), 'low', 'bass')
        grid = [int(i % 4 == 0) for i in range(16)]
        miss, = self.ask([dict(id=drum, steps=grid)], group='bass')['items']
        self.assertLess(miss['evidence']['groove'], 0)
        for spec in ({}, {'steps': []}, {'steps': None}):
            result = self.ask([dict(id=drum, **spec)], group='bass')
            self.assertTrue(result['hasKick'])
            self.assertNotIn('groove', result['items'][0]['evidence'])

    def test_a_bright_second_bass_cannot_hide_a_sustained_sub(self):
        foundation = self.audio(tone(65.4), 'low', 'bass')
        pad = tone(523.252) * .6
        continuous = self.audio(pad + tone(65.4) * .75, 'mid', 'bass')
        hits = self.audio(pad + pulses(65.4, [0, 4, 8, 12]) * .75, 'mid', 'bass')
        for seed in (0, 13, 104):
            a, b = self.ask([dict(id=foundation)], group='bass', seed=seed)['items']
            self.assertEqual((a['id'], b['id']), (hits, continuous))
            self.assertGreater(b['evidence']['sustainedSub'], .5)
            self.assertLess(a['evidence'].get('sustainedSub', 0), .10)
            self.assertIn('持续低频', b['fit'])
        quiet = self.ask([dict(id=foundation, gain=.04)], group='bass')['items']
        self.assertTrue(all('sustainedSub' not in i['evidence'] for i in quiet))

    def test_equal_sub_duty_cycle_prefers_separated_hits_over_a_sustained_run(self):
        foundation = self.audio(tone(65.4), 'low', 'bass')
        pad, sub = tone(523.252) * .6, tone(65.4) * .75
        # Both candidates have eight low cells and the same continuous upper layer.
        run = self.audio(pad + sub * np.repeat([1] * 8 + [0] * 8, STEP), 'mid', 'bass')
        hits = self.audio(pad + sub * np.repeat([1, 0] * 8, STEP), 'mid', 'bass')
        first, second = self.ask([dict(id=foundation)], group='bass', seed=0)['items']
        self.assertEqual((first['id'], second['id']), (hits, run))
        a, b = first['evidence'], second['evidence']
        self.assertAlmostEqual(a['subOverlap'], b['subOverlap'], delta=.03)
        self.assertLess(a.get('sustainedSub', 0), .10)
        self.assertGreater(b['sustainedSub'], .35)

    def test_type_override_silence_and_unanalysed_tail_are_distinct(self):
        i = self.audio(tone(240, 128), 'chords', 'keys')
        row = dict(self.cat.db.execute('SELECT * FROM clips WHERE id=?', (i,)).fetchone())
        t = arrangement.track(dict(kind='shot', offset=4, beats=32), row, 120, 64, 60, 0, 'chords', 'keys')
        self.assertEqual((t.source, t.events), (120, ((16, 1.),)))
        v = arrangement._view(t, 256)
        self.assertTrue(v.observed[:80].all() and v.observed[144:].all())
        self.assertFalse(v.observed[80:144].any())
        self.assertFalse(v.power[:16].any() or v.power[80:].any())
        t = arrangement.track(dict(source=None, beats=4), row, 120, 16, 60, 0, 'chords', 'keys')
        self.assertEqual(t.source, 120)
        self.assertEqual(len(t.events), 4)

    def test_local_harmony_strength_reflects_the_audible_level(self):
        ref = self.audio(tone(261.626), 'chords', 'keys')
        self.audio(tone(277.183), 'line', 'synth')
        def affinity(gain):
            t, = self.ask([dict(id=ref, gain=gain)])['items']
            return t['evidence'].get('harmony', 0.)
        self.assertLess(affinity(.75), -.7)
        self.assertGreater(affinity(.05), -.4)
        self.assertEqual(affinity(0), 0.)

    def test_active_and_candidate_transposition_use_sounding_note(self):
        chord = self.audio(tone(261.626), 'chords', 'keys', key='C')
        raw = self.audio(tone(261.626), 'line', 'synth')
        high = self.audio(tone(277.183), 'line', 'synth')
        self.assertEqual(self.ask([dict(id=chord)])['items'][0]['id'], raw)
        self.assertEqual(self.ask([dict(id=chord, pitch=1)])['items'][0]['id'], high)
        shifted = self.audio(tone(293.665), 'line', 'synth', key='D')
        item, = self.ask([dict(id=chord)], keyMode='auto')['items']
        self.assertEqual((item['id'], item['pitch']), (shifted, -2))
        self.assertGreater(item['evidence']['harmony'], .8)
        muted = self.ask([dict(id=chord, gain=0)], keyMode='auto')
        self.assertFalse(muted['inferredKey'])
        self.assertNotIn(chord, [i['id'] for i in muted['items']])

    def test_only_overlap_counts_and_a_long_clip_does_not_loop_its_prefix(self):
        active = self.audio(tone(220, 128), 'chords', 'keys', key='A')
        self.audio(tone(220, 16), 'line', 'synth', key='A')
        a = self.ask([dict(id=active, repeat=0)], bars=8)['items'][0]
        self.assertGreater(a['evidence']['harmony'], .65)
        b = self.ask([dict(id=active, repeat=0, offset=4)], bars=8)['items'][0]
        self.assertIn('harmony', b['evidence'])
        short = self.audio(tone(220, 8), 'line', 'synth', kind='shot')
        c, = self.ask([dict(id=active, offset=4)], kind='shot')['items']
        self.assertEqual(c['id'], short)
        self.assertNotIn('harmony', c['evidence'])
        self.assertEqual(c['evidence']['bandOverlap'], 0.)
        # The measured prefix is the first 64 cells. The rest must be unknown.
        row = dict(self.cat.db.execute('SELECT * FROM clips WHERE id=?', (active,)).fetchone())
        t = arrangement.track(dict(beats=32), row, 120, 32, 120, 0, 'chords', 'keys')
        view = arrangement._view(t, 128)
        self.assertFalse(view.power[64:].any() or view.notes[64:].any() or view.observed[64:].any())

    def test_unknown_tail_cannot_erase_another_tracks_measured_overlap(self):
        late = self.audio(tone(70), 'bed', 'ambient')
        long_ref = self.audio(tone(5000, 128), 'bed', 'ambient')
        probe = self.audio(tone(71), 'accent', 'fx')
        def item(active):
            result = self.ask(active, group='fx', role='accent', bars=8)['items']
            return next(r for r in result if r['id'] == probe)
        late_only = [dict(id=late, offset=16)]
        extra = [dict(id=long_ref, gain=.08, repeat=0)]
        original, mixed = item(late_only), item(late_only + extra)
        self.assertGreater(original['evidence']['subOverlap'], .46)
        self.assertAlmostEqual(original['evidence']['subOverlap'], mixed['evidence']['subOverlap'], places=2)
        self.assertNotIn('频段重叠少', mixed['fit'])
        unknown = item(extra)
        self.assertAlmostEqual(unknown['evidence']['knownCoverage'], .5, places=2)
        self.assertNotIn('频段重叠少', unknown['fit'])

    def test_sounding_bands_follow_a_manual_octave_shift(self):
        bed = self.audio(tone(70), 'bed', 'ambient')
        self.audio(tone(71), 'accent', 'fx')
        def sub(pitch):
            x, = self.ask([dict(id=bed, pitch=pitch)], group='fx', role='accent')['items']
            return x['evidence']['subOverlap']
        self.assertGreater(sub(0), .80)
        self.assertLess(sub(12), .16)
        self.assertGreater(sub(0), .80)

    def test_half_time_is_projected_using_effective_tempo(self):
        drum = self.audio(pulses(55, [0, 4, 8, 12]), 'groove', 'drums', tempo=60)
        good = self.audio(pulses(82, [0, 4, 8, 12]), 'low', 'bass', tempo=240)
        item, = self.ask([dict(id=drum)], group='bass')['items']
        self.assertEqual((item['id'], item['effectiveBpm'], item['beats']), (good, 120, 4))
        self.assertGreater(item['evidence']['groove'], .7)

    def test_five_bands_prefer_a_complement_at_the_same_time(self):
        bed = self.audio(tone(480), 'bed', 'ambient')
        same = self.audio(tone(530), 'accent', 'fx')
        other = self.audio(tone(6400), 'accent', 'fx')
        # At seed 0 the initial order favours the clashing candidate.
        # Reporting overlap without using it to rerank must fail this test.
        for seed in (0, 1):
            a, b = self.ask([dict(id=bed)], group='fx', seed=seed)['items']
            self.assertEqual((a['id'], b['id']), (other, same))
            self.assertLess(a['evidence']['bandOverlap'], .1)
            self.assertGreater(b['evidence']['bandOverlap'], .7)
        faded = self.ask([dict(id=bed, gain=.05, pan=1)], group='fx')['items']
        self.assertLess(next(x for x in faded if x['id'] == same)['evidence']['bandOverlap'], .1)

    def test_dense_project_prefers_space_but_keeps_the_choices(self):
        active = [dict(id=self.audio(tone(210 + i * 40), 'chords', 'keys')) for i in range(7)]
        dense = self.audio(tone(5000), 'accent', 'fx')
        sparse = self.audio(pulses(5000, [9]), 'accent', 'fx')
        # The reminder alone must not satisfy the regression test.
        for seed in (0, 1):
            result = self.ask(active, group='fx', role='accent', seed=seed)
            self.assertIn('留白', result['advice'])
            self.assertEqual([i['id'] for i in result['items']], [sparse, dense])
        self.assertFalse(self.ask([dict(**a, repeat=0) for a in active], group='fx', bars=16)['advice'])
        self.assertFalse(self.ask([dict(**a, gain=.03) for a in active], group='fx')['advice'])

    def test_bad_audio_and_untrusted_active_paths_are_never_used_as_evidence(self):
        chord = self.audio(tone(220), 'chords', 'keys')
        other = self.add('DnB', 'synth', ['Lead'], 'Lead')
        with patch('ear.listen', wraps=ear.listen) as listen:
            result = self.ask([dict(id=chord, path='outside.wav')])
            self.assertFalse(listen.called)
        self.assertEqual(result['items'][0]['id'], other)
        item, = self.ask([dict(id=chord)])['items']
        self.assertNotIn('harmony', item['evidence'])
        self.assertFalse(item['fit'])

    def test_cancel_during_refinement_never_publishes_a_partial_page(self):
        chord = self.audio(tone(220), 'chords', 'keys')
        for n in range(5):
            self.audio(tone(320 + n * 10), 'line', 'synth')
        q = dict(active=[dict(id=chord)], style='DnB', group='melody', keyMode='any')
        with patch('ear.listen', wraps=ear.listen) as listen:
            result = recommend(self.cat, q, cancelled=lambda: listen.call_count >= 2)
            self.assertTrue(result['cancelled'])
            self.assertEqual(result['items'], [])
        self.assertEqual(len(recommend(self.cat, q)['items']), 5)
        json.dumps(recommend(self.cat, q), allow_nan=False)
