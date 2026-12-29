import os, sys, tempfile, unittest, wave
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'engine'))
from catalog import Catalog

class DefaultPackOrderTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        self.folder=self.root/'index'
        self.catalog=Catalog(self.folder)
        self.packs=[('Z House Collection','House'),('B Future Bass Collection','Future Bass'),('A Techno Collection','Techno'),('Q Dubstep Collection','Dubstep'),('X Trap Collection','Trap'),('N Neutral Audio','')]
        for i,(name,_) in enumerate(self.packs):
            directory=self.root/name
            directory.mkdir()
            for j in range((i*3)%7+1):
                with wave.open(str(directory/f'neutral_hit_{j+1}.wav'),'wb') as wav:
                    wav.setparams((1,2,8000,80,'NONE','not compressed'))
                    wav.writeframes(b'\0\0'*80)
    def tearDown(self):
        self.catalog.close_current()
        self.temp.cleanup()
    def test_order_styles_reopen_remove_add(self):
        order=[name for name,_ in self.packs]
        for i,name in enumerate(order):
            self.catalog.scan([str(self.root/name)])
            self.assertEqual(self.catalog.stats()['packDefaultSlots'],{n:j for j,n in enumerate(order[:i+1])})
        stats=self.catalog.stats()
        self.assertNotEqual(list(stats['packs']),order)
        self.assertEqual(stats['genres'],list(stats['styles']))
        self.assertTrue(all(stats['styles'][s]>0 for s in stats['genres']))
        self.assertNotIn('Heavy Bass',stats['genres'])
        for name,style in self.packs:
            if style:
                self.assertIn(style,stats['packStyles'][name])
            else:
                self.assertFalse(stats['packStyles'].get(name))
        first=next(r['id'] for r in self.catalog.roots() if Path(r['path']).name==order[0])
        self.catalog.remove(first)
        self.assertEqual(self.catalog.stats()['packDefaultSlots'],{n:j for j,n in enumerate(order) if j!=0})
        self.catalog.close_current()
        self.catalog=Catalog(self.folder)
        self.catalog.scan([str(self.root/order[0])])
        self.assertEqual(self.catalog.stats()['packDefaultSlots'],{n:j for j,n in enumerate(order)})
        self.catalog.scan([str(self.root/order[1])],force=True)
        self.assertEqual(self.catalog.stats()['packDefaultSlots'],{n:j for j,n in enumerate(order)})
    def test_old_catalogue_backfills_clip_order(self):
        order=[name for name,_ in self.packs[:3]]
        self.catalog.scan([str(self.root/n) for n in order])
        with self.catalog.db:
            self.catalog.db.execute('DROP TRIGGER remember_default_pack_insert')
            self.catalog.db.execute('DROP TRIGGER remember_default_pack_rename')
            self.catalog.db.execute('DROP TABLE pack_default_order')
        self.catalog.close_current()
        self.catalog=Catalog(self.folder)
        self.assertEqual(self.catalog.stats()['packDefaultSlots'],{n:j for j,n in enumerate(order)})

if __name__=='__main__':unittest.main()
