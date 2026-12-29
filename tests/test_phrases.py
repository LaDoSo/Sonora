"""Regression coverage for exclusions and modifiers in complete requests."""
import unittest

from test_style_boundary import CatalogueCase, _SCHEMA, recommend


class PhraseIntentTests(CatalogueCase):
    def ids(self, phrase):
        query = dict(group='drums', mode='smart', style='Drum & Bass', supplement=True,
                     bpm=120, bars=4, keyMode='any', seed=1, limit=24, intent=phrase)
        return [item['id'] for item in recommend(self.cat, query)['items']]

    def test_voice_exclusion_preserves_rain_and_ambient_targets(self):
        rain = self.add('', 'ambient', ['Atmosphere'], 'Rain on Glass')
        voice = self.add('', 'ambient', ['Atmosphere'], 'Rain with Voice')
        wind = self.add('', 'ambient', ['Atmosphere'], 'Wind in Trees')
        self.add('', 'vocal', ['Vocal'], 'Rain Vocal')
        self.add('', 'snare', ['Snare'], 'Snare')
        # The unqualified request must include the mixed bed for this test to
        # distinguish exclusion from an accidental change of category.
        self.assertCountEqual(self.ids('雨声'), [rain, voice])
        for phrase, expected in [('不要人声的雨声', [rain]), ('没有人声的氛围', [rain, wind]),
                                 ('有没有雨声', [rain, voice]), ('不要人声和风声的氛围', [rain])]:
            with self.subTest(phrase=phrase):
                self.assertCountEqual(self.ids(phrase), expected)

    def test_excluding_one_nature_sound_keeps_the_other_beds(self):
        sea = self.add('', 'ambient', ['Atmosphere'], 'Ocean Waves')
        sea_birds = self.add('', 'ambient', ['Atmosphere'], 'Ocean Waves Birds')
        self.add('', 'ambient', ['Atmosphere'], 'Rainstorm')
        self.assertCountEqual(self.ids('海浪'), [sea, sea_birds])
        for phrase in ('海浪，不要鸟鸣', '不要鸟鸣的海浪', 'ocean without birds'):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.ids(phrase), [sea])
        self.assertCountEqual(self.ids('不要雨声的氛围'), [sea, sea_birds])

    def test_gulls_are_kept_for_surf_unless_birds_are_excluded(self):
        gull = self.add('', 'ambient', ['Atmosphere'], 'Seagull Waves')
        surf = self.add('', 'ambient', ['Atmosphere'], 'Ocean Waves')
        cn_gull = self.add('', 'ambient', ['Atmosphere'], '海浪 海鸥')
        self.assertCountEqual(self.ids('海浪'), [gull, surf, cn_gull])
        for phrase in ('海浪，不要鸟鸣', '不要鸟叫的海浪', 'ocean without birds'):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.ids(phrase), [surf])

    def test_atmospheric_drums_and_unqualified_beds_have_distinct_groups(self):
        bed = self.add('', 'ambient', ['Atmosphere'], 'Mountain Ambience')
        snare = self.add('', 'snare', ['Snare'], 'Snare')
        self.assertEqual(self.ids('氛围感的鼓'), [snare])
        self.assertEqual(self.ids('柔和氛围'), [bed])
        self.assertEqual(self.ids('氛围铺底'), [bed])

    def test_snare_after_excluded_kick_is_not_a_generic_drum_request(self):
        snare = self.add('', 'snare', ['Snare'], 'Snare')
        self.add('', 'kick', ['Kick'], 'Kick')
        self.add('', 'clap', ['Clap'], 'Clap')
        for phrase in ('不要底鼓的军鼓', '军鼓，不要底鼓', '不要底鼓只要军鼓'):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.ids(phrase), [snare])

    def test_gender_exclusion_preserves_the_chop_role(self):
        tags = ['Vocal', 'Vocal Chop']
        female = self.add('', 'vocal', tags + ['Female'], 'Female Vocal Chop')
        both = self.add('', 'vocal', tags + ['Female', 'Male'], 'Female and Male Vocal Chop')
        self.add('', 'vocal', tags + ['Male'], 'Male Vocal Chop')
        self.add('', 'vocal', ['Vocal', 'Female'], 'Female Vocal Phrase')
        self.add('', 'snare', ['Snare'], 'Snare')
        self.assertCountEqual(self.ids('女声切片'), [female, both])
        self.assertEqual(self.ids('不要男声的女声切片'), [female])

    def test_kickless_drum_loop_selects_top_instead_of_full_loop(self):
        top = self.add('', 'drums', ['Top Loop'], 'Drum Loop No Kick')
        full = self.add('', 'drums', ['Full Loop'], 'Full Drum Loop')
        kick = self.add('', 'kick', ['Kick'], 'Kick Loop')
        for clip_id in (top, full, kick):
            self.cat.edit(clip_id, {'kind': 'loop', 'bpm': 120})
        # Give all loops a complete 4-beat bar with a plausible spectrum, so
        # the excluded kick loop and the full loop are genuine alternatives.
        with self.cat.write, self.cat.db:
            for clip_id, low, high in [(top, .04, .50), (full, .30, .30), (kick, .85, .05)]:
                data = _SCHEMA.pack(-3., 7., 0, 10, 1950, 4, low, high, .50, clip_id)
                self.cat.db.execute('UPDATE clips SET duration=2 WHERE id=?', (clip_id,))
                self.cat.db.execute('UPDATE signals SET seconds=2, data=? WHERE id=?', (data, clip_id))
        self.add('', 'snare', ['Snare'], 'Snare')
        self.assertEqual(self.ids('鼓循环'), [full])
        self.assertEqual(self.ids('底鼓循环'), [kick])
        for phrase in ('不带底鼓的鼓循环', '无底鼓的鼓组', 'no-kick loop'):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.ids(phrase), [top])

    def test_no_drums_without_a_separator_still_selects_ambience(self):
        bed = self.add('', 'ambient', ['Atmosphere'], 'Mountain Ambience')
        drums = self.add('', 'ambient', ['Atmosphere', 'Drum'], 'Rhythmic Ambience')
        self.add('', 'snare', ['Snare'], 'Snare')
        self.assertCountEqual(self.ids('氛围'), [bed, drums])
        for phrase in ('无鼓氛围', '氛围 不要鼓'):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.ids(phrase), [bed])

    def test_ambient_is_a_modifier_of_piano(self):
        piano = self.add('', 'keys', ['Piano'], 'Soft Piano C4')
        self.add('', 'keys', ['Bell'], 'Soft Bell C4')
        self.add('', 'ambient', ['Atmosphere'], 'Ambient Piano Room')
        for phrase in ('氛围感钢琴', '温暖的氛围钢琴', 'ambient piano'):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.ids(phrase), [piano])

    def test_ambient_female_voice_does_not_return_a_sound_effect(self):
        female = self.add('', 'vocal', ['Female', 'Vocal'], 'Female Vocal')
        self.add('', 'vocal', ['Male', 'Vocal'], 'Male Vocal')
        self.add('', 'ambient', ['Atmosphere'], 'Ghost Ambiance - Female Fall')
        self.assertEqual(self.ids('氛围感女声'), [female])

    def test_negative_tone_does_not_swallow_the_hat_part(self):
        hat = self.add('', 'hat', ['Hi-Hat'], 'Muted Hi-Hat')
        bright = self.add('', 'hat', ['Hi-Hat'], 'Bright Hi-Hat')
        self.add('', 'snare', ['Snare'], 'Snare')
        # A hat needs a low bass fraction to be eligible for the part filter.
        with self.cat.write, self.cat.db:
            for clip_id in (hat, bright):
                data = _SCHEMA.pack(-3., 7., 0, 10, 700, 1, .02, .32, .15, clip_id)
                self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, clip_id))
        self.assertCountEqual(self.ids('踩镲'), [hat, bright])
        self.assertEqual(self.ids('不要太亮的踩镲'), [hat])

    def test_specific_water_bed_keeps_its_nature_concept(self):
        water = self.add('', 'ambient', ['Atmosphere'], 'Water Stream')
        self.add('', 'ambient', ['Atmosphere'], 'Birds in Trees')
        self.add('', 'keys', ['Piano'], 'Water Piano')
        self.assertEqual(self.ids('水声 氛围'), [water])


if __name__ == '__main__':
    unittest.main()
