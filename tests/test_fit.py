"""Ranking, rack occupancy and insert parameters on a self-contained catalogue."""
from test_arrangement import Sounds, tone
from test_style_boundary import _SCHEMA


class DrumFit(Sounds):
    def drum(self, category='kick', note=None, *, mode=False, tags=(), style='House'):
        i = self.add(style, category, list(tags), f'{category} {self.next_id}')
        with self.cat.write, self.cat.db:
            if category == 'kick':
                data = _SCHEMA.pack(-3., 7., 0, 10, 700, 1, .30, .14, .50, i)
                self.cat.db.execute('UPDATE signals SET data=? WHERE id=?', (data, i))
            if note:
                self.cat.db.execute('UPDATE clips SET key=? WHERE id=?', (note, i))
                self.cat.db.execute('UPDATE signals SET note=?,mode=? WHERE id=?', (note, mode, i))
        return i

    def rack(self, *active, **options):
        q = dict(group='drums', style='House', keyMode='auto', key='Am', seed=0)
        return self.ask([dict(id=i) for i in active], **(q | options))

    def test_unrelated_mode_is_not_a_relative_key(self):
        other = self.drum(note='Dm', mode=True)
        root = self.drum(note='A')
        items = self.rack(part='kick')['items']
        self.assertEqual([i['id'] for i in items], [root, other])
        self.assertEqual([(i['pitch'], i['targetKey'], i['harmony']) for i in items],
                         [(0, 'A', 'pitch'), (0, 'Dm', 'known')])

    def test_pitch_only_matches_the_requested_root_without_assuming_a_mode(self):
        notes = {n: self.drum(note=n) for n in ('D', 'A', 'F#')}
        for key, root in (('Am', 'A'), ('F#m', 'F#'), ('D', 'D')):
            with self.subTest(key=key):
                top = self.rack(key=key, part='kick')['items'][0]
                self.assertEqual((top['id'], top['key_mode'], top['pitch']), (notes[root], False, 0))

    def test_relative_key_exclusion_and_strict_mode(self):
        other = self.drum(note='Dm', mode=True)
        root = self.drum(note='A')
        relative = self.drum(note='C', mode=True)
        tonic = self.drum(note='Am', mode=True)
        self.drum(note='Am', mode=True, style='Jazz')
        ranked = self.rack(part='kick', exclude=[tonic])['items']
        self.assertEqual([i['id'] for i in ranked], [relative, root, other])
        self.assertEqual(ranked[0]['harmony'], 'relative')
        strict = self.rack(part='kick', keyMode='match', mode='strict')['items']
        self.assertEqual([i['id'] for i in strict], [tonic, relative, root])
        any_key = self.rack(part='kick', keyMode='any')['items']
        self.assertEqual(any_key, self.rack(part='kick', key='')['items'])

    def test_kick_fill_does_not_claim_the_foundation(self):
        hat = self.drum('hat')
        fill = self.drum(tags=['Drum Fill'])
        hit = self.drum()
        items = self.rack(hat)['items']
        self.assertEqual([(i['id'], i['reason']) for i in items],
                         [(hit, '补底鼓低频'), (fill, '补过渡加花')])
        placed = self.rack(hat, fill)
        self.assertFalse(placed['hasKick'])
        self.assertEqual(placed['items'][0]['reason'], '补底鼓低频')
        self.assertTrue(self.rack(hat, fill, hit)['hasKick'])

    def test_backbeat_needs_a_regular_hit_and_fills_stay_available(self):
        kick = self.drum()
        roll = self.drum('snare', tags=['Roll'])
        fill = self.drum('clap', tags=['Fill'])
        hit = self.drum('snare')
        items = self.rack(kick)['items']
        self.assertEqual(items[0]['id'], hit)
        self.assertEqual({i['id'] for i in items if i['reason'] == '补过渡加花'}, {roll, fill})
        self.assertFalse(self.rack(kick, roll, fill)['hasBackbeat'])
        self.assertTrue(self.rack(kick, roll, hit)['hasBackbeat'])
        self.assertIn(fill, [i['id'] for i in self.rack(roll)['items']])
        self.assertEqual({i['id'] for i in self.rack(role='fill')['items']}, {roll, fill})
        self.assertEqual({i['id'] for i in self.rack()['items']}, {kick, hit})

    def test_transition_and_muted_hits_do_not_mark_the_beat_as_covered(self):
        kick = self.drum(tags=['Reverse'])
        clap = self.drum('clap', tags=['Transition'])
        regular = self.drum()
        rack = self.ask([dict(id=kick), dict(id=clap), dict(id=regular, muted=True)],
                        group='drums', style='House')
        self.assertFalse(rack['hasKick'])
        self.assertFalse(rack['hasBackbeat'])
        self.assertFalse(rack['items'])

    def test_key_label_does_not_override_a_missing_kick(self):
        hat = self.drum('hat')
        clap = self.drum('clap', note='Am', mode=True)
        kick = self.drum()
        self.assertEqual([i['id'] for i in self.rack(hat)['items']], [kick, clap])
        self.assertEqual(self.rack(hat, category='clap')['items'][0]['id'], clap)

    def test_shifted_chords_and_half_or_double_time_keep_insert_parameters(self):
        chord = self.audio(tone(277), 'chords', 'keys', key='C#')
        loops = [self.audio(tone(hz), 'line', 'synth', key='F', tempo=bpm)
                 for hz, bpm in ((349, 60), (698, 240))]
        result = self.ask([dict(id=chord, pitch=2)], keyMode='auto')
        self.assertEqual(result['inferredKey'], 'D#')
        self.assertEqual({i['id'] for i in result['items']}, set(loops))
        for item in result['items']:
            self.assertEqual((item['pitch'], item['targetKey'], item['effectiveBpm'], item['beats']),
                             (-2, 'D#', 120, 4))
