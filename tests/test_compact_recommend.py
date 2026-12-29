"""Compact prompt spelling can affect scoring, not the requested instrument."""
from dataclasses import replace
import unittest

from test_style_boundary import CatalogueCase, _parse_intent, recommend


class CompactIntentTests(unittest.TestCase):
    def assert_same_prompt(self, spaced):
        joined = spaced.replace(' ', '')
        self.assertEqual(_parse_intent(joined), replace(_parse_intent(spaced), raw=joined), joined)

    def test_explicit_tempo_keeps_its_spelling_and_position(self):
        for text in ('人声切片 120BPM', '120BPM 人声切片', '钢琴 １２０拍',
                     '吉他 120.5bpm', '鼓循环 bpm:120', 'DnB 鼓循环 174bpm'):
            self.assert_same_prompt(text)

    def test_kind_remains_a_filter_without_becoming_a_keyword(self):
        for text in ('底鼓 单发', '开镲 单次', '军鼓 循环', '贝斯 loop', '人声切片 单发'):
            self.assert_same_prompt(text)
        self.assertEqual(_parse_intent('底鼓单发').keywords, ['底鼓'])

    def test_style_and_mood_keep_their_own_meaning(self):
        for text in ('Trap 军鼓', 'DnB 贝斯', '水声 氛围', 'Trap 军鼓 单发', 'LoFi 钢琴'):
            self.assert_same_prompt(text)
        self.assertIn('dirty', _parse_intent('LoFi钢琴').moods)

    def test_unrecognised_and_ambiguous_words_and_filenames_are_preserved(self):
        for text in ('波表120bpm', '钢琴120', '过门鼓循环', '康加鼓循环', '二手钢琴120bpm',
                     '人声切片120BPM.wav', '"人声切片120BPM"', '“钢琴120bpm”'):
            self.assertEqual(_parse_intent(text).keywords, [text.casefold()], text)

    def test_negation_and_longer_prompts_retain_existing_token_boundaries(self):
        self.assertEqual(_parse_intent('-人声切片120BPM').exclude_terms, [('人声切片120bpm',)])
        intent = _parse_intent('人声切片120BPM -loop')
        self.assertEqual(intent.keywords, ['人声切片120bpm'])
        self.assertIn('loop', intent.exclude_terms[0])
        self.assertEqual(_parse_intent('钢琴120bpm 加花').keywords, ['钢琴120bpm', '加花'])


class CompactRankingTests(CatalogueCase):
    def test_tempo_keyword_ranks_the_same_shots_and_keeps_the_original_prompt(self):
        plain = self.add('', 'vocal', ['Vocal Chop'], 'Plain')
        target = self.add('', 'vocal', ['Vocal Chop'], 'Target 120bpm')
        for text in ('人声切片 120BPM', '人声切片120BPM'):
            page = recommend(self.cat, dict(group='drums', mode='smart', bpm=150, bars=4,
                             keyMode='auto', seed=0, intent=text))
            self.assertEqual((page['intent'], page['intentGroup']), (text, 'vocal'))
            self.assertEqual([clip['id'] for clip in page['items']], [target, plain])
            self.assertIn(text, page['items'][0]['reason'])
