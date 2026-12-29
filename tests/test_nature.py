"""Small, offline recommendation fixtures using the existing test catalogue helper."""
from test_style_boundary import CatalogueCase, recommend, sonic


class NatureIntentTests(CatalogueCase):
    def query(self, text, **options):
        q = dict(group='drums', mode='smart', style='Drum & Bass', supplement=True,
                 bpm=174, bars=4, keyMode='auto', limit=24, seed=1, intent=text)
        q.update(options)
        return recommend(self.cat, q)

    def ids(self, text, **options):
        return [x['id'] for x in self.query(text, **options)['items']]

    def test_rainstorm_not_sand_storm(self):
        rain = self.add('', 'ambient', ['Atmosphere'], 'Recording_Rainstorm_outside_with_thunder')
        shower = self.add('', 'ambient', ['Atmosphere'], 'Field_Rain_1')
        self.add('', 'ambient', ['Atmosphere'], 'Ambiance - Sand Storm')
        self.add('', 'ambient', ['Atmosphere'], 'Ambiance Jungle Storm')
        self.add('', 'ambient', ['Atmosphere'], 'Train station')
        self.assertCountEqual(self.ids('雨声'), [rain, shower])
        self.assertCountEqual(self.ids('rainstorm'), [rain, shower])

    def test_standalone_recording_names_are_not_preset_titles(self):
        for word in ('Rainstorm', 'Drizzle', '海边', 'Seaside', 'Beach', '海滩'):
            with self.subTest(word=word):
                self.assertEqual(sonic.hints(word + '_01.wav')['category'], 'ambient')
                self.assertEqual(sonic.hints('Kick_' + word + '_01.wav')['category'], 'kick')
        self.assertNotEqual(sonic.hints('Seaside Town.wav')['category'], 'ambient')

    def test_vocal_labels_and_gender_negation(self):
        girl = self.add('', 'vocal', ['Female', 'Vocal'], 'Female Vocal')
        man = self.add('', 'vocal', ['Male', 'Vocal'], 'Male Vocal')
        self.add('', 'snare', ['Snare'], 'Snare Big Boy')
        for query in ('男声 不要女声', 'male', 'male vocal -female'):
            self.assertEqual(self.ids(query), [man])
        for query in ('女声 不要男声', 'female', 'female vocal -male'):
            self.assertEqual(self.ids(query), [girl])

    def test_rare_explicit_request_gets_one_last_tempo_pass_only_when_empty(self):
        def chop(style, tempo):
            i = self.add(style, 'vocal', ['Vocal Chop', 'Female'], 'Vocal_Chop_Female_' + str(tempo))
            seconds = 32 * 60 / tempo
            with self.cat.write, self.cat.db:
                self.cat.db.execute("UPDATE clips SET kind='loop',bpm=?,duration=? WHERE id=?", (tempo, seconds, i))
                self.cat.db.execute("UPDATE signals SET role='chop',kind='loop',tempo=?,seconds=? WHERE id=?", (tempo, seconds, i))
            return i
        rare = chop('', 140)
        chop('House', 147)
        chop('', 130)
        text = '柔和女声切片'
        result, = self.query(text)['items']
        self.assertEqual((result['id'], result['match']), (rare, 'compatible'))
        self.assertIn('放宽速度', result['reason'])
        self.assertNotIn('放宽速度', self.query(text, bpm=156)['items'][0]['reason'])
        self.assertEqual(self.ids(text, mode='strict'), [])
        self.assertEqual(self.ids(text, supplement=False), [])
        self.assertEqual(self.ids(text, kind='shot'), [])
        self.assertEqual(self.ids('男声切片'), [])
        self.assertEqual(self.ids('人声切片'), [])
        self.assertEqual(self.ids(text, exclude=[rare]), [])
        normal = chop('', 174)
        self.assertEqual(self.ids(text), [normal])

    def test_wave_context(self):
        surf = self.add('', 'ambient', ['Atmosphere'], 'Seagull Waves')
        big = self.add('', 'ambient', ['Atmosphere'], 'Water - Big Wave')
        self.add('', 'ambient', ['Atmosphere'], 'Sea Lion')
        self.add('', 'ambient', ['Atmosphere'], 'Ghost Call - Sea Siren')
        self.add('', 'ambient', ['Atmosphere'], 'Sine Wave')
        self.assertCountEqual(self.ids('海浪'), [surf, big])

    def test_seaside_labels(self):
        beach = self.add('', 'ambient', ['Atmosphere'], 'Ambience Beach 1')
        coast = self.add('', 'ambient', ['Atmosphere'], 'Natural Ambience Seaside')
        cn = self.add('', 'ambient', ['Atmosphere'], '海边')
        sea = self.add('', 'ambient', ['Atmosphere'], '大海')
        self.add('', 'ambient', ['Atmosphere'], 'Train station')
        for phrase in ('海浪', '海边', '大海'):
            with self.subTest(phrase=phrase):
                self.assertCountEqual(self.ids(phrase), [beach, coast, cn, sea])

    def test_warmth_is_a_preference_for_piano(self):
        hard = self.add('', 'keys', ['Piano'], 'Piano_Hard_C4')
        soft = self.add('', 'keys', ['Piano'], 'Piano_Soft_C4')
        neutral = self.add('', 'keys', ['Piano'], 'Piano_C4')
        self.add('', 'keys', ['Bell'], 'Bell Soft C4')
        # A soft bonus alone leaves hard and neutral tied before the seeded shuffle.
        for seed in range(1, 9):
            with self.subTest(seed=seed):
                self.assertEqual(self.ids('温暖钢琴', seed=seed), [soft, neutral, hard])
