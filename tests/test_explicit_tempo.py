"""Explicit native tempo is independent of the arrangement playback rate."""
import unittest

from test_style_boundary import CatalogueCase, _parse_intent, recommend


class PromptTempoTests(unittest.TestCase):
    def test_single_tempo_spellings_retain_the_original_prompt_and_target(self):
        for token in ('120BPM', '120 bpm', '１２０ＢＰＭ', 'BPM:120', '速度120',
                      '每分钟120拍', '120 拍', '速度：120 BPM', '速度 120', '速度为120',
                      '速度是120 拍', '，120 BPM'):
            text = '人声切片 ' + token
            intent = _parse_intent(text)
            self.assertEqual((intent.raw, intent.role, getattr(intent, 'native_bpm', None)),
                             (text, 'chop', 120), text)
        self.assertEqual(getattr(_parse_intent('钢琴120.5bpm'), 'native_bpm', None), 120.5)

    def test_808_and_numbered_style_do_not_supply_the_tempo(self):
        for text in ('8-bit 808 140bpm', '8bit 808 bpm:140', '8 bit 808 140 拍'):
            intent = _parse_intent(text)
            self.assertEqual((intent.style, intent.role, getattr(intent, 'native_bpm', None)),
                             ('8-bit', 'low', 140), text)
            self.assertIn(('808',), intent.concepts)

    def test_ambiguous_numbers_negative_phrases_and_filenames_stay_literal(self):
        for text in ('808', '8bit 808', '808bpm', '钢琴120', '120 拍手鼓', '钢琴 8拍',
                     '120 bpm 到 130 bpm', '鼓循环 110-120bpm', '鼓循环 110~120 bpm',
                     '人声切片 120bpm + 140bpm', 'bass >= 120 bpm', '120bpm -loop',
                     '钢琴 不要120bpm', 'bass not 120bpm', 'bass -120bpm', '钢琴 19bpm',
                     '401bpm', '干声 120bpm', '长号 120bpm', 'bass "warm" 120bpm',
                     '钢琴120bpm.wav', '"人声切片120BPM"', '二手钢琴120bpm'):
            self.assertFalse(getattr(_parse_intent(text), 'native_bpm', 0), text)


class TempoRankingTests(CatalogueCase):
    def loop(self, bpm, name, style='House', tag='Vocal Chop', note=''):
        clip_id = self.add(style, 'vocal', [tag], name)
        seconds = 8 * 60 / bpm
        with self.cat.write, self.cat.db:
            self.cat.db.execute("UPDATE clips SET kind='loop',bpm=?,duration=?,key=? WHERE id=?",
                                (bpm, seconds, note, clip_id))
            self.cat.db.execute("UPDATE signals SET kind='loop',tempo=?,seconds=?,role='chop',"
                                "note=?,mode=0 WHERE id=?", (bpm, seconds, note, clip_id))
        return clip_id

    def page(self, prompt='人声切片 120bpm', **kw):
        params = dict(group='vocal', keyMode='any', bpm=120, bars=4, limit=24,
                      mode='smart', seed=0, intent=prompt)
        params.update(kw)
        return recommend(self.cat, params)

    def test_numeric_value_beats_stale_filename_without_a_false_match_label(self):
        stale = self.loop(122, 'vocal chop 120bpm')
        exact = self.loop(120, 'untitled')
        for prompt in ('人声切片120BPM', '人声切片 120 拍', 'vocal chops 120 bpm'):
            a, b = self.page(prompt)['items']
            self.assertEqual((a['id'], b['id']), (exact, stale))
            self.assertIn('匹配「', a['reason'])
            self.assertNotIn('匹配「', b['reason'])

    def test_tempo_alone_uses_numeric_metadata_and_retains_the_group(self):
        self.loop(122, '120bpm')
        exact = self.loop(120, 'unknown')
        for text in ('120bpm', '120 bpm', '每分钟120拍', 'BPM 120'):
            page = self.page(text)
            self.assertEqual(page['intentGroup'], 'vocal')
            self.assertEqual([v['id'] for v in page['items']], [exact], text)
            self.assertFalse(page['hasMore'])

    def test_project_tempo_and_half_time_do_not_change_native_preference(self):
        other = self.loop(60, '120bpm')
        exact = self.loop(120, 'plain')
        a, b = self.page(bpm=60)['items']
        self.assertEqual((a['id'], a['bpm'], a['effectiveBpm'], a['beats']), (exact, 120, 60, 4))
        self.assertEqual((b['id'], b['bpm'], b['effectiveBpm']), (other, 60, 60))
        self.assertEqual(self.page(bpm=150)['items'], [])

    def test_sound_specific_tag_beats_generic_vocal_at_exact_tempo(self):
        self.loop(120, 'vocal 120bpm', tag='Vocal')
        specific = self.loop(122, 'sliced')
        self.assertEqual(self.page('vocal chops 120 bpm')['items'][0]['id'], specific)

    def test_style_preference_and_explicit_filter_still_win(self):
        other = self.loop(120, 'plain', style='House')
        wanted = self.loop(122, 'preferred', style='Trap')
        text = 'Trap 人声切片 120bpm'
        self.assertEqual([v['id'] for v in self.page(text)['items']], [wanted, other])
        rows = self.page(text, mode='strict', style='House')['items']
        self.assertEqual([v['id'] for v in rows], [other])

    def test_explicit_key_still_excludes_an_incompatible_native_match(self):
        self.loop(120, 'wrong', note='F#')
        right = self.loop(122, 'right', note='C')
        item, = self.page(key='C', keyMode='match')['items']
        self.assertEqual((item['id'], item['pitch']), (right, 0))

    def test_rare_native_match_survives_sampling_and_exclusions(self):
        wanted = self.loop(120, 'unmarked')
        for i in range(15):
            self.loop(122, f'other_{i} 120bpm')
        params = dict(mode='wide', limit=1, prompt='vocal 120BPM')
        first = self.page(**params)
        self.assertEqual(first, self.page(**params))
        self.assertTrue(first['hasMore'])
        self.assertEqual(first['items'][0]['id'], wanted)
        self.assertNotEqual(self.page(exclude=[wanted], **params)['items'][0]['id'], wanted)

    def test_unmeasured_shot_can_still_use_literal_filename_as_fallback(self):
        self.add('', 'vocal', ['Vocal Chop'], 'unknown')
        self.add('', 'vocal', ['Vocal Chop'], '1120bpm')
        named = self.add('', 'vocal', ['Vocal Chop'], '120bpm')
        item, *others = self.page('人声切片 120 拍')['items']
        self.assertTrue(all('匹配「' not in x['reason'] for x in others))
        self.assertEqual(item['id'], named)
        self.assertIsNone(item['bpm'])
