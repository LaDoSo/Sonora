"""Regression tests for recommendation boundaries on a temporary catalogue."""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
import wave
import math
import struct
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1] / 'engine'
sys.path.insert(0, str(ENGINE))

import catalog  # noqa: E402
import guidance  # noqa: E402
import sonic  # noqa: E402
from character import _SCHEMA  # noqa: E402
from recommend import recommend, _parse_intent  # noqa: E402


class CatalogueCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.cat = catalog.Catalog(self.root / 'catalog')
        self.next_id = 0

    def tearDown(self):
        self.cat.close_current()
        self.temp.cleanup()

    def add(self, style, category, tags, name, *, flexible=False):
        self.next_id += 1
        path = self.root / f'{self.next_id}_{name}.wav'
        path.write_bytes(b'test fixture')
        stat = path.stat()
        styles = [style] if style else []
        kind = 'shot'
        meta = dict(category=category, kind=kind, bpm=None, key=None, tags=tags,
                    styles=styles, bpm_source='', key_source='', duration=1.0,
                    rate=44100, channels=1, wave=bytes([64] * 240))
        fields = catalog.metadata(str(path), meta)
        with self.cat.write, self.cat.db:
            cur = self.cat.db.execute('''INSERT INTO clips(
                path,name,pack,size,stamp,category,kind,bpm,key,tags,styles,
                bpm_source,key_source,search,duration,rate,channels,wave,state)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)''',
                (str(path), name, 'fixture', stat.st_size, stat.st_mtime_ns,
                 *fields, 1.0, 44100, 1, bytes([64] * 240)))
            clip_id = cur.lastrowid
            # Low peak/crest and single transient shape a usable, short hit.
            data = _SCHEMA.pack(-3.0, 7.0, 0, 10, 700, 1, .30, .30, .50, clip_id)
            manual = {'styles': styles} if styles else {}
            guidance.store(self.cat.db, clip_id, str(path), 'fixture', meta, manual, data)
            if flexible:
                self.cat.db.execute("UPDATE signals SET flex='user' WHERE id=?", (clip_id,))
        return clip_id


class StyleBoundaryTests(CatalogueCase):
    def query(self, group, *, category='', part='', role='', mode='smart'):
        return recommend(self.cat, dict(group=group, category=category, part=part,
            role=role, mode=mode, style='Drum & Bass', bpm=174, bars=4,
            keyMode='any', limit=24, seed=1))['items']

    def test_new_path_hints_inherit_dnb_for_each_relevant_part(self):
        cases = [
            ('DNB Kick 01.wav', 'kick'), ('DNB Snare 01.wav', 'snare'),
            ('DNB Crash 01.wav', 'cymbal'), ('DNB Reese Bass 01.wav', 'bass'),
            ('DNB Pad 01.wav', 'synth'), ('DNB Ambient 01.wav', 'ambient'),
        ]
        for name, expected in cases:
            with self.subTest(name=name):
                path = self.root / 'Drum and Bass Pack' / 'Samples' / name
                hint = sonic.hints(str(path))
                self.assertEqual(hint['category'], expected)
                self.assertTrue(any(s.casefold() == 'drum & bass' for s in hint['styles']))
                evidence = sonic.style_evidence(str(path), 'Drum and Bass Pack', hint['styles'])
                self.assertTrue(any(v in ('folder', 'filename') for v in evidence.values()))

    def test_smart_style_boundary_covers_complementary_categories(self):
        # Every role has an explicit DnB, other-style and unlabelled fixture.
        cases = [
            ('drums', 'kick', '', 'hit', ['Kick'], 'Kick'),
            ('drums', 'snare', '', 'hit', ['Snare'], 'Snare'),
            ('drums', 'cymbal', '', 'top', ['Crash'], 'Crash'),
            ('bass', 'bass', '', 'mid', ['Bass'], 'Reese Bass'),
            ('melody', 'synth', '', 'chords', ['Pad'], 'Pad'),
            ('fx', 'ambient', '', 'bed', ['Atmosphere'], 'Ambient'),
        ]
        for group, category, part, role, tags, label in cases:
            with self.subTest(label=label):
                expected = self.add('Drum & Bass', category or ('cymbal' if part else ''), tags,
                                    'DnB ' + label)
                self.add('Techno', category or ('cymbal' if part else ''), tags,
                         'Techno ' + label)
                self.add('', category or ('cymbal' if part else ''), tags,
                         'Unlabelled ' + label)
                items = self.query(group, category=category, part=part, role=role)
                self.assertTrue(items, f'no DnB {label} candidate returned')
                self.assertTrue(all(item['id'] == expected for item in items))
                self.assertTrue(all(item['match'] == 'exact' for item in items))

    def test_smart_can_loosen_tempo_but_never_style(self):
        expected = self.add('Drum & Bass', 'kick', ['Kick'], 'DnB Kick')
        self.add('Techno', 'kick', ['Kick'], 'Techno Kick')
        self.add('', 'kick', ['Kick'], 'Unlabelled Kick')
        items = self.query('drums', category='kick')
        self.assertEqual([item['id'] for item in items], [expected])

    def test_dnb_alias_is_canonicalized_and_new_scan_is_classified(self):
        sample_root = self.root / 'Drum and Bass Pack' / 'Kick'
        sample_root.mkdir(parents=True)
        path = sample_root / 'DNB Kick 174.wav'
        with wave.open(str(path), 'wb') as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(44100)
            frames = b''.join(struct.pack('<h', int(15000 * math.sin(2 * math.pi * 90 * i / 44100) *
                math.exp(-i / 2200))) for i in range(44100))
            wav.writeframes(frames)
        self.cat.scan([self.root / 'Drum and Bass Pack'])
        self.cat.analyze_all(workers=1)
        row = self.cat.db.execute('SELECT * FROM clips WHERE path=?', (str(path),)).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row['state'], 1)
        self.assertEqual(row['category'], 'kick')
        self.assertIn('|Drum & Bass|', row['styles'])
        out = recommend(self.cat, dict(group='drums', category='kick', part='', role='',
            kind='', mode='smart', style='dnb', bpm=174, bars=4, keyMode='any',
            limit=24, seed=1, exclude=[], paths=[], active=[]))
        self.assertTrue(out['items'])
        self.assertTrue(all(item['match'] == 'exact' for item in out['items']))
        self.assertTrue(all('Drum & Bass' in item['styles'] for item in out['items']))

    def test_flex_without_style_requires_a_flexible_sample(self):
        self.add('Techno', 'kick', ['Kick'], 'Standard Kick')
        q = dict(group='drums', category='kick', mode='flex', bpm=174, keyMode='any')
        self.assertEqual(recommend(self.cat, q)['items'], [])
        expected = self.add('', 'kick', ['Kick'], 'Portable Kick', flexible=True)
        items = recommend(self.cat, dict(q, style=''))['items']
        self.assertEqual([(i['id'], i['match']) for i in items], [(expected, 'flex')])
        self.assertEqual(len(recommend(self.cat, dict(q, mode='smart'))['items']), 2)

    def test_manual_dnb_spellings_match_in_both_directions(self):
        auto = self.add('Drum & Bass', 'kick', ['Kick'], 'Direct Kick')
        edited = self.add('', 'kick', ['Kick'], 'Edited Kick')
        self.cat.edit(edited, {'styles': ['DnB', 'D&B'], 'usage': 'flex'})
        self.add('Techno', 'kick', ['Kick'], 'Techno Kick', flexible=True)
        self.add('DB', 'kick', ['Kick'], 'Custom Kick', flexible=True)
        q = dict(group='drums', category='kick', bpm=174, keyMode='any')
        for spelling in ('Drum & Bass', 'DNB', 'D&B', 'D & B', 'Drum and Bass', '鼓打贝斯'):
            with self.subTest(spelling=spelling):
                items = recommend(self.cat, dict(q, style=spelling, mode='strict'))['items']
                self.assertCountEqual([(i['id'], i['match'], i['matchStyle']) for i in items],
                                      [(auto, 'exact', 'Drum & Bass'), (edited, 'exact', 'DnB')])
                items = recommend(self.cat, dict(q, style=spelling, mode='flex'))['items']
                self.assertEqual([(i['id'], i['match']) for i in items], [(edited, 'flex')])

    def test_unicode_styles_keep_their_own_boundaries(self):
        labels = ('かわいい', 'アニメ', 'ジャズ', '___')
        expected = [self.add(label, 'kick', ['Kick'], f'Clip {i} Kick')
                    for i, label in enumerate(('Kawaii', 'Anime', 'ジャズ', '___'))]
        for label, clip_id in zip(labels, expected):
            with self.subTest(label=label):
                items = recommend(self.cat, dict(group='drums', style=label, mode='strict',
                                  category='kick', bpm=174, keyMode='any'))['items']
                self.assertEqual([i['id'] for i in items], [clip_id])

    def test_flex_mode_with_selected_style_does_not_cross_styles(self):
        expected = self.add('Drum & Bass', 'kick', ['Kick'], 'DnB Kick', flexible=True)
        self.add('Techno', 'kick', ['Kick'], 'Techno Kick', flexible=True)
        self.add('', 'kick', ['Kick'], 'Unlabelled Kick', flexible=True)
        items = self.query('drums', category='kick', mode='flex')
        self.assertTrue(items)
        self.assertTrue(all(item['id'] == expected for item in items))
        self.assertTrue(all(item['match'] == 'flex' for item in items))


class IntentTests(CatalogueCase):
    def search(self, intent, group='drums'):
        return recommend(self.cat, dict(intent=intent, group=group, bpm=120,
                         keyMode='any', seed=1))['items']

    def test_hyphens_in_positive_terms_and_minus_prefix(self):
        expected = self.add('', 'hat', ['Hi-Hat', 'Open Hat'], 'Open Hi-Hat')
        closed = self.add('', 'hat', ['Hi-Hat', 'Closed Hat'], 'Closed Hi-Hat')
        snare = self.add('', 'snare', ['Snare'], 'Snare')
        with self.cat.write, self.cat.db:
            for clip_id in (expected, closed):
                data = _SCHEMA.pack(-3., 7., 0, 10, 700, 1, .02, .70, .15, clip_id)
                self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, clip_id))
        self.assertCountEqual([i['id'] for i in self.search('hi-hat')], [expected, closed])
        self.assertEqual([i['id'] for i in self.search('open hi-hat')], [expected])
        self.assertEqual([i['id'] for i in self.search('closed hi-hat')], [closed])
        self.assertEqual([i['id'] for i in self.search('one-shot -hi-hat')], [snare])
        self.assertIn('dirty', _parse_intent('lo-fi').moods)
        self.assertFalse(_parse_intent('lo-fi').exclude_terms)

    def test_negated_kick_does_not_select_a_kick_or_exclude_all_drums(self):
        kick = self.add('', 'kick', ['Kick'], 'Kick')
        snare = self.add('', 'snare', ['Snare'], 'Snare')
        with self.cat.write, self.cat.db:
            data = _SCHEMA.pack(-3., 7., 0, 10, 700, 1, .85, .05, .50, kick)
            self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, kick))
        self.assertEqual([i['id'] for i in self.search('底鼓')], [kick])
        for phrase in ('不要底鼓', '军鼓，不要底鼓', 'snare -kick', '军鼓 -底鼓'):
            with self.subTest(phrase=phrase):
                self.assertEqual([i['id'] for i in self.search(phrase)], [snare])
        self.assertEqual([i['id'] for i in self.search('不要军鼓')], [kick])

    def test_kickless_loop_request(self):
        top = self.add('', 'drums', ['Top Loop'], 'Drum Loop No Kick')
        self.cat.edit(top, {'kind': 'loop', 'bpm': 120})
        snare = self.add('', 'snare', ['Snare'], 'Snare')
        for phrase in ('无底鼓', '无底鼓鼓循环', 'no kick', 'without kick', 'no-kick loop'):
            with self.subTest(phrase=phrase):
                self.assertEqual([i['id'] for i in self.search(phrase)], [top])
        self.assertCountEqual([i['id'] for i in self.search('不要底鼓')], [top, snare])

    def test_negations_use_actual_labels_and_word_boundaries(self):
        female = self.add('', 'vocal', ['Female', 'Vocal'], 'Woman Female Vocal')
        male = self.add('', 'vocal', ['Male', 'Vocal'], 'Man Male Vocal')
        self.assertEqual([i['id'] for i in self.search('女声 不要男声')], [female])
        self.assertEqual([i['id'] for i in self.search('male vocal -female')], [male])
        bell = self.add('', 'keys', ['Bell'], 'Bell')
        piano = self.add('', 'keys', ['Piano'], 'Piano')
        self.assertEqual([i['id'] for i in self.search('风铃，不要钢琴')], [bell])
        self.assertEqual(self.search('钢琴')[0]['id'], piano)


class UpgradeTests(CatalogueCase):
    def test_bare_tempo_recovery_respects_one_shot_folders_and_manual_edits(self):
        root = self.root / 'Drum and Bass Pack'
        folders = ('One Shots', 'Samples', 'Manual A', 'Manual B')
        frames = b''.join(struct.pack('<h', int(14000 * math.sin(2 * math.pi * 85 * i / 44100) *
                          math.exp(-i / 2200))) for i in range(88200))
        for folder in folders:
            path = root / folder / 'Kick 120.wav'
            path.parent.mkdir(parents=True)
            with wave.open(str(path), 'wb') as wav:
                wav.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
                wav.writeframes(frames)
        self.cat.scan([root])
        self.cat.analyze_all(workers=1)
        db = self.cat.db
        ids = {Path(r['path']).parent.name: r['id'] for r in db.execute('SELECT id,path FROM clips WHERE state=1')}
        self.assertCountEqual(ids, folders)

        def tempos():
            return [tuple(db.execute('SELECT kind,bpm FROM clips WHERE id=?', (ids[f],)).fetchone())
                    for f in folders]

        self.assertEqual(tempos()[:2], [('shot', None), ('loop', 120)])
        # Emulate the old catalogue before it inferred loops from bare tempo numbers.
        with db:
            db.execute("UPDATE clips SET kind='shot',bpm=NULL,bpm_source=''")
            db.execute("UPDATE signals SET kind='shot'")
            db.execute('PRAGMA user_version=1')
        self.cat.edit(ids['Manual A'], {'kind': 'shot'})
        self.cat.edit(ids['Manual B'], {'bpm': None})
        catalog._upgrade_evidence(db)
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 3)
        expected = [('shot', None), ('loop', 120), ('shot', None), ('shot', None)]
        self.assertEqual(tempos(), expected)
        self.assertEqual(db.execute('SELECT COUNT(*) FROM clips c JOIN signals s USING(id) '
                                    'WHERE c.kind != s.kind').fetchone()[0], 0)
        before = db.total_changes
        catalog._upgrade_evidence(db)
        self.assertEqual(db.total_changes, before)


if __name__ == '__main__':
    unittest.main()
