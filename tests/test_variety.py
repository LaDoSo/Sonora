"""Offline tests of the recommendation page after changing filters or excluding clips."""
from pathlib import Path
import unittest
from unittest.mock import patch

from test_style_boundary import CatalogueCase, recommend
import recommend as engine


class RelaxedPageTests(CatalogueCase):
    def chop(self, tempo, name='Vocal Chop Female', style=''):
        clip = self.add(style, 'vocal', ['Vocal Chop', 'Female'], name)
        with self.cat.write, self.cat.db:
            self.cat.db.execute("UPDATE clips SET kind='loop',bpm=?,duration=12 WHERE id=?", (tempo, clip))
            self.cat.db.execute("UPDATE signals SET role='chop',kind='loop',tempo=?,seconds=12 WHERE id=?",
                                (tempo, clip))
        return clip

    def query(self, **options):
        q = dict(group='vocal', kind='loop', mode='smart', style='DnB', supplement=True,
                 bpm=174, bars=4, keyMode='auto', limit=24, seed=0, intent='女声切片')
        return recommend(self.cat, {**q, **options})

    def test_relaxed_loops_only_appear_when_normal_page_is_exhausted(self):
        exact = self.chop(160, style='Drum & Bass')
        normal = self.chop(160)
        extra = self.chop(140)
        for limit in (2, 24):
            with self.subTest(limit=limit):
                page = self.query(limit=limit)
                self.assertEqual([c['id'] for c in page['items']], [exact, normal])
                self.assertEqual((page['matched'], page['compatibleCount']), (1, 1))
                self.assertTrue(page['hasMore'])
                self.assertTrue(all('放宽速度' not in c['reason'] for c in page['items']))
        next_page = self.query(seed=1, exclude=[exact, normal])
        self.assertEqual([c['id'] for c in next_page['items']], [extra])
        self.assertIn('放宽速度', next_page['items'][0]['reason'])
        self.assertFalse(next_page['hasMore'])
        self.assertEqual(self.query(seed=2, exclude=[exact, normal, extra])['items'], [])
        self.assertFalse(self.query(mode='strict')['hasMore'])
        self.assertFalse(self.query(supplement=False)['hasMore'])

    def test_only_usable_nonexcluded_recordings_can_signal_more(self):
        normal = self.chop(160, name='Vocal Chop Female Studio Dry')
        self.chop(140, name='Vocal Chop Female Studio Wet')
        copy = self.chop(140)
        with self.cat.write, self.cat.db:
            self.cat.db.execute('UPDATE signals SET (ident, data) = '
                                '(SELECT ident, data FROM signals WHERE id=?) WHERE id=?', (normal, copy))
        self.chop(140, style='House')
        self.chop(130)
        unavailable = self.chop(140)
        Path(self.cat.get(unavailable)['path']).unlink()
        excluded = self.chop(140)
        path_only = self.chop(140)
        page = self.query(paths=[self.cat.get(path_only)['path']], exclude=[excluded])
        self.assertEqual([c['id'] for c in page['items']], [normal])
        self.assertFalse(page['hasMore'])
        self.assertTrue(self.query(exclude=[excluded])['hasMore'])

    def test_cancellation_during_lookahead_discards_the_entire_page(self):
        self.chop(160)
        extra = self.chop(140)
        inspected = []
        usable = engine._usable

        def tracked(row):
            inspected.append(row['id'])
            return usable(row)

        with patch.object(engine, '_usable', tracked):
            result = recommend(self.cat, dict(group='vocal', kind='loop', style='DnB', supplement=True,
                               bpm=174, intent='女声切片'), cancelled=lambda: extra in inspected)
        self.assertTrue(result.get('cancelled'))
        self.assertEqual(result['items'], [])
        self.assertFalse(result['hasMore'])


class NarrowRankingTests(CatalogueCase):
    def query(self, **options):
        q = dict(group='drums', category='kick', kind='shot', mode='strict', style='Dubstep',
                 bpm=120, bars=4, keyMode='any', limit=24, seed=0)
        return recommend(self.cat, {**q, **options})

    def test_pack_penalty_and_favourites_can_reach_beyond_the_first_48(self):
        # Every clip from the large pack has a higher preliminary score.
        common = [self.add('Dubstep', 'kick', ['Kick'], f'Kick {i}', flexible=True) for i in range(64)]
        other = [self.add('Dubstep', 'kick', ['Kick'], f'Kick Alternate {i}') for i in range(12)]
        wrong_style = self.add('Techno', 'kick', ['Kick'], 'Kick Wrong Style', flexible=True)
        with self.cat.write, self.cat.db:
            self.cat.db.executemany('UPDATE clips SET pack=? WHERE id=?',
                                    [(f'Pack {i}', i) for i in other])
            self.cat.db.execute('UPDATE clips SET fav=1 WHERE id IN (?, ?)', (other[-1], wrong_style))
        first = self.query()
        self.assertEqual(self.query(), first)
        self.assertIn(first['items'][0]['id'], common)
        self.assertIn(other[-1], [c['id'] for c in first['items']])
        self.assertCountEqual(set(c['id'] for c in first['items']) & set(other), other)
        self.assertEqual(len(first['items']), 24)
        self.assertTrue(first['hasMore'])
        seen = []
        for seed in range(4):
            page = self.query(seed=seed, exclude=seen)
            self.assertTrue(all(c['match'] == 'exact' and c['category'] == 'kick' for c in page['items']))
            seen.extend(c['id'] for c in page['items'])
            self.assertEqual(page['hasMore'], seed < 3)
        self.assertCountEqual(seen, common + other)
        self.assertEqual(self.query(exclude=seen)['items'], [])


if __name__ == '__main__':
    unittest.main()
