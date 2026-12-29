"""Bilingual water searches in the library and the workbench, without a user index."""
import unittest

from test_style_boundary import CatalogueCase, catalog, recommend


class BilingualWaterTests(CatalogueCase):
    spellings = ('水', 'water', '水声', 'WATER')

    def setUp(self):
        super().setUp()
        # Same classification on both sides. Matching every Atmosphere clip would
        # wrongly include unrelated recordings, even with correct group routing.
        self.english = ('Field_Water_01', 'WATER02', 'WaterDrop')
        self.chinese = ('Field_水声_03', '水', '水_04')
        self.distractors = ('水果', '水晶', 'watermark', 'Rain')
        self.water = self.english + self.chinese
        self.ids = {name: self.add('', 'ambient', ['Atmosphere'], name)
                    for name in self.water + self.distractors}
        # The catalogue also indexes parent folders. A temp path containing
        # "water" must not make every file a literal match for that word.
        with self.cat.write, self.cat.db:
            self.cat.db.execute('UPDATE clips SET search=replace(search,?,?)',
                                (catalog.norm(str(self.root)[-215:]), 'fixture'))

    def library(self, text, **options):
        return self.cat.query(dict(text=text, **options))

    def smart(self, text, **options):
        # Start outside FX to exercise the same override as the recommendation UI.
        q = dict(group='drums', mode='smart', style='', bpm=120, bars=4,
                 keyMode='auto', seed=1, limit=24, intent=text)
        q.update(options)
        return recommend(self.cat, q)

    @staticmethod
    def names(page):
        return [item['name'] for item in page['items']]

    def test_library_cross_language_and_word_boundaries(self):
        for text in self.spellings:
            with self.subTest(text=text):
                self.assertCountEqual(self.names(self.library(text)), self.water)

    def test_smart_cross_language_and_fx_routing(self):
        for text in self.spellings:
            with self.subTest(text=text):
                page = self.smart(text)
                self.assertEqual(page['intentGroup'], 'fx')
                self.assertCountEqual(self.names(page), self.water)

    def test_library_quotes_keep_literal_substrings(self):
        cases = [('"水"', self.chinese + ('水果', '水晶')),
                 ('"水声"', ('Field_水声_03',)),
                 ('"water"', self.english + ('watermark',)),
                 ('“WATER”', self.english + ('watermark',))]
        for text, expected in cases:
            with self.subTest(text=text):
                self.assertCountEqual(self.names(self.library(text)), expected)

    def test_library_negative_search_in_both_languages(self):
        for text in self.spellings:
            with self.subTest(text=text):
                self.assertCountEqual(self.names(self.library('氛围 -' + text)), self.distractors)
        self.assertCountEqual(self.names(self.library('氛围 -"water"')),
                              self.chinese + ('水果', '水晶', 'Rain'))

    def test_smart_negative_keeps_other_ambient_sounds(self):
        for text in ('氛围，不要水', '不要水声的氛围', 'ambient without water'):
            with self.subTest(text=text):
                self.assertCountEqual(self.names(self.smart(text)), self.distractors)

    def test_library_combines_terms_and_respects_sidebar_filters(self):
        for text in ('Field 水', 'water Field', '水声 Field'):
            with self.subTest(text=text):
                page = self.library(text, category='ambient', kind='shot', hideErrors=True)
                self.assertCountEqual(self.names(page), ['Field_Water_01', 'Field_水声_03'])
        self.assertEqual(self.library('water', category='kick')['total'], 0)
        self.assertEqual(self.library('水', kind='loop')['total'], 0)

    def test_smart_combines_ambient_and_exclusion(self):
        for text in ('水 氛围', '水声 氛围', 'ambient water'):
            with self.subTest(text=text):
                page = self.smart(text, exclude=[self.ids['WaterDrop']], kind='shot')
                self.assertCountEqual(self.names(page), [n for n in self.water if n != 'WaterDrop'])
        self.assertEqual(self.smart('水', kind='loop')['items'], [])

    def test_library_pages_are_filtered_before_limit(self):
        for text in ('水', 'water'):
            with self.subTest(text=text):
                seen = []
                for offset in range(0, len(self.water) + 1, 2):
                    page = self.library(text, offset=offset, limit=2, sort='name', includeTotal=True)
                    self.assertEqual((page['total'], page['offset']), (len(self.water), offset))
                    self.assertEqual(len(page['items']), 2 if offset < len(self.water) else 0)
                    seen.extend(self.names(page))
                self.assertCountEqual(seen, self.water)

    def test_smart_next_batches_respect_excluded_ids(self):
        for text in ('水', 'water'):
            with self.subTest(text=text):
                seen = []
                for number in range(3):
                    page = self.smart(text, exclude=seen[:], limit=2, seed=number + 1)
                    self.assertEqual(len(page['items']), 2)
                    self.assertEqual(page['hasMore'], number < 2)
                    seen.extend(item['id'] for item in page['items'])
                self.assertCountEqual(seen, [self.ids[n] for n in self.water])


if __name__ == '__main__':
    unittest.main()
