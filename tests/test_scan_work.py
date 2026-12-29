"""Scan and analysis races on small temporary WAVs with deterministic gates."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'engine'))
import catalog
import sonic


def write(path, frames=2400):
    with wave.open(str(path), 'wb') as f:
        f.setparams((1, 2, 24000, frames, 'NONE', 'not compressed'))
        f.writeframes(b'\xe8\x03' * frames)
    return path


class ScanWork(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.folder = self.root / 'sounds'
        self.folder.mkdir()
        self.paths = [write(self.folder / f'Kick {i:02}.wav') for i in range(12)]
        self.cat = catalog.Catalog(self.root / 'index')
        self.addCleanup(self.cat.close_current)
        self.cat.scan([self.folder])
        self.ids = [r[0] for r in self.cat.db.execute('SELECT id FROM clips ORDER BY name')]
        self.rid = self.cat.roots()[0]['id']

    @contextmanager
    def busy(self, workers=1):
        """Hold exactly the first wave of decoders until a competing operation finishes."""
        entered, release, lock = threading.Event(), threading.Event(), threading.Lock()
        raw, calls = sonic.analyze, []
        def analyze(path, **kw):
            with lock:
                calls.append(path)
                hold = len(calls) <= workers
                if len(calls) == workers:
                    entered.set()
            if hold and not release.wait(5):
                raise RuntimeError('decoder gate timeout')
            return raw(path, **kw)
        def job():
            try:
                self.cat.analyze_all(workers)
            finally:
                self.cat.close_current()
        with patch.object(sonic, 'analyze', analyze), ThreadPoolExecutor(1) as pool:
            work = pool.submit(job)
            try:
                self.assertTrue(entered.wait(3))
                yield calls
            finally:
                release.set()
                try:
                    work.result(5)
                finally:
                    if not work.done():
                        self.cat.stop.set()
        self.assertFalse(self.cat.working)

    def test_stop_mid_directory_preserves_unseen_rows_and_resumes(self):
        self.paths[0].unlink()
        raw, calls = sonic.hints, []
        def interrupt(path):
            calls.append(path)
            self.cat.stop.set()
            return raw(path)
        with patch.object(sonic, 'hints', interrupt):
            self.cat.scan([self.folder], force=True)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.cat.count(), len(self.paths))
        self.assertFalse(self.cat.scanning or self.cat.busy.locked())
        self.cat.stop.clear()
        self.cat.scan([self.folder])
        self.assertEqual(self.cat.count(), len(self.paths) - 1)

    def test_stop_collects_only_running_decoders_and_restarts_pending_work(self):
        with self.busy(4) as calls:
            self.cat.stop.set()
        self.assertEqual(len(calls), 4)
        self.assertEqual(self.cat.pending(), len(self.paths) - 4)
        self.cat.close_current()
        self.cat.stop.clear()
        with patch.object(sonic, 'analyze', wraps=sonic.analyze) as count:
            self.cat.analyze_all(2)
        self.assertCountEqual(calls + [c.args[0] for c in count.call_args_list], list(map(str, self.paths)))
        self.assertEqual(self.cat.stats()['ok'], len(self.paths))

    def test_pause_still_allows_inspect_and_resume(self):
        paused = []
        def progress(event):
            if event['paused'] and 'done' in event:
                self.cat.pause.clear()
                paused.append((event['done'], self.cat.pending()))
        self.cat.notify = progress
        with self.busy() as calls:
            self.cat.pause.set()
            self.assertEqual(self.cat.inspect(self.ids[-1])['state'], 1)
        self.assertEqual(paused, [(1, len(self.paths) - 2)])
        self.assertCountEqual(calls, list(map(str, self.paths)))
        self.assertEqual(self.cat.pending(), 0)

    def test_already_inspected_rows_are_not_decoded_again(self):
        with self.busy() as calls:
            for i in self.ids[-4:]:
                self.cat.inspect(i)
            self.cat.edit(self.ids[-1], dict(tags=['kept']))
        self.assertCountEqual(calls, list(map(str, self.paths)))
        self.assertEqual(self.cat.inspect(self.ids[-1])['tags'], ['kept'])
        self.assertEqual(self.cat.stats()['ok'], len(self.paths))

    def test_removed_folder_does_not_run_queued_decoders(self):
        with self.busy() as calls:
            self.cat.remove(self.rid)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.cat.count(), 0)
        self.assertEqual(self.cat.db.execute('SELECT count(*) FROM signals').fetchone()[0], 0)

    def test_changed_renamed_and_new_files_refresh_queue_and_progress(self):
        events = []
        self.cat.notify = events.append
        with self.busy() as calls:
            self.paths[-1] = self.paths[-1].rename(self.folder / 'New name.wav')
            write(self.paths[-2], 7200)
            self.paths.append(write(self.folder / 'New sound.wav'))
            self.cat.scan([self.folder])
        self.assertCountEqual(calls, list(map(str, self.paths)))
        self.assertEqual(self.cat.inspect(self.ids[-2])['duration'], .3)
        self.assertEqual(self.cat.stats()['ok'], len(self.paths))
        self.assertEqual(next(e['total'] for e in events if 'done' in e), len(self.paths))

    def test_successful_inspect_during_error_retry_survives_scan_commit(self):
        with self.cat.db as db:
            db.execute("UPDATE clips SET state=-1,error='temporary'")
        raw, first = sonic.hints, self.ids[0]
        def inspect_earlier(path):
            if path == str(self.paths[1]):
                self.assertEqual(self.cat.inspect(first)['state'], 1)
            return raw(path)
        with patch.object(sonic, 'hints', inspect_earlier):
            self.cat.scan([self.folder])
        self.assertEqual(self.cat.get(first)['state'], 1)
        self.assertEqual(self.cat.pending(), len(self.paths) - 1)
        self.cat.scan([self.folder], force=True)
        self.assertEqual(self.cat.pending(), len(self.paths))

    def test_offline_then_empty_reconnect_then_relocate_preserves_annotations(self):
        first = self.ids[0]
        self.cat.inspect(first)
        self.cat.edit(first, dict(tags=['mine'], bpm=112))
        mix = dict(list=[dict(id=first, path=str(self.paths[0]))])
        with self.cat.db as db:
            db.execute('UPDATE clips SET fav=1 WHERE id=?', (first,))
            db.execute("INSERT INTO settings VALUES('mix',?)", (json.dumps(mix),))
        moved = self.folder.rename(self.root / 'moved')
        self.cat.scan([self.folder])
        self.folder.mkdir()
        self.cat.scan([self.folder])
        self.assertEqual(self.cat.count(), len(self.paths))
        self.assertTrue(self.cat.roots()[0]['warning'])
        self.cat.relocate(self.rid, moved)
        self.cat.analyze_all(2)
        clip = self.cat.inspect(first)
        self.assertEqual((clip['fav'], clip['tags'], clip['bpm']), (1, ['mine'], 112))
        self.assertEqual(self.cat._saved_mix()['list'][0]['path'], str(moved / self.paths[0].name))
        self.assertEqual(self.cat.stats()['ok'], len(self.paths))


if __name__ == '__main__':
    unittest.main()
