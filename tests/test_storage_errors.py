"""Regression coverage for SQLite disk-full errors and committed relocations."""
import errno
import json
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest import mock
import wave

ENGINE=Path(__file__).resolve().parents[1]/'engine'
sys.path.insert(0,str(ENGINE))
import server
from catalog import Catalog,storage_full_message


def sqlite_full():
    # Force the real SQLite error in an in-memory database, without filling
    # the actual drive or modifying an existing catalogue.
    conn=sqlite3.connect(':memory:')
    try:
        conn.execute('PRAGMA max_page_count=2')
        conn.execute('CREATE TABLE oversized(b BLOB)')
        try:conn.execute('INSERT INTO oversized VALUES(zeroblob(1000000))')
        except sqlite3.Error as exc:
            assert exc.sqlite_errorcode & 0xff == sqlite3.SQLITE_FULL
            return exc
        raise AssertionError('SQLite page limit did not produce SQLITE_FULL')
    finally:conn.close()


class StorageErrorTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.data=self.root/'index'
        self.cat=Catalog(self.data)
        self.addCleanup(self.cat.close_current)
        self.src=self.root/'Before House'
        self.src.mkdir()
        self.clip=self.src/'neutral_hit.wav'
        with wave.open(str(self.clip),'wb') as f:
            f.setparams((1,2,44100,441,'NONE','not compressed'))
            f.writeframes(b'\0\0'*441)
        self.cat.scan([str(self.src)])
        self.rid=self.cat.roots()[0]['id']
        self.service=server.Service.__new__(server.Service)
        self.service.catalog=self.cat
        self.service.wake=threading.Event()
    def test_sqlite_full_and_system_disk_full_are_localized(self):
        full=sqlite_full()
        with mock.patch.object(self.service,'dispatch',side_effect=full):
            message=self.service.response({'id':1,'op':'remove','root':self.rid})
        self.assertFalse(message['ok'])
        self.assertIn('索引数据库所在磁盘空间不足',message['error'])
        self.assertIn(str(self.data),message['error'])
        self.assertIn('不要删除 library.db',message['error'])
        self.assertNotIn('database or disk is full',message['error'])
        self.assertIn('磁盘空间不足',storage_full_message(OSError(errno.ENOSPC,'no space')))
        self.assertIsNone(storage_full_message(sqlite3.OperationalError('database is locked'),self.data))
    def test_background_storage_notice_is_localized(self):
        with mock.patch.object(self.service,'trim',side_effect=sqlite_full()),mock.patch.object(server,'send') as send,mock.patch.object(server.traceback,'print_exc'):
            self.service.background()
        msg=send.call_args.args[0]
        self.assertEqual(msg['event'],'notice')
        self.assertIn('索引数据库所在磁盘空间不足',msg['message'])
        self.assertIn('重新启动',msg['message'])
        self.assertNotIn('database or disk is full',msg['message'])

    def test_remove_transaction_rolls_back_on_storage_failure(self):
        # Fail after the clip deletion but before root deletion: the entire
        # index-removal transaction must roll back. No real disk is filled.
        with self.cat.db:
            self.cat.db.execute("""CREATE TRIGGER simulate_full BEFORE DELETE ON roots
                BEGIN SELECT RAISE(ABORT,'database or disk is full'); END""")
        result=self.service.response({'id':2,'op':'remove','root':self.rid})
        self.assertFalse(result['ok'])
        self.assertIn('空间不足',result['error'])
        self.assertEqual(self.cat.count(),1)
        self.assertEqual(self.cat.roots()[0]['id'],self.rid)
        self.assertTrue(self.clip.is_file())
        self.assertFalse(self.cat.db.in_transaction)
    def test_relocation_committed_even_when_followup_scan_is_full(self):
        dest=self.root/'After House'
        shutil.copytree(self.src,dest)
        row=self.cat.db.execute('SELECT id,path,pack FROM clips').fetchone()
        mix={'list':[{'id':row['id'],'path':row['path'],'pack':row['pack']}]}
        with self.cat.db:
            self.cat.db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',
                                ('mix',json.dumps(mix)))
        with mock.patch.object(self.cat,'_scan',side_effect=sqlite_full()):
            result=self.service.response({'id':3,'op':'relocate','root':self.rid,'path':str(dest)})
        self.assertTrue(result['ok'])
        message=result['result'][0]
        self.assertIn('重新定位已完成',message)
        self.assertIn('后续扫描未完成',message)
        self.assertIn('空间不足',message)
        self.assertEqual(Path(self.cat.roots()[0]['path']),dest)
        self.assertEqual(Path(self.cat.db.execute('SELECT path FROM clips WHERE id=?',(row['id'],)).fetchone()[0]),dest/self.clip.name)
        saved=json.loads(self.cat.db.execute("SELECT v FROM settings WHERE k='mix'").fetchone()[0])
        self.assertEqual(Path(saved['list'][0]['path']),dest/self.clip.name)
        self.assertFalse(self.cat.db.in_transaction)
    def test_precommit_relocation_failure_does_not_change_root(self):
        dest=self.root/'After House'
        shutil.copytree(self.src,dest)
        with mock.patch.object(self.cat,'_check_move_paths',side_effect=sqlite_full()):
            result=self.service.response({'id':4,'op':'relocate','root':self.rid,'path':str(dest)})
        self.assertFalse(result['ok'])
        self.assertIn('空间不足',result['error'])
        self.assertEqual(Path(self.cat.roots()[0]['path']),self.src)
        self.assertEqual(Path(self.cat.db.execute('SELECT path FROM clips').fetchone()[0]),self.clip)


if __name__=='__main__':unittest.main()
