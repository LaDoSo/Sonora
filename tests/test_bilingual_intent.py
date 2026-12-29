"""Phrase boundaries and mixed-language requests on temporary catalogues."""
from test_style_boundary import CatalogueCase, _SCHEMA, _parse_intent, catalog, recommend


class BilingualIntentTests(CatalogueCase):
    def library(self, text):
        return [item['id'] for item in self.cat.query(dict(text=text, limit=48))['items']]

    def smart(self, text):
        query = dict(group='drums', mode='smart', style='', bpm=120, bars=4,
                     keyMode='auto', seed=1, limit=24, intent=text)
        return [item['id'] for item in recommend(self.cat, query)['items']]

    def beds(self, *names):
        return [self.add('', 'ambient', ['Atmosphere'], name) for name in names]

    def both(self, words, wanted):
        for get in (self.library, self.smart):
            for text in words:
                with self.subTest(method=get.__name__, text=text):
                    self.assertCountEqual(get(text), wanted)

    def test_hat_articulation_survives_separators_and_negation(self):
        opened = self.add('', 'hat', ['Open Hat'], 'Open_Hi_Hat')
        closed = self.add('', 'hat', ['Closed Hat'], 'Closed-Hi-Hat')
        for clip_id in (opened, closed):
            data = _SCHEMA.pack(-3., 7., 0, 10, 250, 1, .02, .2, .78, clip_id)
            with self.cat.write, self.cat.db:
                self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, clip_id))
        self.both(('开镲', 'open hat', 'open_hat', 'open-hi-hat', 'hat -closed-hi-hat',
                   'hat -closed hat', 'hat -closed_hi_hat'), [opened])
        self.both(('闭镲', 'closed_hi_hat', 'closed-hat', 'hat -open-hat',
                   'hat -open_hi_hat', 'hat -open hat'), [closed])
        self.assertFalse(self.smart('hat without open hat and closed-hi-hat'))
        self.assertEqual(_parse_intent('reopen_hat').part, 'hat')
        self.assertFalse(_parse_intent('open -hat').part)

    def test_loop_exclusions_use_role_even_when_name_contains_drum_loop(self):
        top = self.add('', 'drums', ['Top Loop'], 'Drum Loop No Kick')
        full = self.add('', 'drums', ['Full Loop'], 'Full Drum Loop')
        for clip_id, low, high in ((top, .04, .50), (full, .30, .30)):
            self.cat.edit(clip_id, {'kind': 'loop', 'bpm': 120})
            data = _SCHEMA.pack(-3., 7., 0, 10, 1950, 4, low, high, .50, clip_id)
            with self.cat.write, self.cat.db:
                self.cat.db.execute('UPDATE clips SET duration=2 WHERE id=?', (clip_id,))
                self.cat.db.execute('UPDATE signals SET seconds=2,data=? WHERE id=?', (data, clip_id))
        for sep in (' ', '-', '_', ''):
            top_req, full_req = 'top' + sep + 'loop', 'drum' + sep + 'loop'
            with self.subTest(sep=sep):
                self.assertEqual(self.smart(top_req), [top])
                self.assertEqual(self.smart(full_req), [full])
                self.assertEqual(self.smart('drums -' + top_req), [full])
                self.assertEqual(self.smart('drums -' + full_req), [top])
                self.assertEqual(self.smart(top_req + ' -' + full_req), [top])
                self.assertEqual(self.smart(full_req + ' -' + top_req), [full])
                self.assertEqual(self.smart(full_req + ' -kick'), [top])
        self.assertFalse(_parse_intent('top -loop').part)
        self.assertFalse(_parse_intent('laptop_loop').part)

    def test_named_sound_and_ambience_are_composable(self):
        water, forest = self.beds('Water', 'Forest Water')
        rain, = self.beds('Rain')
        self.beds('Forest', 'Watermelon', '水果', '水晶', '流水线')
        self.both(('氛围水', '自然水', '氛围水声', '水氛围', '环境音水', '环境声水声', '自然 水声',
                   'nature water', 'water nature', 'ambient water', '自然water'), [water, forest])
        self.both(('氛围雨', '自然雨声', 'nature rain'), [rain])
        self.assertEqual(self.smart('自然水不要森林'), [water])
        self.assertEqual(self.smart('forest water'), [forest])
        for text in ('氛围水晶', '自然水果', '环境音流水线', '自然风格'):
            self.assertNotIn(('water',), _parse_intent(text).concepts)
            self.assertNotIn(('wind',), _parse_intent(text).concepts)
        for text in ('氛围水晶', '自然水.wav', '"氛围水"', '"nature"'):
            self.assertEqual(catalog._parse_search(text)[0][0][1], 'literal')

    def test_water_transition_keeps_both_constraints(self):
        self.beds('Water')
        self.add('', 'fx', ['Riser'], 'Laser Riser')
        rise = self.add('', 'fx', ['Riser'], 'Water Riser')
        impact = self.add('', 'fx', ['Impact'], 'Water Impact')
        self.both(('水声上升', '水声 上升', 'water riser', '上升水声', '水上升'), [rise])
        self.both(('水声冲击', '水声 撞击', 'water impact'), [impact])

    def test_drop_requires_an_explicit_water_drop_label(self):
        drops = self.beds('WaterDrop', 'Water_Drops', 'Water-Drop', 'Water Drop', '水滴', '滴水')
        plain, = self.beds('Water')
        separate = self.add('', 'ambient', ['Atmosphere', 'Water', 'Drop'], 'Big Drop')
        self.beds('Drop', 'Water Dropout', 'Watermark')
        self.both(('水滴', '滴水', 'water drop', 'water_drop', 'Water-Drops', 'waterdrops'), drops)
        self.assertEqual(self.library('"Water_Drops"'), [drops[1]])
        self.assertIn(plain, self.library('water -drop'))
        self.assertIn(separate, self.library('water -water drop'))
        self.assertIn(separate, self.smart('水声不要水滴'))
        self.assertTrue(set(drops).issubset(self.library('water')))
        self.assertFalse(set(drops).intersection(self.smart('water without water drops')))
        self.assertNotIn(('waterdrop',), _parse_intent('water -drop').concepts)

    def test_compound_names_are_not_weather(self):
        names = ('Wind_Up Toy', 'Wind-Forward', 'Sea Lion', 'Sea_Siren', 'Jungle - Gym')
        ids = self.beds(*names)
        self.beds('Wind', 'Jungle', 'Ocean', 'Rewind Up', 'Sea Lioness', 'Wind Upper Valley')
        for phrase, clip_id in zip(('wind up', 'wind forward', 'sea lion', 'sea siren', 'jungle gym'), ids):
            self.both([phrase], [clip_id])
        kick = self.add('', 'kick', ['Kick'], 'Jungle_Kick_01')
        other = self.add('', 'kick', ['Kick'], 'Generic Kick')
        with self.cat.write, self.cat.db:
            for clip_id in (kick, other):
                data = _SCHEMA.pack(-3., 7., 0, 10, 400, 1, .85, .05, .10, clip_id)
                self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, clip_id))
        self.assertCountEqual(self.smart('kick'), [kick, other])
        self.both(['jungle kick'], [kick])
        self.both(('sea lions',), [ids[2]])
        self.assertEqual(self.smart('sea_lion'), [ids[2]])
        self.assertEqual(self.smart('wind-up'), [ids[0]])
        self.assertIn(('wind',), _parse_intent('wind -up').concepts)
        self.assertNotIn(ids[2], self.smart('ambient without sea lion'))

    def test_electric_piano_old_names_and_generic_piano(self):
        plain = self.add('', 'keys', ['Piano'], 'Studio Piano')
        note = self.add('', 'keys', ['Piano'], 'E Piano')
        rhodes = self.add('', 'keys', ['Rhodes'], 'Soft Rhodes')
        legacy = self.add('', 'keys', ['Piano'], '电钢琴')
        tag_pair = self.add('', 'keys', ['Piano', 'Electric'], 'Soft Keys')
        english = self.add('', 'keys', ['Piano'], 'Electric_Piano')
        self.add('', 'keys', ['Bell'], 'Electric Bell')
        self.both(('电钢琴', '电钢', 'electric piano', 'electric-piano', 'electric_piano', 'electricpiano',
                   'rhodes', 'e_piano', 'wurlitzer'), [rhodes, legacy, tag_pair, english])
        self.both(('钢琴', 'piano'), [plain, note, legacy, tag_pair, english])
        self.both(('piano -electric piano', '钢琴 -电钢琴'), [plain, note])
        self.assertEqual(self.library('"electric_piano"'), [english])
        self.assertEqual(self.library('"电钢琴"'), [legacy])
