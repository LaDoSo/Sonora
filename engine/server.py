"""UTF-8 stdio service. The UI can only read media and write its own cache and exports."""
import os,sys,stat
from functools import lru_cache
os.environ['OPENBLAS_NUM_THREADS']='1';os.environ['OMP_NUM_THREADS']='1'
import threading, time, json, argparse, concurrent.futures, hashlib, re, traceback, tempfile, shutil, weakref
from contextlib import contextmanager
from pathlib import Path

if __name__ == '__main__' and sys.argv[1:] == ['--stretch-worker']:
    from dsp import worker
    worker()
    raise SystemExit

from catalog import Catalog, valid, filemeta, inspect_cancelled, storage_full_message
import sonic, stretch, guidance
import soundfile as sf
from recommend import recommend

outlock=threading.Lock()
_cache_locks = weakref.WeakValueDictionary()
_cache_locks_guard = threading.Lock()
_cache_readers = {}
CACHE_LIMIT=512*1024*1024
MAX_TRACKS=32
# Direct cache_only=True calls never block. Pipeline stages can retry a
# concurrent read briefly, then the last probe may also render a short WAV.
_HOT_PROBE=object()
_SHORT_PROBE=object()
EXPORT_LABELS={'drums','bass','melody','vocal','fx','other','mix'}
def send(data):
    line=json.dumps(data,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    with outlock:sys.stdout.write(line+'\n');sys.stdout.flush()


@contextmanager
def _cache_reads():
    """One pin per validated path per request, including a nested export meter."""
    revisions = {}
    try:
        yield revisions
    finally:
        with _cache_locks_guard:
            for path in revisions:
                _cache_readers[path] -= 1
                if not _cache_readers[path]:
                    del _cache_readers[path]


def clip_bpm(value, label):
    try:
        bpm = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f'{label} BPM 需要在 20 至 400 之间') from None
    if not 20 <= bpm <= 400:
        raise ValueError(f'{label} BPM 需要在 20 至 400 之间')
    return bpm


def _safe_stem(name, fallback='Track'):
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', '_', str(name or '')).strip(' .')
    if valid(title):
        title = Path(title).stem
    title = title.encode('utf-16-le')[:120].decode('utf-16-le', 'ignore').rstrip(' .')
    return title or fallback


def clip_spec(track, index, tempo):
    if not isinstance(track, dict) or not isinstance(track.get('path'), str):
        raise ValueError('轨道缺少原始音频路径')
    path = Path(track['path']).resolve()
    if not valid(path) or not path.is_file():
        raise ValueError('找不到原始音频，请检查采样位置')
    kind = track.get('kind', 'shot')
    if kind not in ('shot', 'loop'):
        raise ValueError('采样类型必须为 shot 或 loop')
    source = track.get('source') if kind == 'loop' else None
    if source is not None:
        source = clip_bpm(source, '原始')
    pitch = stretch.semitones(track.get('pitch', 0))
    title = track.get('name') or path.stem
    if not isinstance(title, str):
        raise ValueError('无效的采样名')
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', '_', title).strip(' .')
    if valid(title):
        title = Path(title).stem
    # Reserve room for the app data path and the DAW's Windows path handling.
    title = title.encode('utf-16-le')[:144].decode('utf-16-le', 'ignore').rstrip(' .')
    name = f'{index:02d}_{tempo}bpm_{pitch:+d}st_{title or "Sample"}.wav'
    info = path.stat()
    length = stretch.clip_length(track.get('stretchBeats'))
    spec = (str(path), source, kind, pitch, info.st_size, info.st_mtime_ns)
    trim = stretch.clip_trim(track.get('trim'))
    if trim is not None:
        spec += (length, ('trim1', *trim))
    elif length is not None:
        spec += (length,)
    return spec, name


def clip_stamp(path):
    info = path.stat()
    return [path.name, info.st_size, info.st_mtime_ns]


def existing_clips(folder, key, names):
    """Never replace files a DAW might already reference, even after edits."""
    try:
        record = json.loads((folder / '.sonora.json').read_text('utf8'))
        paths = [folder / name for name in names]
        if record == dict(key=key, files=[clip_stamp(path) for path in paths]):
            return dict(paths=list(map(str, paths)))
    except (OSError, ValueError):
        pass
    return None


class MixCancellation:
    """Check the generation at both the cache lock and the DSP slot."""
    def __init__(self, service, generation, event):
        self.service = service
        self.generation = generation
        self.event = event

    def is_set(self):
        if self.event is not None and self.event.is_set():
            return True
        with self.service.gen_lock:
            return self.generation < self.service.mix_gen


class ListenRequest:
    def __init__(self, q):
        self.q = q
        self.cancelled = threading.Event()
        self.stage = 'cache' if q['op'] == 'audio' else 'work'


class ListenQueue:
    """Only the latest single-clip listen may wait for work or send a result.

    One lightweight cache reader stays available even when both workers are
    finishing native renders. Short WAVs get a bounded slot of their own.
    All stages share one replaceable pending item, never a FIFO of clicks.
    """
    def __init__(self, service, audio, enqueue=None):
        self.service = service
        self.audio = audio
        self.enqueue = enqueue
        self.changed = threading.Condition()
        self.current = None
        self.closing = False
        self.short = stretch.isolated()
        stages = ['cache', 'work', 'work']
        if self.short:
            stages.append('short')
        self.threads = [threading.Thread(target=self.run, args=(stage,), name='listen-' + stage)
                        for stage in stages]
        for thread in self.threads:
            thread.start()

    def submit(self, q):
        stop = q['op'] == 'cancelListen'
        with self.changed:
            old = self.current
            # A late stop belongs only to its own selection. inspect and audio
            # can arrive in succession with the very same generation number.
            if stop and old and old.q['listenGen'] != q['listenGen']:
                old = None
            else:
                if old:
                    old.cancelled.set()
                self.current = None if stop else ListenRequest(q)
                self.changed.notify_all()
        if old:
            self.service.post(dict(id=old.q['id'], ok=True, result={'cancelled': True}))
        if stop:
            self.service.post(dict(id=q['id'], ok=True, result={'cancelled': old is not None}))

    def claim(self, q):
        """An audition added to the arrangement must finish under its original RPC id."""
        transfer = None
        with self.changed:
            item = self.current
            match = item is not None and item.q['op'] == 'audio' and item.q['listenGen'] == q['listenGen']
            if match:
                self.current = None
                if item.stage == 'running':
                    item.stage = 'claimed'
                else:
                    # Only a cache probe can be in flight. It never writes or renders.
                    item.cancelled.set()
                    transfer = item.q
                self.changed.notify_all()
        if transfer:
            if self.enqueue is None:
                self.audio.submit(self.service.handle, transfer)
            else:
                self.enqueue(transfer)
        self.service.post(dict(id=q['id'], ok=True, result={'claimed': match}))

    def run(self, stage):
        while True:
            with self.changed:
                while self.current is None or self.current.stage != stage:
                    if self.closing and self.current is None:
                        return
                    self.changed.wait()
                item = self.current
                item.stage = 'checking' if stage == 'cache' else 'running'
            probe = _SHORT_PROBE if stage == 'short' else (_HOT_PROBE if stage == 'cache' else False)
            reply = self.service.response(item.q, item.cancelled, cache_only=probe)
            miss = probe and reply['ok'] and reply['result'] is None
            with self.changed:
                # Cancellation already settled the original RPC, including
                # cases where a native render finished and populated the cache.
                if self.current is item:
                    if miss:
                        item.stage = 'short' if self.short and stage == 'cache' else 'work'
                        self.changed.notify_all()
                        continue
                    self.current = None
                    self.changed.notify_all()
                elif item.stage != 'claimed':
                    continue
            if miss:
                # A short probe was claimed mid-read but needs the full decoder.
                self.audio.submit(self.service.handle, item.q)
            else:
                self.service.post(reply)

    def close(self):
        # Drain the last selected clip on EOF, just like the other RPC pools.
        with self.changed:
            self.closing = True
            self.changed.notify_all()
        for thread in self.threads:
            thread.join()


def _drop_version(path):
    info=os.stat(path)
    if not stat.S_ISREG(info.st_mode):raise ValueError('无法读取音频，文件可能已移动')
    return info.st_size,info.st_mtime_ns,info.st_dev,info.st_ino,info.st_ctime_ns


def _drop_metadata(p,version):
    # Only detached, read-only metadata. Never cache a catalogue ID, edits or PCM.
    m=sonic.analyze(p,with_character=True)
    blob=m.pop('character',None)
    pack=Path(p).parent.name
    row,_=guidance.classify(0,p,pack,m,{},blob)
    if _drop_version(p)!=version:raise ValueError('原始文件已变动，请重试')
    data=dict(m,path=p,id=None,name=Path(p).stem,pack=pack,size=version[0],state=1,
              measure=guidance.details(blob),role=row[2],flex=row[3],style_source=row[4],key_mode=bool(row[5]))
    return json.dumps(data,ensure_ascii=False,allow_nan=False,separators=(',',':'))


def _query_event(recent,q):
    # Only the stdin reader updates generations, before the work can queue.
    session=q.get('querySession');gen=q.get('queryGen')
    if not isinstance(session,str) or not 0<len(session)<=64 or type(gen) is not int or gen<=0:return None
    current=recent.get(session)
    if current:
        last,event=current
        if gen==last:return event  # concurrent pages of the same result
        if gen<last:
            stale=threading.Event();stale.set();return stale
        event.set()
        del recent[session]
    event=threading.Event();recent[session]=(gen,event)
    # Bound history across document reloads. Eviction never cancels another window.
    if len(recent)>64:del recent[next(iter(recent))]
    return event


class Service:
    def __init__(self,root):
        self.catalog=cat=Catalog(root,send)
        self._drop_metadata=lru_cache(maxsize=MAX_TRACKS)(_drop_metadata)
        self.exports=cat.dir/'Exports';self.cache=cat.dir/'Preview';self.cache.mkdir(exist_ok=True)
        self.wake=threading.Event();self.wake.set()
        self.export_lock=threading.Lock();self.settings_lock=threading.Lock()
        self.level_lock=threading.Lock();self.last_headroom=None
        self.gen_lock=threading.Lock();self.mix_gen=0
        self.trim_lock=threading.Lock();self.cache_writes=0;self.last_trim=time.monotonic()
        self.thread=threading.Thread(target=self.background,daemon=True);self.thread.start()
    def background(self):
        cat=self.catalog
        try:
            self.trim(grace=600)
            while not cat.stop.is_set():
                requested=self.wake.wait(timeout=60);self.wake.clear()
                if cat.stop.is_set():break
                stretch.trim_workers()
                if not requested and time.monotonic()-self.last_trim<300:continue
                if self.cache_writes>=24 or time.monotonic()-self.last_trim>=300:
                    self.trim(grace=180)
                if cat.pending():cat.analyze_all(min(4,max(1,(os.cpu_count() or 4)//4)))
        except Exception as e:
            traceback.print_exc()
            reason=storage_full_message(e,cat.dir) or (str(e) or '后台读取失败')
            send(dict(event='notice',message='后台任务已暂停，解决问题后重新启动可继续。'+reason))
        finally:cat.close_current()
    def trim(self,grace=180):
        with self.trim_lock:
            self.cache_writes=0;self.last_trim=time.monotonic()
            now=time.time();cached=[];total=0
            for f in self.cache.glob('*.wav'):
                try:
                    stat=f.stat();side=f.with_suffix('.json')
                    try:access=side.stat().st_mtime
                    except OSError:access=stat.st_mtime
                    cached.append((access,stat.st_size,f));total+=stat.st_size
                except OSError:continue
            # Under heavy sustained sessions (rapid FX/BPM churn), shorten grace so disk stays bounded.
            eff_grace=20 if total>int(CACHE_LIMIT*1.4) else grace
            cutoff=now-eff_grace;size=0
            for stamp,amount,p in sorted(cached,reverse=True):
                size+=amount
                if size<=CACHE_LIMIT or stamp>=cutoff:continue
                try:
                    with self.cache_lock(p.stem):
                        with _cache_locks_guard:
                            if p in _cache_readers:continue
                        side=p.with_suffix('.json')
                        try:access=side.stat().st_mtime
                        except OSError:access=p.stat().st_mtime
                        if access>=cutoff:continue
                        p.unlink();p.with_suffix('.json').unlink(missing_ok=True)
                except OSError:continue
            # Also collect sidecars left behind by older versions.
            side_cutoff=now-600
            for side in self.cache.glob('*.json'):
                try:
                    with self.cache_lock(side.stem):
                        if side.stat().st_mtime<side_cutoff and not side.with_suffix('.wav').exists():side.unlink()
                except OSError:continue
    def cache_lock(self, code):
        # Holders and waiters keep a strong reference. After the last one
        # leaves, the registry drops the lock and its key automatically.
        key = self.cache / code
        with _cache_locks_guard:
            lock = _cache_locks.get(key)
            if lock is None:
                lock = _cache_locks[key] = threading.Lock()
            return lock
    @staticmethod
    def cache_info(path,preview=False):
        # A stale JSON sidecar can outlive a shortened WAV. libsndfile will
        # decode its valid prefix with no error, silently dropping the tail.
        try:
            data=json.loads(path.with_suffix('.json').read_text('utf8'))
            if not isinstance(data,dict):return None
            frames=data.get('frames')
            if type(frames) is not int or not 0<frames<=stretch.RATE*stretch.MAX_SECONDS:return None
            if data.get('sample_rate')!=stretch.RATE or data.get('duration')!=frames/stretch.RATE:return None
            if not preview and (type(data.get('beats')) not in (int,float) or not 0<data['beats']<=stretch.MAX_SECONDS*400/60):return None
            if not 0<=data.get('peak')<=1 or not 0<data.get('output_gain')<=1:return None
            json.dumps(data,allow_nan=False)
            with sf.SoundFile(path,'r') as wav:
                if (wav.format,wav.subtype,wav.samplerate,wav.channels,wav.frames)!=('WAV','PCM_24',stretch.RATE,2,frames):return None
            return data
        except (TypeError,ValueError,OSError,sf.SoundFileError):return None
    def audio(self,q,*,cancelled=None,cache_only=False):
        if type(q.get('mixGen')) is int:
            cancelled=MixCancellation(self,q['mixGen'],cancelled)
        if cancelled is not None and cancelled.is_set():return {'cancelled':True}
        p=os.path.abspath(q['path']);s=os.stat(p)
        if not valid(p) or not os.path.isfile(p):raise ValueError('请选择音频文件')
        src=q.get('source');bpm=q.get('bpm',120);kind=q.get('kind','shot');preview=q.get('preview',False)
        pitch=stretch.semitones(q.get('pitch',0))
        fx=None if preview else stretch.fx_options(q.get('fx'))
        version='v4' if not preview and kind=='loop' and src else 'v3'
        key=(p,s.st_size,s.st_mtime_ns,src,bpm,kind,preview,version)
        length=None if preview else stretch.clip_length(q.get('stretchBeats'))
        trim=None if preview else stretch.clip_trim(q.get('trim'))
        if trim is not None:
            key+=(length, ('trim1', *trim))
        elif length is not None:
            key+=(length,)
        # Both stages use the same source revision. On a wet miss release its
        # lock before preparing the dry audio, then recheck under the wet lock.
        result=self._audio_entry(key,pitch,fx,cancelled,cache_only)
        if result is not None or cache_only:return result
        dry=self._audio_entry(key,pitch,None,cancelled,False)
        if dry.get('cancelled'):return dry
        return self._audio_entry(key,pitch,fx,cancelled,False,dry)
    def _audio_entry(self,key,pitch,fx,cancelled,cache_only,dry=None):
        p,size,modified,src,bpm,kind,preview,_=key[:8]
        length_opts=dict(stretch_beats=key[8]) if len(key)>8 else {}
        trim=key[9][1:] if len(key)>9 else None
        if trim is not None:length_opts['trim']=trim
        def check_source():
            current=os.stat(p)
            if (current.st_size,current.st_mtime_ns)!=(size,modified):
                raise ValueError('原始文件已变动，请重试')
        if pitch:key+=('pitch1',pitch)  # Keep existing, unshifted caches usable.
        if fx:key+=('fx1',fx)
        code=hashlib.sha256(repr(key).encode()).hexdigest()[:24]
        out=self.cache/(code+'.wav');side=self.cache/(code+'.json')
        lock=self.cache_lock(code)
        if cache_only:
            # Two simultaneous readers of one hot entry can collide. Give
            # the queue a few milliseconds to wait for a reader of that exact
            # WAV. Never wait behind a cold render or during a direct lookup.
            if not lock.acquire(blocking=False):
                if cache_only is True or not out.exists() or not lock.acquire(timeout=.006):
                    return None
        elif cancelled is not None:
            while not lock.acquire(timeout=.025):
                if cancelled.is_set():return {'cancelled':True}
        else:lock.acquire()
        try:
            if cancelled is not None and cancelled.is_set():return {'cancelled':True}
            if out.exists() and side.exists():
                result=self.cache_info(out,preview)
                trim_valid=trim is None or result is not None and result.get('trim')==list(trim) and type(result.get('full_frames')) is int and type(result.get('clip_frames')) is int and type(result.get('full_beats')) in (int,float) and 0<result['full_beats']<=stretch.MAX_SECONDS*400/60 and 0<result['clip_frames']<=result['full_frames']<=stretch.RATE*stretch.MAX_SECONDS
                if result is not None and result.get('pitch',0)==pitch and trim_valid:
                    check_source()
                    try:side.touch()
                    except OSError:pass
                    return dict(result,path=str(out),pitch=pitch)
            if (cache_only and cache_only is not _SHORT_PROBE) or (fx and dry is None):return None
            if cancelled is not None and cancelled.is_set():return {'cancelled':True}
            token=stretch.render_cancelled.set(cancelled)
            try:
                res=None
                if cache_only is _SHORT_PROBE and not length_opts and not fx and size<=1024*1024:
                    res=stretch.quick_clip(p,str(out),bpm,preview,src,kind,pitch)
                if res is None:
                    if cache_only:return None
                    if fx:
                        res=dict(dry,**stretch.apply_fx(dry['path'],str(out),bpm,fx))
                        del res['path']  # Keep aligned musical beats independent of effect tails.
                    elif preview:res=stretch.preview(p,str(out),30,pitch)
                    else:res=stretch.render(p,str(out),src,bpm,kind,pitch,**length_opts)
            except concurrent.futures.CancelledError:
                return {'cancelled':True}
            finally:stretch.render_cancelled.reset(token)
            try:check_source()
            except (OSError,ValueError):
                # The renderer replaced this WAV. An old sidecar must not
                # accidentally validate it if the original source returns.
                side.unlink(missing_ok=True)
                out.unlink(missing_ok=True)
                raise
            side.write_text(json.dumps(res,ensure_ascii=False),'utf8')
            self.cache_writes+=1
            if self.cache_writes>=24:self.wake.set()
            return dict(res,path=str(out))
        finally:lock.release()
    def clips(self, q):
        """Publish a complete, ordered set of original-length dry DAW clips."""
        tracks = q.get('tracks')
        if not isinstance(tracks, list) or not 1 <= len(tracks) <= MAX_TRACKS:
            raise ValueError(f'请选择 1 至 {MAX_TRACKS} 条采样')
        bpm = clip_bpm(q.get('bpm'), '目标')
        tempo = str(int(bpm)) if bpm.is_integer() else str(bpm)
        with self.export_lock:
            specs = []
            for index, track in enumerate(tracks, 1):
                try:
                    specs.append(clip_spec(track, index, tempo))
                except ValueError as error:
                    raise ValueError(f'第 {index} 轨：{error}') from error
            names = [name for _, name in specs]
            key = hashlib.sha256(repr(('clips1', bpm, specs)).encode()).hexdigest()
            root = self.exports / 'Clips'
            root.mkdir(parents=True, exist_ok=True)
            base = root / f'{tempo}bpm_{key[:16]}'
            target = base
            suffix = 1
            while target.exists():
                prior = existing_clips(target, key, names)
                if prior:
                    return prior
                suffix += 1
                target = root / f'{base.name}_{suffix}'

            # Render from the source directly. The monitor cache can have FX,
            # peak protection, a preview cut, or loop-grid trimming baked in.
            with tempfile.TemporaryDirectory(dir=root, prefix='.prepare-') as tmp:
                stage = Path(tmp)
                rendered = {}
                for index, (spec, name) in enumerate(specs, 1):
                    path, source, kind, pitch, size, modified = spec[:6]
                    dest = stage / name
                    try:
                        if spec in rendered:
                            shutil.copyfile(rendered[spec], dest)
                        else:
                            opts = dict(stretch_beats=spec[6]) if len(spec)>6 else {}
                            if len(spec)>7:opts['trim']=spec[7][1:]
                            result = stretch.render(path, dest, source, bpm, kind, pitch, full_length=True, **opts)
                            if sf.info(dest).frames != result['frames']:
                                raise ValueError('WAV 写入不完整，请检查磁盘空间')
                            rendered[spec] = dest
                    except sf.SoundFileError as error:
                        raise ValueError(f'第 {index} 轨写入失败，请检查磁盘空间和写入权限') from error
                    except ValueError as error:
                        raise ValueError(f'第 {index} 轨：{error}') from error
                for index, (spec, _) in enumerate(specs, 1):
                    info = os.stat(spec[0])
                    if (info.st_size, info.st_mtime_ns) != spec[4:6]:
                        raise ValueError(f'第 {index} 轨的原始文件已变动，请重新准备')
                record = dict(key=key, files=[clip_stamp(stage / name) for name in names])
                (stage / '.sonora.json').write_text(json.dumps(record), 'utf8')
                stage.rename(target)
            return dict(paths=[str(target / name) for name in names])
    def _check_track(self, path, exact_clip):
        if self.cache_info(path) is not None:
            return
        if exact_clip:
            # Older clients can copy a complete preview, never mix or process it.
            copy = self.cache_info(path, preview=True)
            if (copy and 'beats' not in copy and 'synced' not in copy
                    and copy.get('truncated') is False
                    and type(copy.get('source_duration')) in (int, float)
                    and 0 < copy['source_duration'] <= 30
                    and abs(copy['duration'] - copy['source_duration']) <= 1 / stretch.RATE):
                return
        raise ValueError('音频缓存不完整，请重新同步采样后再导出')

    def cached_tracks(self, tracks, *, exact_clip=False, reads=None):
        if reads is None:
            with _cache_reads() as reads:
                return self.cached_tracks(tracks, exact_clip=exact_clip, reads=reads)
        if not isinstance(tracks, list) or not 1 <= len(tracks) <= MAX_TRACKS:
            raise ValueError(f'请选择 1 至 {MAX_TRACKS} 条采样')
        cache = self.cache.resolve()
        by_name, versions = {}, []
        for track in tracks:
            if not isinstance(track, dict) or not isinstance(track.get('path'), str):
                raise ValueError('轨道缺少音频路径')
            name = track['path']
            if name not in by_name:
                path = Path(name).resolve()
                if path.parent != cache or path.suffix != '.wav' or not path.is_file():
                    raise ValueError('请等待采样同步完成')
                with self.cache_lock(path.stem):
                    info = path.stat()
                    version = info.st_size, info.st_mtime_ns
                    try:
                        side = path.with_suffix('.json').stat()
                    except FileNotFoundError:
                        raise ValueError('音频缓存不完整，请重新同步采样后再导出') from None
                    stamp = version, side.st_size, side.st_mtime_ns, exact_clip
                    key = self.cache / path.name
                    if reads.get(key) != stamp:
                        self._check_track(path, exact_clip)
                        # Register before releasing the same key lock used by trim.
                        # No key lock is held during DSP, copying, or another lookup.
                        if key not in reads:
                            with _cache_locks_guard:
                                _cache_readers[key] = _cache_readers.get(key, 0) + 1
                        reads[key] = stamp
                    by_name[name] = version
            versions.append(by_name[name])
        return versions

    def headroom(self,q):
        with _cache_reads() as reads:
            return self._headroom(q, reads)
    def _headroom(self,q,reads):
        tracks=q['tracks'];versions=self.cached_tracks(tracks,reads=reads)
        for t in tracks:
            if not isinstance(t.get('group'),str) or t['group'] not in EXPORT_LABELS-{'mix'}:raise ValueError('无效的导出分组')
        key=json.dumps([tracks,q['bpm'],q['bars'],versions],sort_keys=True,allow_nan=False)
        # Keep only the last result. Moving a fader or replacing a cached WAV
        # invalidates it. The meter and an export can request the same mix.
        with self.level_lock:
            previous=self.last_headroom
            if previous and previous[0]==key:return previous[1]
            result=stretch.headroom(tracks,q['bpm'],q['bars'])
            self.last_headroom=(key,result)
            return result
    def export_path(self,bpm,label):
        tempo=str(int(bpm)) if bpm.is_integer() else str(bpm)
        prefix='Sonora_'+(label+'_' if label else '')+tempo+'bpm_'
        out=self.exports/(prefix+time.strftime('%Y%m%d_%H%M%S')+('_%03d.wav'%(time.time_ns()//1000000%1000)))
        base=out;counter=1
        while out.exists():
            out=base.with_name(base.stem+'_'+str(counter)+'.wav');counter+=1
        return out
    def export(self,q):
        with self.export_lock, _cache_reads() as reads:
            tracks=q['tracks']
            self.cached_tracks(tracks,exact_clip=bool(q.get('single') and not q.get('processClip')),reads=reads)
            if q.get('single') and len(tracks)!=1:raise ValueError('单轨导出只能选择一条采样')
            label=q.get('label') or ''
            if label and (not isinstance(label,str) or label not in EXPORT_LABELS):raise ValueError('无效的导出分组')
            try:bpm=float(q['bpm'])
            except (KeyError,TypeError,ValueError,OverflowError):raise ValueError('BPM 需要在 20 至 400 之间') from None
            if not 20<=bpm<=400:raise ValueError('BPM 需要在 20 至 400 之间')
            self.exports.mkdir(exist_ok=True)
            if q.get('single'):
                out=self.export_path(bpm,label)
                if q.get('processClip'):
                    result=stretch.export_clip(tracks[0],str(out));return dict(result,path=str(out))
                # Older clients request an exact copy of the synchronized asset.
                fd,temp=tempfile.mkstemp(dir=self.exports,prefix='.clip-',suffix='.tmp');os.close(fd)
                try:
                    shutil.copyfile(tracks[0]['path'],temp);os.replace(temp,out)
                finally:Path(temp).unlink(missing_ok=True)
                return dict(path=str(out))
            scope=q.get('scope');gain=1.
            if scope is not None:
                gain=self._headroom(dict(tracks=scope,bpm=q['bpm'],bars=q['bars']),reads)['output_gain']
            key=q.get('key')
            if q.get('tracksMode'):
                if not scope:raise ValueError('当前没有可导出的轨道')
                tempo_str=str(int(bpm)) if bpm.is_integer() else str(bpm)
                root=self.exports/'Tracks'
                root.mkdir(parents=True,exist_ok=True)
                stamp=time.strftime('%Y%m%d_%H%M%S')+('_%03d'%(time.time_ns()//1000000%1000))
                folder=root/f'{tempo_str}bpm_{int(q["bars"])}bars_{stamp}'
                folder.mkdir(parents=True,exist_ok=True)
                outputs=[]
                try:
                    for idx,t in enumerate(scope,1):
                        title=_safe_stem(t.get('name') or t.get('group') or f'Track_{idx}',f'Track_{idx}')
                        out=folder/f'{idx:02d}_{t["group"]}_{title}.wav'
                        stretch.mix([t],str(out),bpm,q['bars'],shared_gain=gain,key=key)
                        outputs.append(out)
                except Exception:
                    shutil.rmtree(folder,ignore_errors=True)
                    raise
                return dict(path=str(outputs[0]),paths=list(map(str,outputs)),output_gain=gain)
            if q.get('stems'):
                if not scope:raise ValueError('请指定要导出的分组')
                grouped={};outputs=[]
                for t in scope:grouped.setdefault(t['group'],[]).append(t)
                try:
                    for group,members in grouped.items():
                        out=self.export_path(bpm,group)
                        stretch.mix(members,str(out),bpm,q['bars'],shared_gain=gain,key=key)
                        outputs.append(out)
                except Exception:
                    for file in outputs:file.unlink(missing_ok=True)
                    raise
                return dict(path=str(outputs[0]),paths=list(map(str,outputs)),output_gain=gain)
            out=self.export_path(bpm,label)
            result=stretch.mix(tracks,str(out),bpm,q['bars'],shared_gain=gain,key=key);result['path']=str(out);return result
    def dispatch(self,q,cancelled=None,*,cache_only=False):
        op=q['op']
        if op=='audio':return self.audio(q,cancelled=cancelled,cache_only=cache_only)
        if op=='clips':return self.clips(q)
        if op=='headroom':return self.headroom(q)
        if op=='export':return self.export(q)
        if op=='query':
            if cancelled is None:return self.catalog.query(q)
            return self.catalog.query(q,cancelled=cancelled)
        cat=self.catalog;db=cat.db;i=q.get('clip')
        if op=='recommend':return recommend(cat,q,cancelled=cancelled.is_set if cancelled is not None else None)
        if op=='stats':return cat.stats()
        if op=='packpaths':
            names=q.get('names')
            if not isinstance(names,list) or len(names)>64:raise ValueError('一次最多读取 64 个采样包')
            rows=[db.execute('SELECT path FROM clips WHERE pack=? LIMIT 1',(n,)).fetchone() for n in names]
            return [row[0] if row else '' for row in rows]
        if op in ('scan','relocate'):
            if op=='scan':result=cat.scan(q.get('paths') or [r['path'] for r in cat.roots()],bool(q.get('force')))
            else:result=cat.relocate(int(q['root']),q['path'])
            self.wake.set();return result
        if op=='pause':
            if q['value']:cat.pause.set()
            else:cat.pause.clear();self.wake.set()
            cat.progress();cat.invalidate();return True
        if op=='remove':cat.remove(int(q['root']));return True
        if op=='inspect':
            if cancelled is not None and cancelled.is_set():return {'cancelled':True}
            if cancelled is None:return cat.inspect(i)
            token=inspect_cancelled.set(cancelled)
            try:return cat.inspect(i)
            finally:inspect_cancelled.reset(token)
        if op=='edit':
            with self.settings_lock:return cat.edit(i,q['changes'])
        if op=='favorite':
            with cat.write,db:
                changed=db.execute('UPDATE clips SET fav=? WHERE id=?',(int(bool(q['value'])),i)).rowcount
                if changed!=1:raise ValueError('采样已移除，请刷新采样库后重试')
            cat.invalidate();return bool(q['value'])
        if op=='played':
            with cat.write,db:db.execute('UPDATE clips SET played=? WHERE id=?',(int(time.time()*1000),i))
            return True
        if op=='clearHistory':
            with cat.write,db:db.execute('UPDATE clips SET played=0 WHERE played>0')
            return True
        if op=='file':
            p=os.path.abspath(q['path'])
            if not valid(p):raise ValueError('无法读取音频，文件可能已移动')
            version=_drop_version(p)
            row=db.execute('SELECT id,size,stamp FROM clips WHERE path=?',(p,)).fetchone()
            if row and row[1:]==version[:2]:
                data=cat.inspect(row[0])
                if os.path.normcase(data['path'])!=os.path.normcase(p) or data['size']!=version[0]:
                    raise ValueError('原始文件已变动，请重试')
            else:
                # A changed path must never inherit the old ID, manual key or BPM.
                code='drop-'+hashlib.sha256(repr((p,version)).encode()).hexdigest()
                with self.cache_lock(code):data=json.loads(self._drop_metadata(p,version))
                if row:data['indexChanged']=True
            if _drop_version(p)!=version:raise ValueError('原始文件已变动，请重试')
            return data
        if op=='read':
            row=db.execute('SELECT v FROM settings WHERE k=?',(q['k'],)).fetchone()
            value=json.loads(row[0]) if row else None
            if q['k']=='mix':cat.sync_mix_paths(value)
            return value
        if op=='save':
            with self.settings_lock,cat.write,db:
                if q['k']=='mix':cat.sync_mix_paths(q['v'],saving=True)
                db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)',(q['k'],json.dumps(q['v'],ensure_ascii=False)))
            return True
        raise ValueError('无法识别操作')
    def response(self,q,cancelled=None,*,cache_only=False):
        try:return dict(id=q['id'],ok=True,result=self.dispatch(q,cancelled,cache_only=cache_only))
        except Exception as e:
            msg=str(e) or '操作无法完成，请重试'
            if isinstance(e,FileNotFoundError):msg='音频或目录不存在，请检查磁盘或重新定位文件夹'
            elif isinstance(e,PermissionError):msg='没有读写权限，请检查文件占用和应用目录'
            elif full:=storage_full_message(e,getattr(getattr(self,'catalog',None),'dir',None)):msg=full
            return dict(id=q.get('id'),ok=False,error=msg[:400])
    def post(self,reply):
        try:send(reply)
        except (BrokenPipeError,EOFError):self.catalog.stop.set()
        except (TypeError,ValueError) as e:send(dict(id=reply.get('id'),ok=False,error=str(e)[:400]))
    def handle(self,q,cancelled=None):
        self.post(self.response(q,cancelled))
    def probe_audio(self,q,audio,short=None):
        # Keep hot hits out of the short-transform queue. Each miss passes
        # ownership of the sole reply to the next stage, which rechecks the file.
        reply=self.response(q,cache_only=_HOT_PROBE if short is not None else _SHORT_PROBE)
        if reply['ok'] and reply['result'] is None:
            try:
                if short is None:audio.submit(self.handle,q)
                else:short.submit(self.probe_audio,q,audio)
                return
            except RuntimeError as error:
                reply=dict(id=q.get('id'),ok=False,error=str(error)[:400])
        self.post(reply)
    def serve(self):
        audio_workers=stretch.RENDER_WORKERS
        listens=None
        queries={}
        # Queue serialized operations before they can occupy an audio worker.
        # Full renders, bulk short clips and interactive edits have independent queues.
        with (concurrent.futures.ThreadPoolExecutor(5) as pool,
              concurrent.futures.ThreadPoolExecutor(audio_workers) as audio,
              concurrent.futures.ThreadPoolExecutor(2) as short,
              concurrent.futures.ThreadPoolExecutor(1) as direct,
              concurrent.futures.ThreadPoolExecutor(1) as probes,
              concurrent.futures.ThreadPoolExecutor(1) as exports,
              concurrent.futures.ThreadPoolExecutor(1) as meters,
              concurrent.futures.ThreadPoolExecutor(1) as serial,
              concurrent.futures.ThreadPoolExecutor(1) as recommendations):
            def enqueue_audio(q):
                # Shutdown drains probes, then short clips, then full renders.
                # Newly edited tracks must not wait for an entire multi-file drop.
                immediate = q.get('interactive') is True or 'listenGen' in q
                probes.submit(self.probe_audio,q,audio,direct if immediate else short)
            recommend_lock=threading.Lock();recommend_cancel=None
            try:
                for line in sys.stdin:
                    if not line.strip():continue
                    try:q=json.loads(line)
                    except ValueError:continue
                    if q.get('op')=='audio' and type(q.get('mixGen')) is int:
                        with self.gen_lock:
                            if q['mixGen']>self.mix_gen:self.mix_gen=q['mixGen']
                    elif q.get('op') in ('audio','inspect','cancelListen','claimListen') and type(q.get('listenGen')) is int:
                        if listens is None:listens=ListenQueue(self,audio,enqueue_audio)
                        if q['op']=='claimListen':listens.claim(q)
                        else:listens.submit(q)
                        continue
                    if q.get('op')=='recommend':
                        cancelled=None
                        if 'recGen' in q:
                            cancelled=threading.Event()
                            with recommend_lock:
                                if recommend_cancel is not None:recommend_cancel.set()
                                recommend_cancel=cancelled
                        recommendations.submit(self.handle,q,cancelled)
                    else:
                        op=q.get('op')
                        if op=='audio':
                            enqueue_audio(q)
                            continue
                        elif op in ('clips','export'):target=exports
                        elif op=='headroom':target=meters
                        elif op in ('save','favorite','played','clearHistory','read','edit'):target=serial
                        elif op=='query' and (event:=_query_event(queries,q)) is not None:
                            pool.submit(self.handle,q,event)
                            continue
                        else:target=pool
                        target.submit(self.handle,q)
            finally:
                self.catalog.stop.set();self.wake.set();self.thread.join(1.0)
                if listens is not None:listens.close()
        self.catalog.close_current()
if __name__=='__main__':
    for stream in [sys.stdin,sys.stdout,sys.stderr]:
        if stream:stream.reconfigure(encoding='utf-8',errors='replace')
    parser=argparse.ArgumentParser();parser.add_argument('--data',required=True);a=parser.parse_args()
    with stretch.isolated_dsp():
        Service(a.data).serve()
