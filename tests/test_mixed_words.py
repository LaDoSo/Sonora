"""A compact library query must describe one complete, known sound."""
from test_style_boundary import CatalogueCase, catalog


class MixedWordTests(CatalogueCase):
    def browse(self, text, **options):
        return [row['id'] for row in self.cat.query(dict(text=text, **options))['items']]

    def test_styles_and_chinese_sounds_are_both_required(self):
        hit = self.add('Trap', 'snare', ['Snare'], 'Dry')
        self.add('House', 'snare', ['Snare'], 'Other')
        self.add('Trap', 'kick', ['Kick'], 'Low')
        self.assertEqual(self.browse('ＴＲＡＰ军鼓'), [hit])
        self.assertEqual(self.browse('Trap军鼓单发'), [hit])
        self.assertFalse(self.browse('Trap军鼓', category='kick'))
        self.assertFalse(self.browse('Trap军鼓', kind='loop'))

    def test_kind_suffix_does_not_consume_part_of_a_longer_sound(self):
        single = self.add('', 'kick', ['Kick'], 'Hit')
        loop = self.add('', 'kick', ['Kick'], 'Pattern')
        self.cat.edit(loop, {'kind': 'loop'})
        self.add('', 'snare', ['Snare'], 'Other')
        self.assertEqual(self.browse('底鼓单发'), [single])
        self.assertEqual(self.browse('底鼓单次'), [single])
        self.assertEqual(self.browse('底鼓循环'), [loop])
        self.assertEqual(self.browse('底鼓loop'), [loop])
        self.assertEqual(catalog._parse_search('Trap高频鼓循环'), catalog._parse_search('Trap 高频鼓循环'))

    def test_vocal_chop_and_explicit_tempo_match_edits(self):
        good = self.add('', 'vocal', ['Vocal Chop'], 'Chopped')
        manual = self.add('', 'vocal', ['Other'], 'Edited')
        other = self.add('', 'vocal', ['Vocal', 'Chop'], 'Separate')
        self.add('', 'vocal', ['Vocal Chop'], 'Unknown tempo')
        self.cat.edit(good, {'bpm': 120})
        self.cat.edit(manual, {'tags': ['人声切片'], 'bpm': 120})
        self.cat.edit(other, {'bpm': 120})
        for q in ('人声切片120BPM', '120bpm人声切片', '人声切片120拍', '人声切片BPM:120'):
            self.assertCountEqual(self.browse(q), [good, manual], q)
        self.assertFalse(self.browse('人声切片123bpm'))

    def test_dnb_is_one_genre_and_drum_loop_stays_atomic(self):
        bass = self.add('Drum & Bass', 'bass', ['Bass'], 'Sub')
        target = self.add('Drum & Bass', 'drums', ['Drums'], 'Full')
        kick = self.add('Drum & Bass', 'kick', ['Kick'], 'Kicks')
        self.add('Future Bass', 'bass', ['Bass'], 'Different')
        for clip in (target, kick):
            self.cat.edit(clip, {'bpm': 174, 'kind': 'loop'})
        for q in ('DnB贝斯', 'D&B贝斯', '贝斯DnB'):
            self.assertEqual(self.browse(q), [bass], q)
        self.assertEqual(self.browse('DnB鼓循环174bpm'), [target])
        self.assertFalse(self.browse('DnB鼓循环170bpm'))

    def test_same_stem_quotes_exclusions_and_filenames(self):
        wanted = self.add('Trap', 'snare', ['Snare'], 'Dry')
        exact = self.add('', 'fx', ['FX'], 'Trap军鼓')
        suffix = self.add('', 'fx', ['FX'], 'Trap军鼓_02')
        self.assertCountEqual(self.browse('Trap军鼓'), [wanted, exact])
        self.assertEqual(self.browse('Trap军鼓', category='fx'), [exact])
        self.assertCountEqual(self.browse('“Trap军鼓”'), [exact, suffix])
        self.assertEqual(self.browse('Trap军鼓.wav'), [exact])
        self.assertEqual(self.browse('Trap军鼓_02.wav'), [suffix])
        self.assertEqual(self.browse('-Trap军鼓'), [wanted])
        self.assertEqual(self.browse('-"Trap军鼓"'), [wanted])

    def test_all_parts_are_complete_and_unambiguous(self):
        for q in ('LoFi 钢琴', 'FutureBass 人声切片', '军鼓声 单次', '人声切片 120.5bpm', '军鼓 循环'):
            self.assertEqual(catalog._parse_search(q.replace(' ', '')), catalog._parse_search(q), q)
        for q in ('女声切片', '金属撞击', '过门鼓循环', 'Trap过门鼓循环', '底鼓120', '氛围钢琴', '未来贝斯单发', '水晶单发',
                  'Trap_军鼓', 'Trap军鼓2', 'Trap军鼓v2', 'Trap军鼓.wav', '军鼓单发.mp3',
                  '军鼓军鼓', '军鼓snare', 'snare军鼓', 'Trap军鼓DnB', '鼓循环单发', 'Trap军鼓loop120bpm'):
            self.assertEqual(catalog._parse_search(q), ([(False, 'literal', catalog.norm(q), ())], False), q)
        for q in ('未来贝斯', '贝斯浩室', '人声切片', '鼓循环', '高频鼓循环', '旋律dubstep'):
            self.assertEqual(catalog._parse_search(q), ([(False, *catalog._SEARCH_WORDS[q])], False), q)
        self.assertEqual(catalog._parse_search('Trap军鼓 -loop')[0][0][1], 'literal')
        self.assertEqual(catalog._parse_search('pad -Trap军鼓')[0][1][1], 'literal')
