"""Filename and in-memory upgrade checks. All fixtures are synthetic."""
import json
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))

import catalog
from character import _SCHEMA
from classify_repair import repair_classifications
import guidance
import sonic


class InstrumentTests(unittest.TestCase):
    def test_pad_preserves_source_instrument(self):
        for name, category, tag in (
            ('atmos_pad_Cmin_140bpm.wav', 'ambient', 'Atmosphere'),
            ('Vocal_PAＤ_wet.wav', 'vocal', 'Vocal'),
            ('ChoirPad_02.wav', 'vocal', 'Choir'),
            ('Guitar_one_shot_pad.wav', 'guitar', 'Guitar'),
            ('人声音垫.wav', 'vocal', 'Vocal'),
            ('PianoPad.wav', 'keys', 'Piano'),
        ):
            with self.subTest(name=name):
                result = sonic.hints(name)
                self.assertEqual(result['category'], category)
                self.assertIn(tag, result['tags'])
                self.assertEqual(result['tags'].count('Pad'), 1)
        result = sonic.hints('Ambient Pads/Vocal Loop Pad 125bpm Fmin.wav')
        self.assertEqual((result['category'], result['kind'], result['key'], result['bpm']),
                         ('vocal', 'loop', 'Fm', 125))
        self.assertIn('Ambient', result['styles'])

    def test_pad_boundaries_and_pack_prefixes(self):
        for name in ('Kick Drum Pad 04.wav', 'Vocal Paddle.wav', 'Padé/PADÉ - Violin.wav'):
            with self.subTest(name=name):
                self.assertNotIn('Pad', sonic.hints(name)['tags'])
        self.assertEqual(sonic.hints('Padé/PADÉ - Pad 1.wav')['tags'], ['Pad'])
        self.assertEqual(sonic.hints('CHIME_ACEAURA_instruments/CHIME_inst_pad_aqua_Csus2.wav')['category'], 'synth')

    def test_specific_hat_and_mixed_cymbals(self):
        result = sonic.hints('Cymbals/HNS4 Cymbals Close Hihats Loop 01 155 BPM.wav')
        self.assertEqual((result['category'], result['kind'], result['bpm']), ('hat', 'loop', 155))
        self.assertEqual(result['tags'], ['Closed Hat', 'Hi-Hat'])
        self.assertEqual(sonic.hints('kit_cymbal_hihat_real_02.wav')['category'], 'hat')
        for name in ('Cymbals Hi Hats Ride.wav', 'Cymbal Crash Hat.wav',
                     'Cymbal and Hi Hat.wav', 'Cymbals + Hats.wav', 'splash_foley_hats.wav'):
            with self.subTest(name=name):
                self.assertEqual(sonic.hints(name)['category'], 'cymbal')

    def test_exhaust_is_fallback_only(self):
        for filename, category in (
            ('Exhausts/LIGHT - Exhaust 39.wav', 'fx'),
            ('Samples/KSHMR_Exhaust_08_Breath.wav', 'fx'),
            ('Drum_Kick_Exhaust_01.wav', 'kick'),
            ('Vocal/Exhaust 01.wav', 'vocal'),
            ('Exhausted 02.wav', 'other'),
            ('Exhaust 2001.wav', 'other'),
        ):
            with self.subTest(filename=filename):
                self.assertEqual(sonic.hints(filename)['category'], category)


class ClassificationUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(catalog.SQL)

    def add(self, path, category, tags, manual=None, state=1):
        path = str(Path(path))
        edits = manual or {}
        values = dict(category=category, tags=tags, kind='shot', bpm=111, bpm_source='user',
                      key='Gm', key_source='user', duration=.4, styles=['House'])
        row = self.db.execute('''INSERT INTO clips(path, name, pack, category, kind, bpm, key,
                      tags, styles, bpm_source, key_source, search, duration, rate, channels,
                      wave, state, manual, fav, played) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                      (path, Path(path).stem, 'Kit', *catalog.metadata(path, values), .4,
                       44100, 1, bytes([19] * 240), state, json.dumps(edits), 1, 73))
        i = row.lastrowid
        blob = _SCHEMA.pack(-3., 7., 0, 8, 300, 1, .02, .82, .2, i)
        guidance.store(self.db, i, path, 'Kit', values, edits, blob)
        return i

    def snapshot(self):
        return {r['id']: dict(r) for r in self.db.execute(
            'SELECT c.*, s.data FROM clips c JOIN signals s USING(id)')}

    def repair(self):
        with patch.object(sonic, 'open_read', side_effect=AssertionError('unexpected audio I/O')):
            return repair_classifications(self.db, catalog.filemeta, catalog.metadata)

    def test_idempotent_search_and_signal_repair(self):
        ids = [self.add('Atmos Pad 01.wav', 'ambient', ['Atmosphere']),
               self.add('Vocal Pad Dry.wav', 'vocal', ['Vocal', 'Dry']),
               self.add('Cymbals Close Hihats 03.wav', 'cymbal', ['Cymbal']),
               self.add('Exhaust 04.wav', 'other', []),
               self.add('Padé/Friends - PADÉ - Violin.wav', 'synth', ['Pad']),
               self.add('Vocal_PAＤ_wet.wav', 'vocal', ['Vocal'])]
        before = self.snapshot()
        self.assertEqual(self.repair(), len(ids))
        after = self.snapshot()
        for i in ids:
            old, new = before[i], after[i]
            hint = sonic.hints(old['path'])
            self.assertEqual((new['category'], new['tags']), (hint['category'], catalog.packed(hint['tags'])))
            self.assertEqual(new['search'], catalog.metadata(old['path'], catalog.filemeta(new))[-1])
            self.assertEqual({k for k in old if old[k] != new[k]} - {'category', 'tags', 'search'}, set())
        self.assertIn('音垫', after[ids[1]]['search'])
        self.assertIn('闭镲', after[ids[2]]['search'])
        self.assertEqual(self.db.execute('SELECT count(*) FROM clips c JOIN signals s USING(id) '
                                         'WHERE c.category<>s.category').fetchone()[0], 0)
        self.assertEqual(self.repair(), 0)
        self.assertEqual(self.snapshot(), after)

    def test_manual_edits_and_pending_items(self):
        self.add('Cymbals Close Hihats 02.wav', 'cymbal', ['Cymbal'], {'category': 'cymbal'})
        self.add('Atmos Pad 03.wav', 'ambient', ['Custom'], {'tags': ['Custom']})
        self.add('Exhaust 01.wav', 'other', [], state=0)
        self.add('Cymbals Hi Hats Ride.wav', 'cymbal', ['Cymbal', 'Ride'])
        before = self.snapshot()
        self.assertEqual(self.repair(), 0)
        self.assertEqual(self.snapshot(), before)
        i = self.add('Exhaust 02.wav', 'other', ['My FX'], {'tags': ['My FX'], 'styles': ['House']})
        self.assertEqual(self.repair(), 1)
        row = self.snapshot()[i]
        self.assertEqual((row['category'], row['tags'], row['styles']), ('fx', '|My FX|', '|House|'))
        self.assertEqual(self.db.execute('SELECT style FROM origins WHERE id=?', (i,)).fetchone()[0], 'house')

    def test_transaction_is_owned_by_caller(self):
        self.add('Cymbals Close Hihats 01.wav', 'cymbal', ['Cymbal'])
        self.db.commit()
        before = self.snapshot()
        self.db.execute('BEGIN IMMEDIATE')
        self.assertEqual(self.repair(), 1)
        self.assertTrue(self.db.in_transaction)
        self.db.rollback()
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.db.execute('PRAGMA user_version').fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main()
