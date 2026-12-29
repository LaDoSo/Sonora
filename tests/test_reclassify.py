"""Repair of explicit one-shots promoted to loops by the old v2 migration."""
import json
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))

import catalog  # noqa: E402
import guidance  # noqa: E402
from character import _SCHEMA  # noqa: E402


class ExplicitShotRepairTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(catalog.SQL)

    def add_loop(self, path, *, category='kick', duration=2, source='name', manual=None, state=1):
        manual = manual or {}
        path = str(Path(path))
        m = dict(category=category, kind='loop', bpm=120, key=manual.get('key'),
                 tags=manual.get('tags', [category.title()]), styles=manual.get('styles', []),
                 bpm_source=source, key_source='user' if 'key' in manual else '', duration=duration)
        fields = catalog.metadata(path, m)
        clip_id = self.db.execute('''INSERT INTO clips(
              path,name,pack,category,kind,bpm,key,tags,styles,bpm_source,key_source,search,
              duration,state,fav,played,manual) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,42,?)''',
              (path, Path(path).stem, 'fixture', *fields, duration, state, json.dumps(manual))).lastrowid
        if state == 1:
            data = _SCHEMA.pack(-3., 7., 0, 10, 700, 1, .85, .05, .5, clip_id)
            guidance.store(self.db, clip_id, path, 'fixture', m, manual, data)
        return clip_id

    def test_uses_independent_tempo_and_updates_search_and_signals(self):
        expected = {self.add_loop(f'{folder}/Kick 120.wav'): None for folder in
                    ('One Shots', '单发', '单次', 'ワンショット')}
        expected[self.add_loop('One Shots/Kick 120 BPM.wav')] = 120
        # v2 also selected vocals outside the nominal 1.5–35 second range.
        expected[self.add_loop('One_Shots/Acapellas/Vocal 120.wav', category='vocal', duration=108)] = 120
        self.assertEqual(catalog._repair_explicit_shots(self.db), len(expected))
        for clip_id, bpm in expected.items():
            with self.subTest(clip_id=clip_id):
                row = self.db.execute('''SELECT c.kind,c.bpm,c.bpm_source,s.kind,s.tempo,c.search
                    FROM clips c JOIN signals s USING(id) WHERE id=?''', (clip_id,)).fetchone()
                self.assertEqual(row[:5], ('shot', bpm, 'name' if bpm else '', 'shot', bpm))
                self.assertIn('one shot oneshot 单次 单发', row[5])
                self.assertNotIn('loop 循环', row[5])
        before = self.db.total_changes
        self.assertEqual(catalog._repair_explicit_shots(self.db), 0)
        self.assertEqual(self.db.total_changes, before)

    def test_skips_unconfirmed_shots_explicit_loops_edits_and_errors(self):
        self.add_loop('One Shots/Kick Loop 120.wav')
        self.add_loop('Snapshot/Kick 120.wav')
        self.add_loop('Samples/Kick 120.wav')
        self.add_loop('One Shots/A Kick 120.wav', manual={'kind': 'loop'})
        self.add_loop('One Shots/B Kick 120.wav', manual={'bpm': None})
        self.add_loop('One Shots/C Kick 120.wav', manual={'bpm': 120})
        self.add_loop('One Shots/D Kick 120.wav', source='user')
        self.add_loop('One Shots/E Kick 120.wav', source='audio')
        self.add_loop('One Shots/F Kick 120.wav', state=-1)
        before = self.db.total_changes
        self.assertEqual(catalog._repair_explicit_shots(self.db), 0)
        self.assertEqual(self.db.total_changes, before)

    def test_preserves_user_fields_and_recomputes_role(self):
        edits = {'styles': ['DnB'], 'tags': ['Custom'], 'key': 'Cm', 'usage': 'flex',
                 'category': 'drums'}
        self.add_loop('One Shots/Kick 120.wav', category='drums', manual=edits)
        original = self.db.execute('SELECT data,role FROM signals').fetchone()
        self.assertEqual(original['role'], 'groove')
        self.assertEqual(catalog._repair_explicit_shots(self.db), 1)
        row = self.db.execute('SELECT * FROM clips').fetchone()
        self.assertEqual(json.loads(row['manual']), edits)
        self.assertEqual((row['fav'], row['played'], row['category'], row['key'], row['key_source']),
                         (1, 42, 'drums', 'Cm', 'user'))
        self.assertEqual((row['tags'], row['styles']), ('|Custom|', '|DnB|'))
        self.assertIn('custom dnb', row['search'])
        result = self.db.execute('SELECT data,role,flex,note,source FROM signals').fetchone()
        self.assertEqual(tuple(result), (original['data'], 'hit', 'user', 'Cm', 'user'))
        self.assertEqual(self.db.execute('SELECT style FROM origins').fetchone()[0], 'dnb')

    def test_caller_can_roll_back_all_changes(self):
        self.add_loop('One Shots/Kick 120.wav')
        self.db.commit()
        self.db.execute('BEGIN IMMEDIATE')
        self.assertEqual(catalog._repair_explicit_shots(self.db), 1)
        self.db.rollback()
        row = self.db.execute('''SELECT c.kind,c.bpm,s.kind,s.tempo FROM clips c
                                  JOIN signals s USING(id)''').fetchone()
        self.assertEqual(tuple(row), ('loop', 120, 'loop', 120))


if __name__ == '__main__':
    unittest.main()
