"""Timbre, instrument and negation boundaries in the recommendation box."""
import unittest

from test_style_boundary import CatalogueCase, _SCHEMA, _parse_intent, recommend


class SoundPromptTests(unittest.TestCase):
    def test_named_takes_follow_the_instrument_in_both_languages(self):
        for prompts, wanted in [
            (('干女声', '干 女声', '干的女声', '女声干声', 'dry female vocals'), ('dry',)),
            (('湿人声', '湿声 男声', 'wet vocals'), ('wet',)),
            (('软底鼓', '柔和的底鼓', 'soft kick', 'gentle kick', '软军鼓'), ('soft',)),
            (('干电吉他', 'dry electric guitar'), ('electric', 'dry')),
            (('木吉他', '原声吉他', 'acoustic guitar'), ('acoustic',)),
            (('干人声切片', 'dry vocal chops'), ('vocal chop', 'dry')),
        ]:
            for text in prompts:
                self.assertEqual(_parse_intent(text).prompt_tags, wanted, text)

    def test_lists_do_not_make_an_excluded_timbre_a_positive_mood(self):
        for text in ('贝斯不要808和失真', '贝斯不要失真和808',
                     'bass without 808 or distortion', 'bass no distorted and 808'):
            intent = _parse_intent(text)
            self.assertEqual(intent.category, 'bass', text)
            self.assertFalse(intent.prompt_tags or intent.concepts or intent.moods, text)
            self.assertEqual(len(intent.exclude_terms), 2, text)
            self.assertIn('distorted', {t for phrase in intent.exclude_terms for t in phrase}, text)
        intent = _parse_intent('DnB 不要失真和混响的软底鼓')
        self.assertEqual((intent.style, intent.part, intent.prompt_tags), ('drum & bass', 'kick', ('soft',)))
        self.assertEqual(len(intent.exclude_terms), 2)

    def test_negative_guitar_phrases_do_not_capture_the_target(self):
        for text in ('bass without electric guitar', 'bass -acoustic-guitar',
                     'bass no electric_guitars or drums', '贝斯不要木吉他和鼓'):
            intent = _parse_intent(text)
            self.assertEqual(intent.category, 'bass', text)
            self.assertNotIn('guitar', intent.keywords, text)

    def test_moods_literals_and_ambiguous_descriptions_stay_unconstrained(self):
        for text in ('干净女声', '轻柔底鼓', '干声', 'dry', '干声和湿声人声', '干人声 Distorted',
                     '干净的底鼓', 'dryer vocal', 'softness kick', 'distribution bass',
                     'dry vocal.wav', '"dry vocal"', 'soft drum loop', 'soft ambient pad',
                     '干声 特效', '电钢琴', 'DnB 滚贝斯', 'dry growl bass', '干一段女声'):
            self.assertFalse(_parse_intent(text).prompt_tags, text)
        self.assertEqual(_parse_intent('无底鼓的鼓循环').part, 'top')
        self.assertEqual(_parse_intent('dry vocal 120bpm').native_bpm, 120)
        self.assertEqual(_parse_intent('干声 女声 120bpm').prompt_tags, ('dry', 'female'))


class SoundRankingTests(CatalogueCase):
    def page(self, prompt, **kw):
        options = dict(group='drums', keyMode='auto', bpm=120, bars=4,
                       mode='smart', seed=0, limit=24, intent=prompt)
        options.update(kw)
        return recommend(self.cat, options)

    def ids(self, prompt, **kw):
        return [r['id'] for r in self.page(prompt, **kw)['items']]

    def kick(self, tags, name, style=''):
        clip_id = self.add(style, 'kick', ['Kick', *tags], name)
        data = _SCHEMA.pack(-3., 7., 0, 10, 400, 1, .85, .05, .10, clip_id)
        with self.cat.write, self.cat.db:
            self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, clip_id))
        return clip_id

    def test_take_matches_beat_broad_moods_and_never_replace_a_voice_requirement(self):
        self.add('', 'vocal', ['Female', 'Wet'], 'female short')
        self.add('', 'vocal', ['Male', 'Dry'], 'male')
        other = self.add('', 'vocal', ['Female', 'Short'], 'female punch')
        wanted = self.add('', 'vocal', ['Female', 'Dry'], 'untitled')
        for text in ('干女声', 'dry female vocal'):
            actual = self.page(text)['items']
            self.assertEqual([r['id'] for r in actual], [wanted, other], text)
            self.assertIn('匹配「', actual[0]['reason'])
            self.assertNotIn('匹配「', actual[1]['reason'])

    def test_dry_and_wet_are_distinct_from_clean_and_distorted(self):
        dry = self.add('', 'vocal', ['Dry', 'Distorted'], 'one')
        wet = self.add('', 'vocal', ['Wet', 'Clean'], 'two')
        neutral = self.add('', 'vocal', ['Vocal'], 'three')
        self.assertEqual(self.ids('湿人声'), [wet, neutral])
        self.assertEqual(self.ids('干人声'), [dry, neutral])
        self.assertCountEqual(self.ids('人声不要干声'), [wet, neutral])
        for text in ('人声不要干声和混响', '人声不要失真和混响', 'vocal without distortion or reverb'):
            self.assertEqual(self.ids(text), [neutral], text)

    def test_prefer_instrument_before_tone_when_the_requested_take_runs_out(self):
        self.add('', 'guitar', ['Electric', 'Wet'], 'electric generic')
        other = self.add('', 'guitar', ['Acoustic', 'Dry'], 'dry')
        source = self.add('', 'guitar', ['Electric'], 'unnamed')
        exact = self.add('', 'guitar', ['Electric', 'Dry'], 'guitar')
        for text in ('干电吉他', 'dry electric guitar'):
            rows = self.page(text)['items']
            self.assertEqual([v['id'] for v in rows], [exact, source, other], text)
            self.assertEqual(['匹配「' in v['reason'] for v in rows], [True, False, False])

    def test_clean_take_does_not_fall_back_to_labelled_distortion(self):
        self.add('', 'guitar', ['Electric', 'Distorted'], 'one')
        neutral = self.add('', 'guitar', ['Electric'], 'two')
        wanted = self.add('', 'guitar', ['Electric', 'Clean'], 'three')
        for text in ('清音电吉他', 'clean electric guitar'):
            self.assertEqual(self.ids(text), [wanted, neutral], text)

    def test_negative_instrument_preserves_unrelated_electric_sounds(self):
        electric = self.add('', 'guitar', ['Electric'], 'unnamed')
        acoustic = self.add('', 'guitar', ['Acoustic'], 'untitled')
        piano = self.add('', 'keys', ['Rhodes', 'Electric'], 'piano')
        bass = self.add('', 'bass', ['Electric'], 'bass')
        self.assertEqual(self.ids('吉他不要电吉他'), [acoustic])
        self.assertEqual(self.ids('guitar without acoustic guitar'), [electric])
        self.assertEqual(self.ids('electric piano without electric guitar'), [piano])
        self.assertEqual(self.ids('bass without electric guitar'), [bass])

    def test_exclusions_match_whole_words_and_distinct_labels(self):
        self.add('', 'bass', ['Distorted'], 'one')
        self.add('', 'bass', ['Bass'], 'distortion_take')
        self.add('', 'bass', ['808'], 'three')
        safe = self.add('', 'bass', ['Bass'], 'distribution analogue')
        for text in ('贝斯不要808和失真', 'bass without 808 or distortion', 'bass -808 -distorted'):
            self.assertEqual(self.ids(text), [safe], text)

    def test_soft_kick_keeps_hard_negations_and_genre_priority(self):
        self.kick(['Soft', 'Distorted'], 'dirty', 'Trap')
        genre = self.kick(['Kick'], 'genre', 'Trap')
        soft = self.kick(['Soft'], 'untitled', 'House')
        self.assertEqual(self.ids('软底鼓不要失真'), [soft, genre])
        self.assertEqual(self.ids('Trap 柔和底鼓不要失真'), [genre, soft])
        self.assertEqual(self.ids('Trap soft kick no distortion', style='House', mode='strict'), [soft])

    def test_the_conjunction_in_a_timbre_is_not_a_separator(self):
        self.kick(['Soft'], 'one')
        self.kick(['Distorted'], 'two')
        wanted = self.kick(['Kick'], 'three')
        for text in ('底鼓不要柔和和失真', '底鼓不要失真和柔和', '不要柔和或失真的底鼓',
                     '底鼓不要柔和、失真', 'kick without gentle or distorted'):
            intent = _parse_intent(text)
            self.assertEqual(intent.part, 'kick', text)
            self.assertEqual(len(intent.exclude_terms), 2, text)
            self.assertEqual(self.ids(text), [wanted], text)

    def test_rare_label_survives_sampling_and_excluded_ids(self):
        for i in range(18):
            self.kick(['Acoustic'], f'warm kick {i}')
        rare = self.kick(['Soft'], 'untitled')
        text = '柔和底鼓'
        for seed in (0, 1, 9):
            rows = self.ids(text, limit=8, seed=seed)
            self.assertTrue(rows)
            self.assertEqual(rows[0], rare)
            self.assertEqual(rows, self.ids(text, seed=seed)[:8])
            self.assertFalse(set(rows).intersection(self.ids(text, seed=seed, exclude=rows)))
