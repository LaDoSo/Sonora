"""Exercise the library and recommendation filters on the same local clips."""
from test_style_boundary import CatalogueCase, _parse_intent, recommend
import nature


class NatureBoundaryTests(CatalogueCase):
    def beds(self, *names):
        return [self.add('', 'ambient', ['Atmosphere'], name) for name in names]

    def smart(self, text, group='drums'):
        query = dict(group=group, mode='smart', style='', bpm=120, bars=4,
                     keyMode='auto', seed=1, limit=24, intent=text)
        return [item['id'] for item in recommend(self.cat, query)['items']]

    def library(self, text):
        return [item['id'] for item in self.cat.query(dict(text=text))['items']]

    def test_joined_exclusions_do_not_require_the_last_sound(self):
        plain, bird, water, both, wind = self.beds(
            'Rain', 'Rain Birds', '雨声 流水', 'Rain Birds Water', 'Wind')
        self.assertCountEqual(self.smart('rain'), [plain, bird, water, both])
        for text in ('雨声不要水和鸟', '雨声不要 水 和 鸟', '不要水和鸟，给我雨',
                     '不要水和鸟的雨声', 'rain without water and birds',
                     'rain exclude water or birds', 'rain no water and birds',
                     'rain without 水 和 鸟', '雨声不要water和birds', 'rain -water -birds'):
            with self.subTest(text=text):
                self.assertEqual(self.smart(text), [plain])
        for text in ('不要水和鸟', '氛围 不要水 和 鸟', 'ambient without water or birds'):
            with self.subTest(text=text):
                self.assertCountEqual(self.smart(text, group='fx'), [plain, wind])
        self.assertCountEqual(self.library('氛围 -water -鸟'), [plain, wind])
        # A word beginning with "bird" is not an additional exclusion.
        self.assertCountEqual(self.smart('rain without water or birdhouse'), [plain, bird])

    def test_short_requests_preserve_unrelated_words(self):
        water = self.beds('WaterDrop', '流水', '水')
        self.beds('水果', '水晶', '流水线', 'watermark', 'watermelon', 'Train')
        for text in ('我想要水的声音', '给我水', '播放水', '来点水', '还有水吗',
                     '有水么', '有没有水', '推荐水', 'water'):
            with self.subTest(text=text):
                self.assertCountEqual(self.smart(text), water)
        self.assertCountEqual(self.library('水'), water)
        for text in ('给我水果', '播放水晶', '流水线', '风琴', '四大风格', '雷鬼',
                     'watercolor', 'rainbow', 'rewind'):
            with self.subTest(text=text):
                self.assertFalse(_parse_intent(text).concepts)

    def test_rain_forest_is_a_forest_unless_rain_is_separately_named(self):
        plain, mixed = self.beds('Rain', 'Forest with Rain')
        woods = self.beds('Rainforest', 'Rain Forest', 'Rain_Forest', 'Rain-Forest',
                          '小雨林', '热带雨林', '森林') + [mixed]
        for get in (self.library, self.smart):
            for text in ('雨林', '热带雨林', 'rainforest', 'rain forest', 'rain_forest', 'rain-forest'):
                with self.subTest(method=get.__name__, text=text):
                    self.assertCountEqual(get(text), woods)
            self.assertCountEqual(get('雨'), [plain, mixed])
        self.assertEqual(self.library('rain -rain forest'), [plain])
        self.assertEqual(self.smart('rain without rain forest'), [plain])

    def test_wind_is_distinct_from_bells_and_instruments(self):
        wind = self.beds('Wind', '微风', '海风')
        other = self.beds('Wind Chime', 'Wind_Chimes', 'Wind-Bells', 'Wind Instruments',
                          'Wind Section', '微风铃声', '四大风格', 'Rewind')
        bell = self.add('', 'keys', ['Bell'], '大风铃')
        self.add('', 'keys', ['Piano'], 'Piano')
        for text in ('风', 'wind', '海风'):
            with self.subTest(text=text):
                self.assertCountEqual(self.smart(text), wind)
                self.assertCountEqual(self.library(text), wind)
        self.assertCountEqual(self.smart('氛围不要风'), other)
        for text in ('风铃', '大风铃', '微风铃声', 'wind chime', 'wind_bells'):
            with self.subTest(text=text):
                self.assertEqual(self.smart(text), [bell])
        self.assertEqual(_parse_intent('wind instruments').category, 'brass')

    def test_winding_mechanisms_are_not_weather(self):
        mechanical = self.beds('Ghosthack Riddim FX - Wind Up Toy', 'ACEAURA_FX_wind_up',
                               'Wind-Up_01', 'KSHMR Clock 04 - Wind Forward', 'WIND.FORWARD')
        natural = self.beds('Wind', '微风', 'Wind Upper Valley', 'Wind Up Toy and Wind',
                            'Wind Forward with 风声', 'Wind_Upstairs')
        natural.append(self.add('', 'ambient', ['Atmosphere', 'Wind'], 'Clock Wind Forward'))
        for get in (self.library, self.smart):
            for text in ('风', '风声', 'wind', 'WIND'):
                with self.subTest(method=get.__name__, text=text):
                    self.assertCountEqual(get(text), natural)
        self.assertCountEqual(self.library('氛围 -wind'), mechanical)
        self.assertCountEqual(self.smart('氛围不要风'), mechanical)
        self.assertCountEqual(self.smart('ambient without wind'), mechanical)

    def test_jungle_percussion_and_playground_names_are_not_forests(self):
        kicks = self.beds('KSHMR_Jungle_Kick_02', 'Jungle Kick 10', 'Jungle-Kicks')
        gyms = self.beds('dmaj jungle gym', 'Jungle.Gym_1')
        natural = self.beds('Jungle', '雨林', 'Jungle Gym by a Jungle', 'Jungle_Gym with 森林',
                            'Jungle Gymnast', 'Jungle at Night')
        natural.append(self.add('', 'ambient', ['Atmosphere', '丛林'], 'Jungle Gym 03'))
        tagged_kick = self.add('', 'ambient', ['Atmosphere', 'Forest'], 'Jungle Kick 03')
        # The ambient recommendation pool already filters out percussion.
        self.assertCountEqual(self.smart('氛围'), natural + gyms)
        for text in ('森林', '丛林', 'forest', 'JUNGLE'):
            with self.subTest(text=text):
                self.assertCountEqual(self.library(text), [*natural, tagged_kick])
                self.assertCountEqual(self.smart(text), natural)
        self.assertCountEqual(self.library('氛围 -森林'), kicks + gyms)
        self.assertCountEqual(self.smart('氛围不要森林'), gyms)
        self.assertCountEqual(self.smart('ambient without jungle'), gyms)

    def test_literal_phrase_search_preserves_sample_names(self):
        toy, clock, gym = self.beds('Ghosthack Riddim FX - Wind Up Toy',
                                    'KSHMR Clock 04 - Wind Forward', 'dmaj jungle gym')
        kick = self.add('', 'kick', ['Kick'], 'KSHMR Jungle Kick 10')
        fx, dash, dot, multi = self.beds('FX_Wind_Up', 'Wind-Up_01', 'WIND.FORWARD', 'Jungle - Gym')
        kick2 = self.add('', 'kick', ['Kick'], 'KSHMR_Jungle_Kick_02')
        self.beds('Wind', 'Jungle', 'Wind across the upper valley', 'Jungle at Night')
        for phrase, wanted, variants in [('Wind Up', toy, [fx, dash]), ('Wind Forward', clock, [dot]),
                                         ('Jungle Kick', kick, [kick2]), ('Jungle Gym', gym, [multi])]:
            for text in (phrase, phrase.upper()):
                with self.subTest(text=text):
                    self.assertCountEqual(self.library(text), [wanted, *variants])
            for text in (f'"{phrase}"', f'“{phrase}”'):
                with self.subTest(text=text):
                    self.assertEqual(self.library(text), [wanted])
        self.assertEqual(self.library('Wind_Up'), [fx])
        self.assertEqual(self.library('Wind-Up'), [dash])
        self.assertEqual(self.library('Wind Up Toy'), [toy])
        self.assertCountEqual(self.library('KSHMR -Jungle Kick'), [clock])
        upstairs, rewind = self.beds('Wind Upstairs', 'Rewind Up')
        self.assertCountEqual(self.library('Wind Up'), [toy, fx, dash])
        self.assertCountEqual(self.library('"Wind Up"'), [toy, upstairs, rewind])

    def test_every_alias_resolves_as_one_positive_and_one_negative(self):
        for alias, key in nature.KEYS.items():
            with self.subTest(alias=alias):
                positive = _parse_intent(alias)
                negative = _parse_intent('氛围不要' + alias)
                self.assertEqual(positive.concepts, [(key,)])
                self.assertEqual(positive.group, 'fx')
                self.assertEqual(negative.exclude_terms, [(key,)])
                self.assertFalse(negative.concepts)
