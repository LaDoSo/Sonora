"""Complete English inflections and scoped exclusions in both search surfaces."""
from test_style_boundary import CatalogueCase, _SCHEMA, _parse_intent, catalog, recommend


class SampleWordTests(CatalogueCase):
    def browse(self, text, **options):
        return [i['id'] for i in self.cat.query(dict(text=text, **options))['items']]

    def smart(self, text, **options):
        q = dict(group='drums', mode='smart', bpm=120, bars=4, limit=24, seed=1,
                 keyMode='any', intent=text)
        q.update(options)
        return [i['id'] for i in recommend(self.cat, q)['items']]

    def test_only_known_plural_forms_become_filters(self):
        for singular, plural in (('snare', 'snares'), ('piano', 'PIANOS'), ('pad', 'ＰＡＤＳ'),
                                 ('crash', 'crashes'), ('melody', 'melodies'), ('chord', 'chords'),
                                 ('鼓加花', 'drum-fills'), ('top loop', 'top_loops'),
                                 ('开镲', 'open hi-hats'), ('闭镲', 'closed_hi_hats')):
            self.assertEqual(catalog._parse_search(singular), catalog._parse_search(plural), plural)
        for name in ('sd', 'bd', 'hh', 'gtr', 'snares01', 'chords.wav', 'early-days', 'foobars'):
            self.assertEqual(catalog._parse_search(name)[0], [(False, 'literal', name, ())])

    def test_unquoted_terms_use_metadata_quotes_use_text_and_edits_still_apply(self):
        wanted = self.add('', 'keys', ['Piano'], 'Soft')
        named = self.add('', 'keys', ['Bell'], 'Pianos_Bell')
        custom = self.add('', 'keys', ['Other'], 'Old')
        self.cat.edit(custom, {'tags': ['Pianos']})
        self.assertCountEqual(self.browse('pianos'), [wanted, custom])
        self.assertCountEqual(self.browse('钢琴'), [wanted, custom])
        self.assertEqual(self.browse('keys -pianos'), [named])
        self.assertCountEqual(self.browse('“pianos”'), [named, custom])
        self.assertEqual(self.browse('keys -"pianos"'), [wanted])
        self.assertFalse(self.browse('pianos', category='kick'))
        self.assertEqual(self.browse('Pianos_Bell'), [named])

    def test_complete_phrase_before_single_words_with_genre_and_bpm(self):
        target = self.add('Drum & Bass', 'vocal', ['Vocal Chop', 'Female'], 'V01')
        other = self.add('Drum & Bass', 'vocal', ['Vocal', 'Female'], 'Vocal-Chops Demo')
        self.add('House', 'vocal', ['Vocal Chop', 'Female'], 'V02')
        for i in (target, other):
            self.cat.edit(i, {'bpm': 120})
        for q in ('D & B 女声 vocal-chops 120 BPM', 'DnB female vocal   chops 120拍',
                  'D n B 人声切片 BPM:120', '鼓打贝斯 vocal_chops 120bpm'):
            self.assertEqual(self.browse(q), [target], q)
        self.assertEqual(self.browse('D&B vocals -vocal chops'), [other])
        self.assertEqual(self.browse('"vocal-chops"'), [other])
        self.assertFalse(self.browse('D & B vocal-chops 125bpm'))

    def test_mixed_hat_separators_do_not_negate_just_open_or_closed(self):
        a = self.add('', 'hat', ['Open Hat'], 'Bright')
        b = self.add('', 'hat', ['Closed Hat'], 'Open Kit')
        for q in ('open hi-hat', 'open hi-hats', 'open_hi_hats', 'open-hi-hats'):
            self.assertEqual(self.browse(q), [a], q)
            self.assertEqual(self.browse('hats -' + q), [b], q)

    def test_shot_exclusions_keep_loops_even_when_separated_by_spaces(self):
        hit = self.add('', 'snare', ['Snare'], 'Dry')
        loop = self.add('', 'snare', ['Snare'], 'Rhythm')
        self.cat.edit(loop, {'kind': 'loop', 'bpm': 120})
        data = _SCHEMA.pack(-3., 7., 0, 10, 1950, 4, .30, .30, .50, loop)
        with self.cat.db as db:
            db.execute('UPDATE clips SET duration=2 WHERE id=?', (loop,))
            db.execute('UPDATE signals SET seconds=2, data=? WHERE id=?', (data, loop))
        for get in (self.browse, self.smart):
            self.assertCountEqual(get('snare'), [hit, loop])
            for word in ('one shots', 'one_shots', 'one-shot', 'oneshots', 'shots', '单发', '单次'):
                self.assertEqual(get('snare -' + word), [loop], word)
                self.assertEqual(get('snare ' + word), [hit], word)
        self.assertEqual(self.smart('snare without one shots'), [loop])
        self.assertFalse(self.smart('snare -one shots', kind='shot'))

    def test_vocal_chop_exclusion_leaves_ordinary_voice_available(self):
        voice = self.add('', 'vocal', ['Vocal', 'Female'], 'Sung')
        chop = self.add('', 'vocal', ['Vocal Chop', 'Female'], 'Cut')
        self.assertCountEqual(self.smart('vocal'), [voice, chop])
        for word in ('vocal chops', 'vocal-chops', 'vocal_chop', 'vocalchops', '人声切片'):
            self.assertEqual(self.smart(word), [chop], word)
            self.assertEqual(self.smart('vocal -' + word), [voice], word)
            self.assertEqual(self.smart('女声 不要' + word), [voice], word)

    def test_english_and_mixed_lists_dont_request_an_excluded_group(self):
        bed = self.add('', 'ambient', ['Atmosphere'], 'Shore')
        drums = self.add('', 'ambient', ['Atmosphere', 'Drum'], 'Beat')
        voice = self.add('', 'ambient', ['Atmosphere', 'Voice'], 'Spoken')
        self.add('', 'snare', ['Snare'], 'Dry')
        self.add('', 'vocal', ['Vocal'], 'Sung')
        self.assertCountEqual(self.smart('ambient'), [bed, drums, voice])
        for q in ('ambient without drums and vocals', 'ambient no vocals or drums',
                  '氛围 不要drums和人声', '氛围 不要鼓和vocals', 'ambient exclude vocals and 鼓'):
            self.assertEqual(self.smart(q), [bed], q)

    def test_negative_list_preserves_styles_and_kickless_phrase(self):
        for style in ('Bass House', 'Drum & Bass', 'Future Bass'):
            parsed = _parse_intent('ambient without vocals and ' + style)
            self.assertEqual(parsed.style, style.casefold())
            self.assertEqual(parsed.group, 'fx')
            self.assertEqual(len(parsed.exclude_terms), 1)
        self.assertEqual(_parse_intent('no kick loop').part, 'top')
        for q in ('drums no kick and snare', 'drums without hi hats or claps'):
            parsed = _parse_intent(q)
            self.assertFalse(parsed.part)
            self.assertEqual(len(parsed.exclude_terms), 2)
