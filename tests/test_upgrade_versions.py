"""Exercise the complete SQLite migration from legacy catalogue versions."""
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))

import catalog  # noqa: E402
import guidance  # noqa: E402
from character import _SCHEMA  # noqa: E402


class UpgradeVersionTests(unittest.TestCase):
    def legacy_db(self, version):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.executescript(catalog.SQL)

        def add(filename, category, bpm=None):
            path = str(Path(filename))
            meta = dict(category=category, kind='loop' if bpm else 'shot', bpm=bpm,
                        bpm_source='name' if bpm else '', tags=[category.title()],
                        styles=[], duration=2)
            i = db.execute('''INSERT INTO clips(path,name,pack,category,kind,bpm,key,tags,
                styles,bpm_source,key_source,search,duration,state)
                VALUES(?,?,'fixture',?,?,?,?,?,?,?,?,?,2,1)''',
                (path, Path(path).stem, *catalog.metadata(path, meta))).lastrowid
            data = _SCHEMA.pack(-3., 7., 0, 10, 700, 1, .02, .82, .2, i)
            guidance.store(db, i, path, 'fixture', meta, {}, data)

        if version == 0:
            db.execute('DROP VIEW flexible')
            db.execute('CREATE VIEW flexible AS SELECT id FROM signals')
            add('Crowd FX.wav', 'kick')
            add('Samples/Kick 120.wav', 'kick')
            add('Cymbals Close Hihats 03.wav', 'cymbal')
        else:
            db.execute('PRAGMA user_version=2')
            # Both v3 repairs apply to this same misclassified loop.
            add('One Shots/Cymbals Close Hihats 120.wav', 'cymbal', 120)
        db.commit()
        return db

    def test_upgrade_and_repeat_without_writes(self):
        hat = ('hat', 'shot', None, '')
        for version, expected in [(0, [('fx', 'shot', None, ''), ('kick', 'loop', 120, 'name'), hat]),
                                  (2, [hat])]:
            with self.subTest(version=version):
                db = self.legacy_db(version)
                catalog._upgrade_evidence(db)
                self.assertFalse(db.in_transaction)
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 3)
                db.execute('SELECT role FROM flexible LIMIT 0')
                rows = db.execute('''SELECT c.category,c.kind,c.bpm,c.bpm_source,
                    s.category,s.kind,s.tempo,c.search FROM clips c JOIN signals s USING(id)
                    ORDER BY c.id''').fetchall()
                self.assertEqual([r[:4] for r in rows], expected)
                self.assertEqual([r[4:7] for r in rows], [e[:3] for e in expected])
                self.assertIn('闭镲', rows[-1]['search'])
                self.assertIn('单发', rows[-1]['search'])
                self.assertNotIn('循环', rows[-1]['search'])
                before = db.total_changes
                db.execute('PRAGMA query_only=ON')
                catalog._upgrade_evidence(db)
                self.assertEqual(db.total_changes, before)

    def test_late_failure_rolls_back_rows_view_and_version(self):
        for version in (0, 2):
            with self.subTest(version=version):
                db = self.legacy_db(version)
                db.execute('''CREATE TRIGGER fail_hat BEFORE INSERT ON signals
                    WHEN NEW.category='hat' AND NEW.kind='shot'
                    BEGIN SELECT RAISE(ABORT, 'injected failure'); END''')
                before = list(db.iterdump())
                with self.assertRaisesRegex(sqlite3.IntegrityError, 'injected failure'):
                    catalog._upgrade_evidence(db)
                self.assertFalse(db.in_transaction)
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], version)
                self.assertEqual(list(db.iterdump()), before)


if __name__ == '__main__':
    unittest.main()
