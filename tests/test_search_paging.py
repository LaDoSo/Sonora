"""Stable rank pagination and cache invalidation on disposable SQLite catalogues."""
import sqlite3
import unittest
from contextlib import closing

from test_style_boundary import CatalogueCase, recommend


class SearchPagingTests(CatalogueCase):
    def populate(self, size=9300):
        with self.cat.db as db:
            db.executemany('''INSERT INTO clips(id,rank,state,category,kind,search,tags)
                              VALUES(?,0,?,?,'shot','tone','|Piano|')''',
                           ((i, i % 2, 'kick' if i % 3 else 'hat') for i in range(1, size + 1)))

    def page(self, offset=0, **options):
        return self.cat.query(dict(sort='rank', hideErrors=True, limit=24, offset=offset, **options))

    def ids(self, *args, **options):
        return [item['id'] for item in self.page(*args, **options)['items']]

    def test_same_rank_keeps_id_order_when_plans_change_between_pages(self):
        self.populate()
        for query in ({}, {'kind': 'shot'}, {'text': '钢琴'}, {'kind': 'shot', 'text': '"tone"'},
                      {'categories': ['hat', 'kick']}, {'shuffle': 17}):
            with self.subTest(query=query):
                for offset in (0, 24, 96, 2592, 5256, 9288, 9312):
                    page = self.page(offset, **query)
                    self.assertEqual(page['total'], None if offset else 9300)
                    self.assertEqual(page['offset'], offset)
                    self.assertEqual([r['id'] for r in page['items']],
                                     list(range(offset + 1, min(9300, offset + 24) + 1)))
                self.assertEqual(self.page(24, includeTotal=True, **query)['total'], 9300)

    def test_category_totals_and_order_with_nulls_and_missing_indexes(self):
        self.populate()
        with self.cat.db as db:
            db.execute('UPDATE clips SET state=NULL WHERE id%61=0')
            db.execute('UPDATE clips SET state=-1 WHERE id%41=0')
            db.execute('UPDATE clips SET rank=NULL WHERE id%17=0')
        query = {'categories': ['hat', 'kick', 'hat']}
        expected = [r[0] for r in db.execute('SELECT id FROM clips WHERE state>=0 ORDER BY rank,id')]
        for index in (None, 'byrank', 'bycat', 'bystate'):
            with self.subTest(missing=index):
                if index:
                    db.execute('DROP INDEX ' + index)
                self.assertEqual(self.page(**query)['total'], len(expected))
                self.assertEqual(self.ids(**query), expected[:24])
                self.assertEqual(self.ids(120, **query), expected[120:144])
                self.assertEqual(self.ids(2592, text='"tone"'), expected[2592:2616])
                if index:
                    field = {'byrank': 'rank', 'bycat': 'category', 'bystate': 'state'}[index]
                    db.execute(f'CREATE INDEX {index} ON clips({field})')

    def test_narrow_results_and_legacy_ranks_follow_sqlite(self):
        self.populate(4999)
        db = self.cat.db
        for rank in (7, None, 'legacy'):
            with self.subTest(rank=rank), db:
                db.execute('UPDATE clips SET rank=? WHERE id%5=0', (rank,))
            expected = [r[0] for r in db.execute('SELECT id FROM clips ORDER BY rank,id')]
            self.assertEqual(self.ids(text='钢琴'), expected[:24])
            self.assertEqual(self.ids(144, text='钢琴'), expected[144:168])
            self.assertEqual(self.ids(4500, text='钢琴'), expected[4500:4524])
        with self.assertRaises(OverflowError):
            self.page(2**80, text='钢琴')

    def test_query_cache_is_bounded_and_does_not_store_metadata(self):
        self.populate(60)
        query = {'text': '"tone"'}
        self.page(**query)
        self.page(24, **query)
        self.assertEqual(self.cat._ranked_ids.cache_info().hits, 1)
        with self.cat.db as db:
            db.execute("UPDATE clips SET fav=1,name='New label' WHERE id=1")
        item = self.page(**query)['items'][0]
        self.assertEqual((item['fav'], item['name']), (1, 'New label'))
        for i in range(32):
            self.page(text=f'"keyword{i}"')
        info = self.cat._ranked_ids.cache_info()
        self.assertEqual(info.currsize, info.maxsize)
        self.assertLessEqual(info.maxsize, 12)
        self.cat.invalidate()
        self.assertEqual(self.cat._ranked_ids.cache_info().currsize, 0)

    def test_uncommitted_edits_rollback_and_external_wal_commit(self):
        self.populate(80)
        db = self.cat.db
        query = {'text': '"tone"'}
        self.assertEqual(self.page(**query)['total'], 80)
        db.execute("UPDATE clips SET search=NULL WHERE id<=10")
        self.assertEqual(self.page(**query)['total'], 70)
        db.rollback()
        self.assertEqual(self.page(**query)['total'], 80)
        with closing(sqlite3.connect(self.cat.file)) as writer:
            writer.execute('UPDATE clips SET state=-1 WHERE id<=25')
            self.assertEqual(self.page(**query)['total'], 80)
            writer.commit()
            self.assertEqual(self.page(**query)['total'], 55)
            self.assertEqual(self.ids(24, **query)[0], 50)
        self.cat.close_current()
        self.assertEqual(self.page(**query)['total'], 55)

    def test_direct_edits_refresh_phrases_nature_and_parts(self):
        self.add('', 'ambient', ['Atmosphere'], 'Water')
        self.add('', 'snare', ['Snare'], 'Snare')
        self.add('', 'fx', ['Riser'], 'Wind Up')
        queries = [{'text': '水声'}, {'part': 'snare'}, {'text': 'wind up'}]

        def counts():
            return [self.page(**q)['total'] for q in queries]

        self.assertEqual(counts(), [1, 1, 1])
        db = self.cat.db
        db.execute("UPDATE clips SET name='Piano',tags='',search=NULL")
        self.assertEqual(counts(), [0, 0, 0])
        db.rollback()
        self.assertEqual(counts(), [1, 1, 1])
        with closing(sqlite3.connect(self.cat.file)) as writer, writer:
            writer.execute("UPDATE clips SET name='Piano',tags='',search=NULL")
        self.assertEqual(counts(), [0, 0, 0])

    def test_interrupted_scan_cannot_cache_partial_results(self):
        self.populate()
        db = self.cat.db
        db.set_progress_handler(lambda: 1, 1000)
        try:
            with self.assertRaisesRegex(sqlite3.OperationalError, 'interrupted'):
                self.page(text='"tone"')
        finally:
            db.set_progress_handler(None, 0)
        self.assertFalse(db.in_transaction)
        self.assertEqual(self.cat._ranked_ids.cache_info().currsize, 0)
        self.assertEqual(self.page(text='"tone"')['total'], 9300)


class RecommendationPagingTests(CatalogueCase):
    def test_required_words_match_any_literal_and_keep_page_exclusions(self):
        wanted = [self.add('', 'kick', ['Kick'], 'Kick ' + term) for term in ('ZXY99', '水果')]
        self.add('', 'kick', ['Kick'], 'Kick Other')
        self.add('', 'kick', ['Kick'], 'Kick Missing')
        with self.cat.db as db:
            db.execute("UPDATE clips SET search=NULL WHERE name='Kick Missing'")
        query = dict(group='drums', category='kick', mode='smart', intent='zxy99 水果',
                     bpm=120, bars=4, keyMode='any', limit=1, seed=7)
        first = recommend(self.cat, query)
        self.assertEqual(first, recommend(self.cat, query))
        self.assertTrue(first['hasMore'])
        seen = [i['id'] for i in first['items']]
        second = recommend(self.cat, dict(query, exclude=seen))
        self.assertFalse(second['hasMore'])
        self.assertCountEqual(seen + [i['id'] for i in second['items']], wanted)
        self.assertFalse(recommend(self.cat, dict(query, intent='missing_xyz'))['items'])

    def test_cancelled_recommendation_releases_its_savepoint(self):
        self.add('', 'kick', ['Kick'], 'Kick ZXY99')
        calls = 0

        def cancelled():
            nonlocal calls
            calls += 1
            return calls >= 2

        query = dict(group='drums', category='kick', mode='smart', seed=17, keyMode='any')
        self.assertTrue(recommend(self.cat, query, cancelled)['cancelled'])
        self.assertFalse(self.cat.db.in_transaction)
        self.assertTrue(recommend(self.cat, query)['items'])


if __name__ == '__main__':
    unittest.main()
