import hashlib, tempfile, threading, unittest
from pathlib import Path
import numpy as np
import soundfile as sf
import stretch, server

class ClipTrimTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup);self.base=Path(tmp.name)
        self.s=server.Service.__new__(server.Service)
        self.s.cache=self.base/'Preview';self.s.cache.mkdir()
        self.s.exports=self.base/'Exports';self.s.locks=[threading.Lock()]
        self.s.level_lock=threading.Lock();self.s.export_lock=threading.Lock();self.s.last_headroom=None
        self.s.cache_writes=0;self.s.wake=threading.Event()
        self.source=self.base/'One Shot.wav';n=stretch.RATE
        data=np.zeros((n,2),np.float32);i=np.arange(n//2)
        data[n//4:n//4+n//2,0]=.12*np.sin(2*np.pi*440*i/n)
        data[n//4:n//4+n//2,1]=.10*np.sin(2*np.pi*317*i/n)
        sf.write(self.source,data,n,subtype='PCM_24')
        self.hash=hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.args=dict(path=str(self.source),bpm=120,kind='shot',source=None,pitch=0)
    def assertSource(self):
        self.assertEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(),self.hash)
    def test_crop_exact_frames_and_cache(self):
        full=self.s.audio(self.args)
        crop=self.s.audio(dict(self.args,trim=[.25,.75]))
        self.assertEqual((crop['full_frames'],crop['clip_frames'],crop['frames'],crop['beats'],crop['full_beats']),(44100,22050,22050,1,2))
        a,_=sf.read(full['path'],always_2d=True);b,_=sf.read(crop['path'],always_2d=True)
        np.testing.assert_allclose(a[11025:33075],b,atol=2e-7,rtol=0)
        self.assertNotEqual(full['path'],crop['path'])
        self.assertEqual(crop['path'],self.s.audio(dict(self.args,trim=[.25,.75]))['path'])
        self.assertEqual(full['path'],self.s.audio(dict(self.args,trim=[0,1]))['path'])
        self.assertNotEqual(crop['path'],self.s.audio(dict(self.args,trim=[.125,.75]))['path'])
        self.assertSource()
    def test_fx_retains_dry_window_metadata(self):
        fx=self.s.audio(dict(self.args,trim=[.25,.75],fx=dict(delay=.3,beat=.5)))
        self.assertEqual((fx['full_frames'],fx['clip_frames'],fx['beats']),(44100,22050,1))
        self.assertGreater(fx['frames'],fx['clip_frames']);self.assertSource()
    def test_trimmed_stretch_and_pitch_use_normal_algorithm(self):
        full=self.s.audio(dict(self.args,stretchBeats=4,pitch=2))
        crop=self.s.audio(dict(self.args,stretchBeats=4,pitch=2,trim=[.25,.75]))
        a,_=sf.read(full['path'],always_2d=True);b,_=sf.read(crop['path'],always_2d=True)
        self.assertEqual((crop['full_frames'],crop['frames']),(88200,44100))
        np.testing.assert_allclose(a[22050:66150],b,atol=2e-7,rtol=0)
        self.assertSource()
    def test_daw_clip_and_arranged_export(self):
        crop=self.s.audio(dict(self.args,trim=[.25,.75]))
        dry=self.s.clips(dict(bpm=120,tracks=[dict(self.args,trim=[.25,.75],name='Test')]))['paths'][0]
        a,_=sf.read(crop['path'],always_2d=True);b,_=sf.read(dry,always_2d=True)
        self.assertEqual(len(b),22050);np.testing.assert_allclose(a,b,atol=2e-7,rtol=0)
        track=dict(path=crop['path'],gain=.7,pan=0,positions=[0,4],offset=0,repeat=0,steps=None,group='drums',name='Test')
        q=dict(bpm=120,bars=4,tracks=[track],scope=[track],label='mix')
        stem=self.s.export(dict(q,tracksMode=True))['paths'][0]
        master=self.s.export(q)['path'];x,_=sf.read(stem,always_2d=True);y,_=sf.read(master,always_2d=True)
        np.testing.assert_array_equal(x,y)
        self.assertLess(np.max(np.abs(x[22050:88200])),1e-6)
        self.assertGreater(np.max(np.abs(x[88200:110250])),.01)
        self.assertSource()
    def test_invalid_trim_is_rejected_without_changes(self):
        for value in ([.75,.25],[.3,.3],[-.1,.3],[.2,1.1],[float('nan'),.5],{'start':0,'end':1}):
            with self.subTest(value=value),self.assertRaises(ValueError):self.s.audio(dict(self.args,trim=value))
        self.assertSource()
