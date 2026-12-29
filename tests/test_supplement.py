"""Smart recommendation supplements on a private catalogue, without audio playback."""
from __future__ import annotations

from pathlib import Path
import unittest

if __package__:
    from .test_style_boundary import CatalogueCase, recommend
else:
    from test_style_boundary import CatalogueCase, recommend


class SupplementTests(CatalogueCase):
    def kick(self, name, style='', *, flexible=False):
        return self.add(style, 'kick', ['Kick'], name, flexible=flexible)

    def duplicate(self, source, name):
        # CatalogueCase supplies equal duration and waveform for each fixture.
        # Use an identical measurement for this file at a different path.
        copy = self.kick(name)
        with self.cat.db:
            self.cat.db.execute('''UPDATE signals SET (ident, data) =
                (SELECT ident, data FROM signals WHERE id=?) WHERE id=?''', (source, copy))
        return copy

    def query(self, **options):
        q = dict(group='drums', category='kick', style='Drum & Bass', mode='smart',
                 bpm=174, keyMode='any', limit=24, seed=1)
        result = recommend(self.cat, {**q, **options})
        items = result['items']
        ids = [i['id'] for i in items]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(result['matched'], sum(i['match'] == 'exact' for i in items))
        self.assertEqual(result['compatibleCount'], sum(i['match'] == 'compatible' for i in items))
        for i in items:
            if i['match'] == 'compatible':
                self.assertEqual((i['styles'], i['matchStyle'], i['style_source']), ([], '', 'none'))
                self.assertTrue(i['reason'])
        return result

    def test_exact_including_relaxed_tempo_precedes_even_favoured_supplements(self):
        exact = [self.kick(f'Direct Kick {n}', 'Drum & Bass') for n in range(2)]
        relaxed = self.kick('Slower Kick', 'DnB')
        self.cat.edit(relaxed, {'styles': ['DnB', 'D&B'], 'bpm': 130})
        extra = self.kick('Portable Kick', flexible=True)
        # Strict tempo would eliminate the slower shot. Smart tries it before filling gaps.
        strict = self.query(mode='strict', supplement=True)
        self.assertCountEqual([i['id'] for i in strict['items']], exact)
        for seed in (0, 1, 7):
            with self.subTest(seed=seed):
                page = self.query(supplement=True, seed=seed)
                self.assertFalse(page['hasMore'])
                self.assertEqual((page['matched'], page['compatibleCount']), (3, 1))
                items = page['items']
                self.assertCountEqual([i['id'] for i in items[:3]], exact + [relaxed])
                self.assertEqual([i['match'] for i in items], ['exact'] * 3 + ['compatible'])
                self.assertEqual(items[-1]['id'], extra)
                self.assertEqual(next(i['matchStyle'] for i in items if i['id'] == relaxed), 'DnB')

    def test_supplement_only_applies_to_explicit_opt_in_with_style_in_smart_mode(self):
        direct = self.kick('Direct Kick', 'Drum & Bass', flexible=True)
        other = self.kick('Other Kick', 'Techno', flexible=True)
        neutral = self.kick('Neutral Kick', flexible=True)
        for option in ({}, {'supplement': False}, {'supplement': 'true'},
                       {'mode': 'strict', 'supplement': True}):
            with self.subTest(option=option):
                result = self.query(**option)
                self.assertEqual([(i['id'], i['match']) for i in result['items']], [(direct, 'exact')])
                self.assertFalse(result['hasMore'])
        all_ids = [direct, other, neutral]
        for mode, style, match, ids in [('strict', '', '', []), ('smart', '', 'open', all_ids),
                                        ('wide', 'DnB', 'open', all_ids), ('flex', 'DnB', 'flex', [direct]),
                                        ('flex', '', 'flex', all_ids)]:
            with self.subTest(mode=mode, style=style):
                result = self.query(mode=mode, style=style, supplement=True)
                self.assertCountEqual([(i['id'], i['match']) for i in result['items']],
                                      [(clip_id, match) for clip_id in ids])
                self.assertEqual(result['compatibleCount'], 0)

    def test_unlabelled_only_and_respects_manual_usage_and_recording_identity(self):
        exact = self.kick('Original Kick', 'Drum & Bass')
        self.duplicate(exact, 'Renamed Kick')
        self.kick('Different Kick', 'Techno', flexible=True)
        stale = self.kick('Labelled Kick', 'House')
        with self.cat.db:
            # An older index may lack provenance while clips still carries the label.
            self.cat.db.execute("UPDATE signals SET source='none' WHERE id=?", (stale,))
        self.cat.edit(self.kick('Reserved Kick'), {'usage': 'special'})
        self.add('', 'snare', ['Snare'], 'Other instrument')
        usable = self.kick('Suitable Kick')
        copy = self.duplicate(usable, 'Second copy')
        page = self.query(supplement=True, limit=2)
        self.assertFalse(page['hasMore'])
        self.assertEqual((page['matched'], page['compatibleCount']), (1, 1))
        self.assertEqual(page['items'][0]['id'], exact)
        self.assertIn(page['items'][1]['id'], (usable, copy))

    def test_active_excluded_and_path_selected_clips_stay_out_of_both_tiers(self):
        active = self.kick('Selected Kick', 'Drum & Bass')
        self.duplicate(active, 'Selected copy')
        prior = self.kick('Studio Kick Dry')
        self.kick('Studio Kick Wet')
        by_path = self.kick('Path Kick')
        extra = self.kick('Remaining Kick')
        page = self.query(supplement=True, active=[{'id': active}], exclude=[prior],
                          paths=[self.cat.get(by_path)['path']])
        self.assertEqual([(i['id'], i['match']) for i in page['items']], [(extra, 'compatible')])
        self.assertFalse(page['hasMore'])

    def test_supplements_respect_key_mode_and_allow_relative_major_or_minor(self):
        ids = {}
        for note in ('C', 'Am', 'D', ''):
            ids[note] = self.add('', 'keys', ['Piano'], 'Piano ' + (note or 'Unknown'))
            if note:
                self.cat.edit(ids[note], {'key': note})
        q = dict(group='melody', category='keys', key='C', supplement=True)
        for mode, pitches in [('match', {'C': 0, 'Am': 0}),
                              ('auto', {'C': 0, 'Am': 0, 'D': -2}),
                              ('any', {'C': 0, 'Am': 0, 'D': 0, '': 0})]:
            with self.subTest(mode=mode):
                page = self.query(**q, keyMode=mode)
                self.assertEqual(page['compatibleCount'], len(pitches))
                self.assertEqual({i['id']: i['pitch'] for i in page['items']},
                                 {ids[note]: pitch for note, pitch in pitches.items()})

    def test_full_exact_page_detects_supplements_then_runs_out_without_repeats(self):
        exact = [self.kick(f'Direct Kick {i}', 'Drum & Bass') for i in range(2)]
        neutral = [self.kick(f'Neutral Kick {i}') for i in range(3)]
        self.kick('Unrelated Kick', 'Techno')
        self.assertFalse(self.query(limit=2)['hasMore'])
        seen = []
        for seed, matches, compatible, more in [(1, 2, 0, True), (2, 0, 2, True),
                                                (3, 0, 1, False), (4, 0, 0, False)]:
            page = self.query(supplement=True, limit=2, seed=seed, exclude=seen)
            self.assertEqual((page['matched'], page['compatibleCount'], page['hasMore']),
                             (matches, compatible, more))
            ids = [i['id'] for i in page['items']]
            self.assertEqual(len(ids), matches + compatible)
            self.assertTrue(set(ids).isdisjoint(seen))
            seen.extend(ids)
        self.assertCountEqual(seen[:2], exact)
        self.assertCountEqual(seen[2:], neutral)

    def test_sparse_results_skip_unavailable_files_beyond_first_candidate_batch(self):
        # Prioritised records occupy more than one SQL/scoring batch. The sole
        # usable recording is still returned, with no spurious next page.
        unavailable = [self.kick(f'Missing Kick {i}', flexible=True) for i in range(64)]
        # Leave measurements indexed. Updating clips.size would invalidate the
        # signals via a trigger and skip the unavailable recordings altogether.
        for clip_id in unavailable:
            Path(self.cat.get(clip_id)['path']).unlink()
        usable = self.kick('Last Kick')
        page = self.query(supplement=True, limit=1, seed=0)
        self.assertEqual([(i['id'], i['match']) for i in page['items']], [(usable, 'compatible')])
        self.assertFalse(page['hasMore'])


if __name__ == '__main__':
    unittest.main()
