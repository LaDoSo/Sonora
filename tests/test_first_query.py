"""Search plans on temporary SQLite rows. No sample files or network needed."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import catalog
import nature


class FirstQueryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cat = catalog.Catalog(folder.name)
        self.addCleanup(self.cat.close_current)
        self.db = self.cat.db

    def populate(self, n):
        with self.db as db:
            db.executemany('''INSERT INTO clips(id,name,rank,state,duration,pack,kind,search,tags)
                              VALUES(?,?,?,1,?,?,'shot','tone','')''',
                           ((i * 3 - 101, None if i % 23 == 0 else ('Tone' if i % 2 else 'tone') + str(i % 5),
                             i % 7, None if i % 13 == 0 else (i % 5) / 2, str(i % 2))
                            for i in range(n)))

    def page(self, **query):
        r = self.cat.query(dict({'limit': 150}, **query))
        return r['total'], [item['id'] for item in r['items']]

    def ordered(self, order='rank,id', where='1'):
        return [r[0] for r in self.db.execute('SELECT id FROM clips WHERE ' + where + ' ORDER BY ' + order)]

    def test_unicode_fragments_boundaries_and_pack_scope(self):
        labels = [None, '', 'WATER', 'watermark', '\0Water', 'ｗａｔｅｒ', 'watｅr', 'WATERdrop',
                  'rain', 'rain forest', 'wind up', '海浪', '流水线', '河水', '雷雨', 'wind chimes',
                  'Forest', 'JUNGLE KICK', 'gull', 'birds', 'beach', 'WAVE surf', 'drizzle',
                  'Electric Piano', '|Electric||Piano|', '电钢', 'ＲＨＯＤＥＳ', 'Wind', 'Thunder']
        rows = [(i + 1, name, labels[-i - 1], str(i % 3)) for i, name in enumerate(labels)]
        with self.db as db:
            db.executemany('INSERT INTO clips(id,name,tags,pack) VALUES(?,?,?,?)', rows)
        for strict in (0, 1):
            db.execute('PRAGMA case_sensitive_like=' + str(strict))
            self.cat.invalidate()
            for key in (*nature.ALIASES, 'rhodes'):
                match = catalog.electric_piano if key == 'rhodes' else lambda s: nature.matches(key, s)
                for pack in ('1', '2', None, '0'):
                    with self.subTest(strict=strict, key=key, pack=pack):
                        subset = [r for r in rows if not pack or r[3] == pack]
                        expect = [i for i, n, t, _ in subset if match(catalog.norm((n or '') + ' ' + (t or '')))]
                        self.assertEqual(self.page(text=key, pack=pack), (len(expect), expect))
                        others = [r[0] for r in subset if r[0] not in expect]
                        self.assertEqual(self.page(text='-' + key, pack=pack), (len(others), others))
                        if pack in ('1', '2'):
                            self.assertNotIn(key, self.cat._nature_cache)

    def test_pack_cache_is_bounded_and_never_crosses_filters(self):
        rows = [(i + 1, 'Water' if i % 2 else 'River', str(i)) for i in range(100)]
        with self.db as db:
            db.executemany('INSERT INTO clips(id,name,pack) VALUES(?,?,?)', rows)
        for i, _, pack in rows:
            self.assertEqual(self.page(text='water', pack=pack), (1, [i]))
            self.assertEqual(self.page(text='rain', pack=pack), (0, []))
        self.assertLessEqual(len(self.cat._nature_cache), 1)
        self.assertEqual(self.page(text='water', pack='0'), (1, [1]))
        with db:
            db.execute("UPDATE clips SET name='Rain' WHERE id=1")
        self.assertEqual(self.page(text='water', pack='0'), (0, []))
        self.assertEqual(self.page(text='rain', pack='0'), (1, [1]))
        self.assertEqual(self.page(text='water')[0], 99)

    def test_threshold_holes_old_ranks_and_all_pages(self):
        self.populate(8193)
        with self.db as db:
            db.execute('UPDATE clips SET rank=NULL WHERE id%17=0')
            db.execute("UPDATE clips SET rank='legacy' WHERE id%29=0")
            db.execute('UPDATE clips SET id=? WHERE id=(SELECT MAX(id) FROM clips)', (2**63 - 1,))
        for n in (4999, 5000, 5001, 8192, 8193):
            with self.subTest(count=n):
                with db:
                    db.execute('UPDATE clips SET state=CASE WHEN id IN (SELECT id FROM clips ORDER BY id LIMIT ?) THEN 1 ELSE -1 END', (n,))
                expected = self.ordered(where='state>=0')
                self.assertEqual(len(expected), n)
                offsets = range(0, n + 150, 150) if n == 8193 else (0, 150, n - 40, n)
                for offset in offsets:
                    total, ids = self.page(text='tone', offset=offset, hideErrors=True, includeTotal=True)
                    self.assertEqual((total, ids), (n, expected[offset:offset + 150]))

    def test_unfiltered_tail_nulls_ties_and_partial_pages(self):
        self.populate(12401)
        for sort, order in [('name', 'name COLLATE NOCASE,id'), ('nameDesc', 'name COLLATE NOCASE DESC,id'),
                            ('duration', 'duration IS NULL,duration,id'), ('durationDesc', 'duration DESC,id')]:
            with self.subTest(sort=sort):
                expected = self.ordered(order)
                actual = []
                for offset in range(0, len(expected), 150):
                    _, ids = self.page(sort=sort, offset=offset)
                    actual.extend(ids)
                self.assertEqual(actual, expected)
                for offset in (8191, 8192, 8267, 8268, 12350, 12400, 12401, 13000, 2**63 - 1):
                    for total in (True, False):
                        self.assertEqual(self.page(sort=sort, offset=offset, includeTotal=total),
                                         (len(expected) if total else None, expected[offset:offset + 150]))
                with self.assertRaises(OverflowError):
                    self.page(sort=sort, offset=2**80)

    def test_interleaved_tail_write_refreshes_bounds(self):
        self.populate(9200)
        writes = []
        with closing(sqlite3.connect(self.cat.file)) as other:
            def before_select(sql):
                if not writes and sql.startswith('SELECT id FROM clips ORDER BY'):
                    with other:
                        other.execute("INSERT INTO clips(name,duration) VALUES('ZZZ',999)")
                    writes.append(True)
            self.db.set_trace_callback(before_select)
            try:
                total, ids = self.page(sort='name', offset=9100)
            finally:
                self.db.set_trace_callback(None)
        self.assertTrue(writes)
        self.assertIsNone(total)
        self.assertEqual(ids, self.ordered('name COLLATE NOCASE,id')[9100:])

    def test_state_update_insert_delete_rollback_external_commit(self):
        self.populate(5001)
        with self.db as db:
            db.execute("UPDATE clips SET name='Water'")
        def check(n):
            expected = self.ordered(where='state>=0 AND name=\'Water\'')
            self.assertEqual(len(expected), n)
            for text in ('水声', 'tone'):
                self.assertEqual(self.page(text=text, hideErrors=True), (n, expected[:150]))
        check(5001)
        db.execute('UPDATE clips SET state=-1 WHERE id<0')
        db.execute('DELETE FROM clips WHERE id=1')
        check(4966)
        db.rollback()
        check(5001)
        with closing(sqlite3.connect(self.cat.file)) as other:
            with other:
                other.execute('DELETE FROM clips WHERE id IN (SELECT id FROM clips LIMIT 2)')
                check(5001)
            check(4999)
            with other:
                other.execute("INSERT INTO clips(name,search,state) VALUES('Water','tone',1)")
            check(5000)
        self.cat.invalidate()
        check(5000)

    def test_parallel_cancellation_does_not_publish_partial_answers(self):
        self.populate(9800)
        barrier = threading.Barrier(3, timeout=10)
        resume = threading.Event()
        class Stop(threading.Event):
            calls = 0
            def is_set(self):
                self.calls += 1
                if self.calls == 8:
                    barrier.wait()
                    resume.wait(10)
                return super().is_set()
        def worker(text, stop):
            try:
                result = self.cat.query({'text': text}, stop)
                count = self.cat.db.execute("SELECT COUNT(*) FROM clips WHERE instr(search,'tone')").fetchone()[0]
                return result, count
            finally:
                self.cat.close_current()
        stops = [Stop(), Stop()]
        with ThreadPoolExecutor(2) as pool:
            pending = [pool.submit(worker, text, stop) for text, stop in zip(('water', 'tone'), stops)]
            try:
                barrier.wait()
                self.assertEqual(self.page(sort='duration', offset=9500, includeTotal=True)[0], 9800)
                for stop in stops:
                    stop.set()
            finally:
                resume.set()
            for result in pending:
                self.assertEqual(result.result(timeout=10), ({'cancelled': True}, 9800))
        self.assertFalse(self.cat._nature_cache)
        self.assertEqual(self.cat._ranked_ids.cache_info().currsize, 0)
        self.assertEqual(self.page(text='tone')[0], 9800)


if __name__ == '__main__':
    unittest.main()
