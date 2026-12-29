"""Small-catalogue checks for recommendation ordering across pages."""
import unittest

from test_style_boundary import CatalogueCase, recommend


class RankingPageTests(CatalogueCase):
    def query(self, *, style='Drum & Bass', mode='smart', supplement=True,
              limit=1, seed=7, exclude=()):
        return recommend(self.cat, dict(
            group='drums', category='kick', style=style, mode=mode,
            supplement=supplement, bpm=174, bars=4, keyMode='any',
            limit=limit, seed=seed, exclude=list(exclude)))

    def walk(self, **options):
        seen, pages = [], []
        for _ in range(20):
            page = self.query(exclude=seen, **options)
            pages.append(page)
            ids = [item['id'] for item in page['items']]
            self.assertEqual(len(ids), len(set(ids)))
            self.assertTrue(set(ids).isdisjoint(seen))
            seen.extend(ids)
            if not page['hasMore']:
                break
        else:
            self.fail('pagination did not terminate')
        return seen, pages

    def test_alternate_dry_wet_take_is_suppressed_across_pages(self):
        dry = self.add('Drum & Bass', 'kick', ['Kick'], 'Core Dry Kick')
        wet = self.add('Drum & Bass', 'kick', ['Kick'], 'Core Wet Kick')
        others = [self.add('Drum & Bass', 'kick', ['Kick'], f'Other Kick {n}')
                  for n in range(3)]

        seen, pages = self.walk(limit=1)

        self.assertEqual(len({dry, wet}.intersection(seen)), 1)
        self.assertEqual(len(seen), 4)
        self.assertEqual(set(seen) - {dry, wet}, set(others))
        self.assertEqual([page['hasMore'] for page in pages], [True, True, True, False])
        self.assertTrue(all(item['match'] == 'exact' for page in pages for item in page['items']))

    def test_duplicate_signature_is_not_reintroduced_after_its_first_page(self):
        cluster = [self.add('Drum & Bass', 'kick', ['Kick'], f'Cluster Kick {n}')
                   for n in range(3)]
        unique = self.add('Drum & Bass', 'kick', ['Kick'], 'Unique Kick')
        with self.cat.write, self.cat.db:
            self.cat.db.execute(
                'UPDATE signals SET (ident, data, seconds) = '
                '(SELECT ident, data, seconds FROM signals WHERE id=?) '
                'WHERE id IN (?, ?)', (cluster[0], cluster[1], cluster[2]))

        seen, pages = self.walk(limit=1)

        self.assertEqual(len(seen), 2)
        self.assertEqual(len(set(seen).intersection(cluster)), 1)
        self.assertIn(unique, seen)
        self.assertFalse(pages[-1]['hasMore'])

    def test_strict_pages_never_fall_back_to_unlabelled_or_other_styles(self):
        exact = [self.add('Drum & Bass', 'kick', ['Kick'], f'Exact Kick {n}')
                 for n in range(3)]
        other = self.add('Techno', 'kick', ['Kick'], 'Other Style Kick')
        anonymous = self.add('', 'kick', ['Kick'], 'Anonymous Kick')

        seen, pages = self.walk(mode='strict', supplement=True, limit=1)

        self.assertCountEqual(seen, exact)
        self.assertNotIn(other, seen)
        self.assertNotIn(anonymous, seen)
        self.assertEqual([page['hasMore'] for page in pages], [True, True, False])
        self.assertTrue(all(item['match'] == 'exact' for page in pages for item in page['items']))

    def test_large_exact_set_keeps_compatible_results_after_the_exact_boundary(self):
        exact = [self.add('Drum & Bass', 'kick', ['Kick'], f'Exact Kick {n:02d}')
                 for n in range(50)]
        compatible = [self.add('', 'kick', ['Kick'], f'Anonymous Kick {n}')
                      for n in range(3)]

        first = self.query(limit=48, seed=11)
        self.assertEqual(len(first['items']), 48)
        self.assertTrue(first['hasMore'])
        self.assertTrue(all(item['match'] == 'exact' for item in first['items']))

        second = self.query(limit=48, seed=11, exclude=[item['id'] for item in first['items']])
        self.assertFalse(second['hasMore'])
        self.assertEqual([item['match'] for item in second['items']], ['exact', 'exact'] + ['compatible'] * 3)
        self.assertCountEqual([item['id'] for item in second['items'][:2]], set(exact) -
                              {item['id'] for item in first['items']})
        self.assertCountEqual([item['id'] for item in second['items'][2:]], compatible)


if __name__ == '__main__':
    unittest.main()
