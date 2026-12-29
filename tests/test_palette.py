"""Catalogue-based ranking and style boundaries on synthetic recordings."""
import unittest

from test_arrangement import Sounds, pulses, tone, _SCHEMA


ON = (0, 4, 8, 12)
OFF = (2, 6, 10, 14)
DARK = dict(low=.80, high=.02, crest=13.)
BRIGHT = dict(low=.02, high=.80, crest=4.)
NEIGHBOURS = ('Heavy Dubstep', 'Tearout', 'Riddim', 'Dubstep')


class ReferenceTests(Sounds):
    def line(self, at=ON, **options):
        return self.audio(pulses(300 + self.next_id, at), 'line', 'synth', **options)

    def test_exact_clips_use_timbre_from_excluded_peers_of_the_same_role(self):
        refs = [self.line(**DARK) for _ in range(7)]
        # The other role has a larger, opposite population in the same instrument.
        refs += [self.audio(pulses(450 + n, ON), 'arp', 'synth', **BRIGHT) for n in range(12)]
        far = self.line(**BRIGHT)
        near = self.line(**DARK)
        for seed in (0, 1, 13):
            with self.subTest(seed=seed):
                a, b = self.ask(exclude=refs, seed=seed)['items']
                self.assertEqual([(i['id'], i['match']) for i in (a, b)], [(near, 'exact'), (far, 'exact')])
                self.assertGreater(a['evidence']['timbrePoints'], b['evidence']['timbrePoints'])

    def test_pulse_and_attack_density_use_the_workbench_count(self):
        refs = [self.line(tempo=60) for _ in range(7)]
        for bpm in (60, 120, 240):
            self.line(style='', tempo=bpm)
        items = self.ask(exclude=refs, supplement=True)['items']
        self.assertEqual(len(items), 3)
        self.assertEqual({i['effectiveBpm'] for i in items}, {120})
        self.assertEqual(len({i['evidence']['accentPoints'] for i in items}), 1)
        self.assertEqual(len({i['evidence']['timbrePoints'] for i in items}), 1)

    def test_anonymous_supplements_follow_new_measurements_without_relabelling(self):
        refs = [self.line(**DARK) for _ in range(7)]
        bright = self.line(style='', **BRIGHT)
        dark = self.line(style='', **DARK)

        def check(near, far):
            for seed in (0, 1, 13):
                with self.subTest(near=near, seed=seed):
                    page = self.ask(exclude=refs, supplement=True, seed=seed)
                    self.assertEqual((page['matched'], page['compatibleCount']), (0, 2))
                    a, b = page['items']
                    self.assertEqual([a['id'], b['id']], [near, far])
                    self.assertGreater(a['evidence']['timbrePoints'], b['evidence']['timbrePoints'])
                    for item in (a, b):
                        self.assertEqual((item['styles'], item['matchStyle'], item['match']), ([], '', 'compatible'))

        check(dark, bright)
        # Simulate reanalysis at the same catalogue IDs, retaining distinct identities.
        with self.cat.write, self.cat.db:
            for i in refs:
                blob = _SCHEMA.pack(-3., BRIGHT['crest'], 0, 10, 2000, 4, BRIGHT['low'], BRIGHT['high'], .44, i)
                self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (blob, i))
        check(bright, dark)

    def test_accent_template_reverses_with_updated_envelopes_alone(self):
        refs = [self.line() for _ in range(7)]
        off = self.line(OFF, style='')
        on = self.line(ON, style='')

        def check(near, far):
            for seed in (0, 1, 13):
                with self.subTest(near=near, seed=seed):
                    a, b = self.ask(exclude=refs, supplement=True, seed=seed)['items']
                    self.assertEqual([a['id'], b['id']], [near, far])
                    self.assertEqual(a['evidence']['timbrePoints'], b['evidence']['timbrePoints'])
                    self.assertGreater(a['evidence']['accentPoints'], 0)
                    self.assertGreater(a['evidence']['accentPoints'], b['evidence'].get('accentPoints', 0))

        check(on, off)
        with self.cat.write, self.cat.db:
            self.cat.db.executemany('UPDATE clips SET wave=(SELECT wave FROM clips WHERE id=?) WHERE id=?',
                                    [(off, i) for i in refs])
        check(off, on)

    def test_two_valid_references_cannot_be_padded_with_duplicates_noise_or_other_roles(self):
        refs = [self.line(), self.line()]
        duplicate = self.line()
        quiet = self.line()
        with self.cat.write, self.cat.db:
            self.cat.db.execute('UPDATE signals SET (ident,data)=(SELECT ident,data FROM signals WHERE id=?) WHERE id=?',
                                (refs[0], duplicate))
            noise = _SCHEMA.pack(-65., 7., 0, 10, 2000, 4, .26, .18, .44, quiet)
            self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (noise, quiet))
        refs.extend([duplicate, quiet, self.audio(tone(220), 'arp', 'synth'),
                     self.audio(tone(330), 'line', 'keys'), self.audio(tone(440), 'line', 'synth', kind='shot')])
        candidate = self.line(style='')
        item, = self.ask(exclude=refs, supplement=True)['items']
        self.assertEqual(item['id'], candidate)
        self.assertNotIn('timbrePoints', item['evidence'])
        self.assertNotIn('accentPoints', item['evidence'])
        refs.append(self.line())
        item, = self.ask(exclude=refs, supplement=True)['items']
        self.assertGreater(item['evidence']['timbrePoints'], 0)
        self.assertGreater(item['evidence']['accentPoints'], 0)

    def test_distributed_accents_do_not_imply_a_shared_rhythm(self):
        refs = [self.line((cell,)) for cell in range(16)]
        self.line(style='')
        item, = self.ask(exclude=refs, supplement=True)['items']
        self.assertIn('timbrePoints', item['evidence'])
        self.assertNotIn('accentPoints', item['evidence'])

    def test_relabelling_transfers_the_profile_on_the_next_request(self):
        refs = [self.line() for _ in range(3)]
        self.line(style='')

        def evidence(style):
            item, = self.ask(style=style, exclude=refs, supplement=True)['items']
            return item['evidence']

        self.assertIn('timbrePoints', evidence('Drum & Bass'))
        self.assertNotIn('timbrePoints', evidence('Techno'))
        for i in refs:
            self.cat.edit(i, {'styles': ['Techno']})
        self.assertNotIn('timbrePoints', evidence('Drum & Bass'))
        self.assertIn('timbrePoints', evidence('Techno'))


class FamilyTests(Sounds):
    def bass(self, style, **options):
        return self.add(style, 'bass', ['Bass'], f'Bass {self.next_id}', **options)

    def family(self, **options):
        return self.ask(group='bass', style='Heavy Bass', **options)

    def test_family_is_opt_in_and_preserves_exact_and_related_attribution(self):
        neighbours = {self.bass(style, flexible=True): style for style in NEIGHBOURS}
        self.bass('House', flexible=True)
        self.bass('DnB', flexible=True)
        anonymous = self.bass('')
        direct = self.bass('Heavy Bass')
        for options in ({}, {'supplement': False}, {'supplement': 'true'}, {'mode': 'strict', 'supplement': True}):
            with self.subTest(options=options):
                page = self.family(**options)
                self.assertEqual([(i['id'], i['match']) for i in page['items']], [(direct, 'exact')])
                self.assertFalse(page['hasMore'])
        for seed in (0, 1, 13):
            with self.subTest(seed=seed):
                page = self.family(supplement=True, seed=seed)
                self.assertEqual((page['matched'], page['relatedCount'], page['compatibleCount']), (1, 4, 1))
                first, *related, last = page['items']
                self.assertEqual((first['id'], first['match'], first['matchStyle']), (direct, 'exact', 'Heavy Bass'))
                self.assertEqual({i['id']: i['matchStyle'] for i in related}, neighbours)
                for item in related:
                    self.assertEqual((item['match'], item['styles']), ('related', [neighbours[item['id']]]))
                self.assertEqual((last['id'], last['match']), (anonymous, 'compatible'))
                self.assertFalse(page['hasMore'])

    def test_special_usage_excludes_both_kinds_of_supplement(self):
        ids = [self.bass(style) for style in ('Riddim', '')]
        self.assertCountEqual([i['id'] for i in self.family(supplement=True)['items']], ids)
        for i in ids:
            self.cat.edit(i, {'usage': 'special'})
        page = self.family(supplement=True)
        self.assertEqual(page['items'], [])
        self.assertFalse(page['hasMore'])

    def test_keyword_alone_keeps_open_scope_and_does_not_change_following_requests(self):
        family = [self.bass(style) for style in NEIGHBOURS]
        others = [self.bass('House'), self.bass('')]
        before = self.ask(group='bass', style='')
        prompt = self.ask(group='bass', style='', intent='Heavy Bass')
        self.assertCountEqual([i['id'] for i in prompt['items']], family + others)
        self.assertTrue(all(i['match'] == 'open' for i in prompt['items']))
        self.assertCountEqual([i['id'] for i in prompt['items'][:len(family)]], family)
        self.assertEqual(self.ask(group='bass', style=''), before)
        self.assertTrue(all('timbrePoints' not in i['evidence'] for i in before['items']))
        self.assertEqual(self.family()['items'], [])

    def test_replay_and_pagination_exhaust_all_three_tiers_without_repeats(self):
        expected = {self.bass(style): tier
                    for tier, styles in [('exact', ['Heavy Bass'] * 9), ('related', NEIGHBOURS * 3),
                                         ('compatible', [''] * 32)] for style in styles}
        self.bass('Techno')
        seen = []
        while len(seen) < len(expected):
            options = dict(supplement=True, limit=7, exclude=seen[:], seed=8)
            page = self.family(**options)
            self.assertEqual(self.family(**options), page)
            items = page['items']
            self.assertEqual(len(items), min(7, len(expected) - len(seen)))
            self.assertEqual([i['match'] for i in items], list(expected.values())[len(seen):len(seen)+7])
            for item in items:
                self.assertNotIn(item['id'], seen)
                self.assertEqual(item['match'], expected[item['id']])
                seen.append(item['id'])
            self.assertEqual(page['hasMore'], len(seen) < len(expected))
        self.assertCountEqual(seen, expected)
        self.assertEqual(self.family(supplement=True, exclude=seen)['items'], [])


class LongLoopTests(Sounds):
    def test_smart_tonal_loops_use_aligned_beats_and_respect_the_project_limit(self):
        def loop(beats, tempo):
            return self.audio(pulses(330, range(0, beats * 4, 4), cells=beats * 4), 'line', 'synth', tempo=tempo)

        baseline = loop(64, 120)
        extended = loop(96, 120)
        half_time = loop(96, 240)  # 192 source beats, 96 at the project tempo.
        boundary = loop(128, 120)
        loop(132, 120)
        loop(132, 60)  # 66 source beats, still over the cap after alignment.
        loop(98, 120)  # Partial bars are unsuitable for the long-loop pass.
        items = self.ask(bars=16)['items']
        self.assertEqual({i['id']: i['beats'] for i in items},
                         {baseline: 64, extended: 96, half_time: 96, boundary: 128})
        for options in ({'mode': 'strict', 'bars': 16}, {'bars': 8}):
            with self.subTest(options=options):
                self.assertEqual([i['id'] for i in self.ask(**options)['items']], [baseline])


if __name__ == '__main__':
    unittest.main()
