"""Recommendation timing through real catalog rows and the renderer's grid."""
from test_style_boundary import CatalogueCase, recommend


class TempoTests(CatalogueCase):
    def loops(self, src, target, seconds, *, mode='strict', bars=4):
        i = self.add('House', 'drums', ['drums'], 'groove')
        with self.cat.write, self.cat.db:
            self.cat.db.execute("UPDATE clips SET kind='loop',bpm=?,duration=? WHERE id=?",
                                (src, seconds, i))
            self.cat.db.execute("UPDATE signals SET kind='loop',tempo=?,seconds=?,role='groove' WHERE id=?",
                                (src, seconds, i))
        result = recommend(self.cat, dict(group='drums', role='groove', style='House', kind='loop',
                                         mode=mode, bpm=target, bars=bars, keyMode='any'))
        return [item for item in result['items'] if item['id'] == i]

    def test_half_time_64_source_beats_fit_32_effective_beats(self):
        item, = self.loops(140, 70, 64 * 60 / 140)
        self.assertEqual((item['bpm'], item['effectiveBpm'], item['beats']), (140, 70, 32))

    def test_double_time_and_half_time_both_use_effective_beats(self):
        for src, target in ((70, 140), (140, 70)):
            with self.subTest(src=src):
                item, = self.loops(src, target, 8 * 60 / target)
                self.assertEqual((item['bpm'], item['effectiveBpm'], item['beats']), (src, target, 8))

    def test_unrenderable_effective_tempos_never_suggested(self):
        self.assertEqual(self.loops(36, 20, 8 * 60 / 18), [])
        self.assertEqual(self.loops(211, 400, 8 * 60 / 422), [])

    def test_effective_beat_ceiling_after_double_time_in_loose_pass(self):
        self.assertEqual(self.loops(70, 140, 40 * 60 / 140, mode='smart'), [])
