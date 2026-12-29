"""Persistent read-only source catalogue. All writes are directed to the application data folder."""
import os, re, stat, sys, time, threading, sqlite3, unicodedata, json, concurrent.futures, random, errno
from collections import Counter
from contextvars import ContextVar
from weakref import WeakValueDictionary
from functools import lru_cache
from array import array
from pathlib import Path
import sonic
import guidance
import parts
import nature
from safeaudio import explain_failure

def storage_full_message(error, directory=None):
    # SQLite reports SQLITE_FULL as a DatabaseError rather than an OSError.
    # Extended error codes retain the primary SQLite code in the low byte.
    code=getattr(error,'sqlite_errorcode',None)
    if isinstance(error,sqlite3.Error) and (
        isinstance(code,int) and code & 0xff == sqlite3.SQLITE_FULL
        or 'database or disk is full' in str(error).casefold()):
        where=f'（{directory}）' if isinstance(directory,(str,os.PathLike)) else ''
        return f'索引数据库所在磁盘空间不足{where}。请先释放该磁盘的可用空间，再重试；不要删除 library.db 数据库。'
    if isinstance(error,OSError) and (
        error.errno==errno.ENOSPC or getattr(error,'winerror',None) in (39,112)):
        return '本地磁盘空间不足。请先释放相关磁盘的可用空间，再重试。'
    return None

EXTS=set('.wav .wave .aif .aiff .aifc .flac .mp3 .ogg .oga .opus .caf .w64 .au .rf64 .bwf'.split())
CATS=dict(kick='底鼓 大鼓 踢鼓',snare='军鼓 小鼓',clap='拍手 响指',hat='踩镲 hihat hi hat',cymbal='镲片 吊镲',perc='打击乐 percussion',drums='鼓组 鼓循环',bass='贝斯 低音 贝司',synth='合成器',keys='键盘 钢琴',guitar='吉他',strings='弦乐',brass='管乐 铜管 木管',orchestra='管弦合奏 管弦乐 交响乐',vocal='人声 歌声 vox',fx='音效 特效',ambient='氛围 环境',other='其他 未分类')
ALIASES={'future bass':'未来贝斯','dubstep':'达步','melodic dubstep':'旋律达步','trap':'陷阱','riser':'上升','downlifter':'下降','impact':'撞击','female':'女声','male':'男声','piano':'钢琴','snare':'军鼓','open hat':'开镲','closed hat':'闭镲','pad':'铺底 音垫','lead':'主音','pluck':'拨弦','reese':'瑞斯','shaker':'沙锤','tom':'通鼓','reverse':'反转 倒放','choir':'合唱','adlib':'即兴','dry':'干声','wet':'湿声','vocal chop':'人声切片','hip hop':'嘻哈 说唱 hiphop','lo-fi':'lofi','house':'浩室','kawaii':'可爱 日系','j-pop':'日系 日语 jpop','cinematic':'电影 影视','pop':'流行','ambient':'氛围','drum & bass':'dnb','melody':'旋律','chord':'和弦','arp':'琶音','jazz':'爵士','edm':'电子舞曲','rock':'摇滚','metal':'金属','trance':'迷幻舞曲','harmonium':'簧风琴 风琴','impulse response':'脉冲响应','orchestral':'管弦乐','glitch':'故障','noise':'噪声','dark':'暗黑','bright':'明亮','soft':'柔和','acoustic':'原声','electric':'电声','distorted':'失真','growl':'咆哮','texture':'纹理','violin':'小提琴','cello':'大提琴','flute':'笛','bass':'贝斯'}

def norm(x):return unicodedata.normalize('NFKC',x).casefold()
def valid(path):return os.path.splitext(path)[1].lower() in EXTS

# Accept only inflections already paired by the analyser. In particular, never
# trim a trailing s from an arbitrary filename, a style or an abbreviation.
def _plural(word):
    if word.endswith('y'):return word[:-1]+'ies'
    return word+('es' if word.endswith(('s','sh','ch','x')) else 's')

def _sound_plurals():
    forms={}
    for table in (sonic._CATS[0],sonic._TAGS[0]):
        for token,labels in table.items():
            plural=_plural(token)
            if table.get(plural)==labels:forms[plural]=token
    return forms

SOUND_PLURALS=_sound_plurals()

# Resolve known words against the existing columns at query time. In particular,
# older search strings also contain e.g. 钢琴 for every member of the Keys family.
def _search_vocabulary():
    words={}
    def register(field,label,spellings):
        forms={}
        for name in [label,*spellings]:
            key=name.replace('_',' ')
            for form in (key,key.replace(' ',''),key.replace(' ','-'),key.replace(' ','_')):
                forms[form]=None
        if field in ('tags','category'):
            for form in tuple(forms):
                plural=_plural(form)
                if plural.replace(' ','_').replace('-','_') in SOUND_PLURALS:forms[plural]=None
        names=tuple(forms)
        for form in forms:words[form]=(field,label,names)

    # Reuse the analyser's canonical names and Chinese words. Short filename
    # abbreviations such as 'sd' are deliberately left available for free text.
    extra={
        'color bass':'色彩贝斯 彩色贝斯 色彩贝司 colour_bass', 'melodic bass':'旋律贝斯 旋律贝司',
        'future bass':'未来贝司','bass house':'贝斯浩室','tech house':'科技浩室',
        'deep house':'深度浩室','progressive house':'渐进浩室','future house':'未来浩室',
        'hardcore':'硬核','hardstyle':'硬派舞曲','synthwave':'合成波','techno':'铁克诺',
        'drum & bass':'鼓打贝斯 鼓贝斯 drum_and_bass drum_n_bass drum_bass d_&_b d_n_b',
        'melodic dubstep':'旋律dubstep','dubstep':'回响贝斯 dub_step',
        'r&b':'rnb r_and_b', 'lo-fi':'lo_fi', 'hip hop':'嘻哈 说唱',
        'drum fill':'鼓加花 鼓过门', 'fill':'鼓花', 'bell':'铃铛 铃声 wind_chime wind_chimes', 'snap':'响指',
        'open hat':'open_hi_hat open_hihat open_hi-hat','closed hat':'closed_hi_hat closed_hihat closed_hi-hat',
        'crash':'吊镲','spoken':'对白','sweep':'扫频','supersaw':'超级锯齿',
        'sub bass':'次低音','top loop':'高频鼓循环','build up':'铺垫',
        'full loop':'完整循环','stem':'分轨',
    }
    for field,table in (('styles',sonic._GENRES),('tags',sonic._CATS),('tags',sonic._TAGS)):
        labels={v[-1].casefold():[] for v in table[0].values()}
        for token,entry in table[1].items():
            labels.setdefault(entry[-1].casefold(),[]).append(token)
        for label,spellings in labels.items():
            register(field,label,spellings+ALIASES.get(label,'').split()+extra.get(label,'').split())
    for cat,aliases in CATS.items():
        # Specific instruments are tags, not aliases for all keyboard/percussion sounds.
        names=[s for s in aliases.split() if s not in ('hi','hat','钢琴','响指','吊镲','鼓循环','铜管','木管')]
        if cat=='hat':names.extend(('hi_hat','hi-hat'))
        if cat=='vocal':names.extend(('voice','vocals'))
        if cat=='drums':names.extend(('drum','drum_kit'))
        if cat=='fx':names.append('sfx')
        if cat=='kick':names.append('kicks')
        register('category',cat,names)
    register('kind','loop',['循环','loops'])
    register('kind','shot',['one_shot','shots','one_shots','单次','单发'])
    register('drumloop','drum loop',['鼓循环','drum_loops'])
    register('epiano','rhodes',['电钢','电钢琴','electric_piano','e_piano','wurli','wurlitzer'])
    # A particular sound takes precedence over the analyser's broad tag, e.g.
    # 水声 used to select every clip tagged Atmosphere, including traffic.
    for alias,key in nature.KEYS.items():words[alias]=('nature',key,())
    # The existing text index deliberately associates 日系 with both J-Pop and Kawaii.
    words.pop('日系',None)
    return words

_SEARCH_WORDS=_search_vocabulary()
# Read old labels as well as names. Some electric pianos were classified
# as Piano alone, some have the separate Electric and Piano tags. A lone
# E beside Piano may be the musical key rather than an electric instrument.
ELECTRIC_PIANO=re.compile(r'电钢琴?|(?<![a-z])(?:electric(?:\s+|[_-])?pianos?|epianos?|rhodes|wurli(?:tzer)?)(?![a-z])')


_PIANO_FRAGMENTS=('piano','rhodes','wurli','电钢')

def electric_piano(labels):
    if not any(map(labels.__contains__, _PIANO_FRAGMENTS)):return False
    return bool(ELECTRIC_PIANO.search(labels) or '|electric|' in labels and '|piano|' in labels)


def _sound_pair(word):
    # Only split a complete, unquoted sound and a known modifier. Leave other
    # words and pasted filenames (e.g. 水晶 and 水声上升.wav) available literally.
    for modifier in ('氛围', '环境音', '环境声', '自然', '上升', '下落', '下降', '冲击', '撞击'):
        sound=word.removeprefix(modifier) if word.startswith(modifier) else word.removesuffix(modifier)
        if sound!=word and sound in nature.KEYS:
            return _SEARCH_WORDS[sound],_SEARCH_WORDS[modifier]

_SEARCH_TOKEN=re.compile(r'(-?)"([^"]+)"|(\S+)')
_SEARCH_BPM=re.compile(r'([0-9]{2,3}(?:\.[0-9]+)?) ?(?:bpm|拍)|bpm[ :=]?([0-9]{2,3}(?:\.[0-9]+)?)')

_STYLE_JOIN=re.compile(r'\s*[+/&]\s*|_|(?<=[^\s+/&_-])(?=[^\s+/&_-])')

def _style_pair(phrase):
    """Accept only a complete, unambiguous split into two distinct styles."""
    pair=None
    for join in _STYLE_JOIN.finditer(phrase):
        left=_SEARCH_WORDS.get(phrase[:join.start()])
        if not left or left[0]!='styles':continue
        right=_SEARCH_WORDS.get(phrase[join.end():])
        if not right or right[0]!='styles' or right[1]==left[1]:continue
        if pair and pair!=(left,right):return
        pair=(left,right)
    return pair

def _compact_filters(word):
    # Accept one complete Chinese sound with a genre, kind or explicit tempo.
    # Try the whole word before a two-character kind suffix (e.g. 鼓循环).
    if word.isascii():return
    match=re.search(r'[\u4e00-\u9fff]{2,}',word)
    if not match:return
    left,core,right=word[:match.start()],match[0],word[match.end():]
    if not right and len(core)>=4 and core not in _SEARCH_WORDS:
        core,right=core[:-2],core[-2:]
    sound=_SEARCH_WORDS.get(core)
    if not sound or sound[0] not in ('category','tags','drumloop'):return
    # A different complete split (过门 + 鼓循环 vs 过门鼓 + 循环) is ambiguous.
    if right and any(core[:i] in _SEARCH_WORDS and core[i:]+right in _SEARCH_WORDS
                     for i in range(1,len(core))):return
    def modifier(piece):
        if tempo:=_SEARCH_BPM.fullmatch(piece):return 'bpm',float(tempo[1] or tempo[2]),()
        term=_SEARCH_WORDS.get(piece)
        if not term:return
        if term[0]=='styles' and re.fullmatch('[a-z&]+',piece):return term
        if term[0]=='kind' and piece.isalpha() and not core.endswith('循环'):return term
    before,after=modifier(left),modifier(right)
    if left and not before or right and not after:return
    if before and after and (before[0]!='styles' or after[0] not in ('kind','bpm')):return
    if before or after:return [term for term in (before,sound,after) if term]

def _parse_search(text):
    """Consume known phrases before individual words. Quotes always mean literal text."""
    text=norm(text.strip()[:240]).replace('“','"').replace('”','"')
    tokens=_SEARCH_TOKEN.findall(text)[:14]
    terms=[];paired=False;allow_pairs=not valid(text)
    i=0
    while i<len(tokens):
        minus,literal,raw=tokens[i];i+=1
        if literal:
            terms.append((bool(minus),'literal',literal,()))
            continue
        negative=raw.startswith('-') and len(raw)>1
        word=raw[1:] if negative else raw
        # Two three-word styles and a separator can span seven tokens.
        combine=allow_pairs and not negative
        for size in range(min(6 if combine else 2,len(tokens)-i),-1,-1):
            tail=[row[2] for row in tokens[i:i+size]]
            if any(not part or part.startswith('-') for part in tail):continue
            phrase=' '.join([word,*tail])
            tempo=_SEARCH_BPM.fullmatch(phrase)
            if tempo:
                terms.append((negative,'bpm',float(tempo[1] or tempo[2]),()))
            elif phrase in nature.NAME_PHRASES:
                terms.append((negative,'phrase',phrase,()))
            elif phrase in _SEARCH_WORDS:
                terms.append((negative,*_SEARCH_WORDS[phrase]))
            elif combine and not size and (pair:=_sound_pair(word)):
                terms.extend((False,*term) for term in pair)
            elif combine and not size and word=='nature' and any(
                    row[2] in nature.KEYS for row in tokens[max(0,i-2):i+1]):
                terms.append((False,*_SEARCH_WORDS['自然']))
            elif combine and (pair:=_style_pair(phrase)):
                terms.extend((False,*style) for style in pair)
                paired=True
            elif combine and len(tokens)==1 and (filters:=_compact_filters(word)):
                terms.extend((False,*term) for term in filters)
            elif not size:
                terms.append((negative,'literal',word,()))
            else:continue
            i+=size
            break
    return terms,paired

_query_cancelled=ContextVar('query_cancelled',default=None)

class _QueryCancelled(Exception):pass

def _check_query():
    event=_query_cancelled.get()
    if event is not None and event.is_set():raise _QueryCancelled

def _query_stamp(cat):
    db=cat.db
    # data_version is meaningful only on the same SQLite connection.
    # Keep its token, never the executor thread's database handle, in the LRU.
    if db.in_transaction:return None
    owner=getattr(getattr(cat,'local',None),'db',None)
    return (owner.token if owner is not None else db,db.total_changes,db.execute('PRAGMA data_version').fetchone()[0])

def _matching_ids(cat,cache,key,load,max_bytes=None,*,pack=None):
    # One JSON list per fixed vocabulary key. Up to five readers can reuse it
    # once each has verified the same result on its own SQLite connection.
    serial=_query_stamp(cat)
    stamps,ids=cache.get(key,((),None))
    if serial in stamps:return ids
    if pack:
        # One extra slot across all pack filters. A partial result must never
        # replace the global result or be reused for a different sound/pack.
        serial=(serial,key,pack) if serial is not None and isinstance(pack,str) and len(pack)<=1024 else None
        key=('pack',);max_bytes=65536
        stamps,ids=cache.get(key,((),None))
        if serial in stamps:return ids
    ids=json.dumps(load(),separators=(',',':'))
    _check_query()
    if serial is not None and (max_bytes is None or len(ids)<=max_bytes):
        stamps,previous=cache.get(key,((),None))
        keep=stamps[-4:] if previous==ids else ()
        cache[key]=((*keep,serial),ids)
    return ids

def _label_ids(cat,key,pack=None):
    def load():
        match=electric_piano if key=='rhodes' else lambda labels: nature.matches(key,labels)
        # Each required ASCII fragment lies wholly within a name or a tag.
        # Always send Unicode and embedded NULs through the original NFKC and
        # casefold test. A connection with case-sensitive LIKE skips this cut.
        fragments=_PIANO_FRAGMENTS if key=='rhodes' else nature._FRAGMENTS[key]
        needles=['%'+s+'%' for s in fragments if s.isascii()]
        checks=["'A' NOT LIKE 'a'",'length(name)<>length(CAST(name AS BLOB))',
                'length(tags)<>length(CAST(tags AS BLOB))']
        checks.extend(field+' LIKE ?' for field in ('name','tags') for _ in needles)
        where=('pack=? AND ' if pack else '')+'('+' OR '.join(checks)+')'
        args=([pack] if pack else [])+needles*2
        rows=cat.db.execute('SELECT id,name,tags FROM clips WHERE '+where,args)
        rows.row_factory=None
        return [i for i,name,tags in rows if match(norm((name or '')+' '+(tags or '')))]
    return _matching_ids(cat,getattr(cat,'_nature_cache',{}),key,load,pack=pack)

def _phrase_ids(cat,value):
    def load():
        # Accept filename separators but avoid substrings such as Rewind Up.
        pattern=nature.NAME_PHRASES[value]
        rows=cat.db.execute('SELECT id,search FROM clips WHERE instr(search,?)>0',(value.split()[0],))
        return [i for i,text in rows if pattern.search(text)]
    return _matching_ids(cat,getattr(cat,'_nature_cache',{}),('phrase',value),load,65536)

def _search_conditions(terms,cat,pack=None):
    # Cheap numeric constraints first, before reading longer packed strings.
    priority={'bpm':0,'kind':1,'category':2,'drumloop':2,'styles':3,'tags':3,'epiano':3,'nature':3,'literal':4,'phrase':4}
    for negative,field,value,names in sorted(terms,key=lambda t:priority[t[1]]):
        if field=='literal':sql,args='instr(search,?)>0',[value]
        elif field=='phrase':sql,args='id IN (SELECT value FROM json_each(?))',[_phrase_ids(cat,value)]
        elif field in ('nature','epiano'):sql,args='id IN (SELECT value FROM json_each(?))',[_label_ids(cat,value,pack)]
        elif field in ('bpm','kind'):sql,args=field+'=?',[value]
        elif field=='drumloop':sql,args="category='drums' AND kind='loop'",[]
        else:
            if field=='category':
                if value=='drums':
                    sql,args="category IN ('drums','kick','snare','clap','hat','cymbal','perc')",[]
                else:sql,args='category=?',[value]
                if value=='ambient':sql+=' OR styles LIKE ?';args.append('%|Ambient|%')
            else:
                # Only canonical labels from the analyser reach LIKE. Delimiters
                # distinguish Male from Female and Bass from Future Bass.
                sql,args=field+' LIKE ?',['%|'+value+'|%']
                if value in ('house','dubstep'):
                    sql+=' OR styles LIKE ?';args.append('% '+value+'|%')
                if value=='breakbeat':sql+=' OR styles LIKE ?';args.append('%|Breakbeat|%')
                if value=='fill':sql+=' OR tags LIKE ?';args.append('%|Drum Fill|%')
            # Keep manually entered Chinese names/aliases searchable in either language.
            checks=['instr(lower(tags || styles),?)>0' for _ in names]
            sql+=" OR (manual<>'{}' AND ("+' OR '.join(checks)+'))'
            args.extend('|'+alias+'|' for alias in names)
        yield ('('+sql+') IS NOT TRUE' if negative else '('+sql+')'),args

def pack_name(path,root):
    parts=os.path.relpath(os.path.dirname(path),root).split(os.sep)
    generic=r'(?i)^(?:\.|samples?|sounds?|packs?|sample packs?|[0-9a-f]{16,}|wavs?|[0-9]{8}-[0-9]{6}|audio|splice|采样包?|.*风格合集|.*采样包合集.*|合集|学习工程|遗弃工程|下载的资源|(?:新建)?文件夹.*|new|新建|素材|我的采样|files|loops?|one[ _-]?shots?|presets?|project files|stems?|recorded|imported|processed|projects?|drum kits?)$'
    folders=[n.replace('_',' ').strip() for n in parts if not re.fullmatch(generic,n.strip())]
    fallback=os.path.basename(root) or root
    if not folders:return fallback
    part=folders[0]
    for n in folders[1:4]:
        if len(part)>14:break
        if re.search(r'(?i)(?:^|\b)(?:drums?|vocals?|kicks?|claps?|snares?|loops?|hihats?|percussion|cymbals?|guitars?|one shots?|hits?|fx|bass|leads?|melodic loops?|wavetables?|synths?|chords?|pianos?|instruments?|drum loops?)(?:\b|$)',n) and not re.search(r'(?i)pack|vol\.?\s*\d|bundle|library|samples?\b',n):break
        if len(n)<3 or re.fullmatch('(?i)[a-f0-9-]{24,}|[0-9]+',n):break
        if len(part)<7 and (len(n)>len(part) or len(n)>12) or len(n)>len(part) and (n.casefold().startswith(part.casefold()) or re.search(r'(?i)pack|vol\.?\s*\d|bundle|library|samples?\b',n)):part=n
        else:break
    part=re.sub(r'^【[^】]*】\s*(?=\S)|^Splice - |\.WAV\b.*$','',part,flags=re.I).strip(' -_')
    return re.sub(' +',' ',part) or fallback

def packed(tags):return '|'+ '|'.join(dict.fromkeys(t.strip().replace('|','') for t in tags if t.strip()))+'|'
def unpack(s):return [v for v in (s or '').split('|') if v]

def metadata(p,m):
    cat=m['category']; kind=m['kind']; tags=m['tags']; styles=m['styles']; bpm=m.get('bpm'); key=m.get('key')
    # SQLite returns REAL as float even for whole-number tempo hints. Keep
    # their searchable text identical on first analysis and later re-indexing.
    if m.get('bpm_source') in ('name','audio') and isinstance(bpm,float) and bpm.is_integer():bpm=int(bpm)
    label=' '.join([cat,CATS.get(cat,''),('loop 循环' if kind=='loop' else 'one shot oneshot 单次 单发'),*tags,*styles,*[ALIASES.get(t.lower(),'') for t in tags+styles],str(bpm or ''),key or ''])
    search=norm(os.path.basename(p)+' '+os.path.dirname(p)[-215:]+' '+label)
    return cat,kind,bpm,key,packed(tags),packed(styles),m.get('bpm_source',''),m.get('key_source',''),search

_LOOP_NUMBER = re.compile(r'loops?([0-9]{2,3})[ _.-]+([0-9]+)$', re.I)

def _in_numbered_series(db, path, start, end, number):
    """Require eight consecutive names, identical except for the same number.

    Use the path index, not the neighbours' derived BPM or analysis state, so
    results are independent of worker ordering and survive re-analysis.
    """
    def sibling(n):
        return path[:start] + str(n) + path[end:]
    if not db.execute('SELECT 1 FROM clips WHERE path IN (?,?) LIMIT 1',
                      (sibling(number-1),sibling(number+1))).fetchone():
        return False
    paths = [sibling(n) for n in range(number-7,number+8) if n!=number]
    sql = 'SELECT path FROM clips WHERE path IN (' + ','.join('?'*len(paths)) + ')'
    neighbours = {r[0].casefold() for r in db.execute(sql,paths)}
    count = 1
    for step in (-1,1):
        for i in range(1,8):
            if sibling(number+step*i).casefold() not in neighbours:break
            count += 1
    return count >= 8

def refine_tempo(db,path,m):
    """Resolve ambiguous bare numbers after duration and sibling paths are known."""
    source, bpm, duration = m.get('bpm_source',''), m.get('bpm'), m.get('duration')
    if source not in ('','name') or not duration or duration <= 0:return
    path = os.fspath(path)
    stem = os.path.splitext(os.path.basename(path))[0]
    if m['kind']=='loop':
        match = _LOOP_NUMBER.search(stem)
        if not match or (bpm and bpm != int(match[2])):return
        target = int(match[1])
        if not 55 <= target <= 210 or sonic._BPM.search(unicodedata.normalize('NFKC',path)):return
        def fits(tempo):
            bars = duration * tempo / 240
            return bars >= .98 and abs(bars-round(bars)) <= .01
        if fits(target) and not (bpm and fits(bpm)):
            m.update(bpm=target,bpm_source='name')
            return 'loop_number'
    elif m['kind']=='shot' and source=='name' and bpm and 55 <= bpm <= 210:
        beats = duration * bpm / 60
        if beats >= 4 or beats >= .965 and abs(beats-round(beats)) <= .035:return
        if sonic._BPM.search(unicodedata.normalize('NFKC',path)):return
        if sonic._segment(stem,True)[3][1]!=bpm:return
        matches = [x for x in sonic._TEMPO.finditer(stem) if x[0]==str(int(bpm))]
        if len(matches)!=1:return
        start = len(path)-len(os.path.basename(path))+matches[0].start()
        if _in_numbered_series(db,path,start,start+len(matches[0][0]),int(bpm)):
            # A coincidentally equal tempo from a construction-kit folder is
            # independent evidence even without a literal "BPM" suffix.
            folders = os.path.normpath(path).split(os.sep)[-4:-1]
            if any(sonic._segment(folder,False)[3][1]==bpm for folder in folders):return
            m.update(bpm=None,bpm_source='')
            return 'shot_number'

SQL='''
CREATE TABLE IF NOT EXISTS roots(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE COLLATE NOCASE, scanned INTEGER DEFAULT 0, warning TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS clips(id INTEGER PRIMARY KEY AUTOINCREMENT, root INTEGER, path TEXT UNIQUE COLLATE NOCASE, name TEXT, pack TEXT, size INTEGER, stamp INTEGER, added INTEGER, category TEXT, kind TEXT, bpm REAL, key TEXT, tags TEXT, styles TEXT, bpm_source TEXT, key_source TEXT, search TEXT, duration REAL, rate INTEGER, channels INTEGER, wave BLOB, state INTEGER DEFAULT 0, error TEXT DEFAULT '', fav INTEGER DEFAULT 0, played INTEGER DEFAULT 0, manual TEXT DEFAULT '{}', rank INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS byroot ON clips(root);
CREATE INDEX IF NOT EXISTS bypack ON clips(pack);
CREATE INDEX IF NOT EXISTS bycat ON clips(category);
CREATE INDEX IF NOT EXISTS bystate ON clips(state);
CREATE INDEX IF NOT EXISTS byrank ON clips(rank);
CREATE INDEX IF NOT EXISTS byfav ON clips(fav) WHERE fav=1;
CREATE INDEX IF NOT EXISTS byplay ON clips(played DESC) WHERE played>0;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
-- The first successful indexing of a pack owns its permanent mascot position.
-- It is deliberately not a foreign key: removing a folder must not recycle
-- its image or change the mascot of any other pack.
CREATE TABLE IF NOT EXISTS pack_default_order(ordinal INTEGER PRIMARY KEY AUTOINCREMENT, pack TEXT NOT NULL UNIQUE);
CREATE TRIGGER IF NOT EXISTS remember_default_pack_insert AFTER INSERT ON clips
WHEN NEW.pack IS NOT NULL AND NEW.pack<>'' AND NOT EXISTS(SELECT 1 FROM pack_default_order WHERE pack=NEW.pack)
BEGIN INSERT INTO pack_default_order(pack) VALUES(NEW.pack); END;
CREATE TRIGGER IF NOT EXISTS remember_default_pack_rename AFTER UPDATE OF pack ON clips
WHEN NEW.pack IS NOT NULL AND NEW.pack<>'' AND NOT EXISTS(SELECT 1 FROM pack_default_order WHERE pack=NEW.pack)
BEGIN INSERT INTO pack_default_order(pack) VALUES(NEW.pack); END;
''' + guidance.SCHEMA

def filemeta(r):
    d=dict(r); d['wave']=list(d['wave'] or b''); d['tags']=unpack(d['tags']);d['styles']=unpack(d['styles'])
    d.pop('search',None);d.pop('rank',None);d.pop('stamp',None)
    d['manual']=json.loads(d.get('manual') or '{}');return d

def inside(p,root):
    p,root=map(os.path.normcase,(p,root));return p==root or p.startswith(root.rstrip(os.sep)+os.sep)

_OFFLINE = '位置离线，索引已保留'
_EMPTY_RECONNECT = '设备离线后未找到音频，已保留原索引。请确认目录已挂载，再重新扫描。'
_INCOMPLETE_MOVE = '重新定位时部分文件不可用，已保留原索引。请检查文件后重新扫描。'
_MOVE_ADVICE = '。原索引未更改，请选择完整的原目录，或将新目录单独添加。'

class _ThreadDatabase:
    """Release SQLite while its owning executor thread is still alive."""
    def __init__(self,connection):self.connection=connection;self.token=object()
    def __del__(self):self.connection.close()


def _repair_explicit_shots(db):
    """Undo v2's bare-tempo loop promotion inside the caller's migration transaction."""
    # Only inspect candidates with a shot marker. The parser resolves conflicting
    # folder/file labels and distinguishes explicit shots from the default kind.
    rows = db.execute("""SELECT c.*, s.data FROM clips c JOIN signals s USING(id)
        WHERE c.state=1 AND c.kind='loop' AND c.bpm_source='name'
          AND (c.path LIKE '%shot%' OR instr(c.path,'单次') OR instr(c.path,'单发')
               OR instr(c.path,'ワンショット'))""").fetchall()
    repaired = 0
    for row in rows:
        values = filemeta(row)
        edits = values['manual']
        if 'kind' in edits or 'bpm' in edits:
            continue
        parsed, explicit = sonic._metadata(row['path'])
        if not explicit or parsed['kind'] != 'shot':
            continue
        # Keep valid tempo metadata, even on long one-shots. Do not re-infer
        # category, pitch, styles, or tags while repairing a type error.
        values.update(kind='shot', bpm=parsed['bpm'], bpm_source=parsed['bpm_source'])
        refine_tempo(db, row['path'], values)
        search = metadata(row['path'], values)[-1]
        db.execute("UPDATE clips SET kind='shot',bpm=?,bpm_source=?,search=? WHERE id=?",
                   (values['bpm'], values['bpm_source'], search, row['id']))
        guidance.store(db, row['id'], row['path'], row['pack'], values, edits, row['data'])
        repaired += 1
    return repaired

def _upgrade_evidence(db):
    """Upgrade the local index once. Do not reopen samples or replace manual labels."""
    ver = db.execute('PRAGMA user_version').fetchone()[0]
    if ver >= 3:
        return
    with db:
        db.execute('BEGIN IMMEDIATE')
        if ver < 1:
            db.execute('DROP VIEW IF EXISTS flexible')
            db.execute(guidance.FLEXIBLE_VIEW)
            rows=db.execute("""SELECT c.*,s.data FROM clips c JOIN signals s USING(id)
                   WHERE c.state=1 AND ((c.category='hat' AND c.name LIKE '%ohh%') OR
                   (c.category='kick' AND (c.name LIKE '%crowd%' OR c.name LIKE '%kicks%in%lead%')))""").fetchall()
            for row in rows:
                parsed=sonic.hints(row['path'])
                if parsed['category'] not in ('fx','vocal'):
                    continue
                values=filemeta(row)
                edits=values['manual']
                if 'category' in edits:
                    continue
                values['category']=parsed['category']
                values['tags']=edits.get('tags',parsed['tags'])
                fields=metadata(row['path'],values)
                db.execute('UPDATE clips SET category=?,tags=?,search=? WHERE id=?',
                           (fields[0],fields[4],fields[-1],row['id']))
                guidance.store(db,row['id'],row['path'],row['pack'],values,edits,row['data'])
            db.execute('PRAGMA user_version=1')
        if ver < 2:
            # v2: fix Ambient filename/folder overwriting pack style, rescue misclassified
            # 'other' / false-positive audio-inferred 'vocal' clips, and recover bare-tempo loops.
            vocal_re = re.compile(
                r'voc|vox|voice|choir|adlib|shout|spoken|speech|talk|whisper|acap|sing|lyric|'
                r'chant|crowd|laugh|scream|yell|beatbox|rap|人声|女声|男声|歌声|合唱|台词|对白|语音|口播|喊|ボーカル|ボイス', re.I)
            rows = db.execute("""SELECT c.*, s.data FROM clips c JOIN signals s USING(id)
                WHERE c.state=1 AND (
                    c.styles LIKE '%|Ambient|%'
                    OR c.category IN ('other', 'vocal', 'ambient')
                    OR (c.kind='shot' AND c.bpm IS NULL AND c.duration BETWEEN 1.5 AND 35)
                )""").fetchall()
            for row in rows:
                values = filemeta(row)
                edits = values['manual']
                parsed, explicit_kind = sonic._metadata(row['path'])
                changed = False
                # 1. Restore pack style dropped by Ambient filename/subfolder
                if 'styles' not in edits and parsed['styles'] and set(parsed['styles']) != set(values['styles']):
                    if 'Ambient' in values['styles'] or 'Ambient' in parsed['styles']:
                        values['styles'] = parsed['styles']
                        changed = True
                # 2. Rescue 'other' or false-positive 'vocal' clips
                if 'category' not in edits:
                    old_cat = values['category']
                    new_cat = parsed['category']
                    if old_cat == 'other' and new_cat != 'other':
                        values['category'] = new_cat
                        if 'tags' not in edits:
                            values['tags'] = list(dict.fromkeys([*parsed['tags'], *values['tags']]))[:8]
                        changed = True
                    elif old_cat == 'vocal' and new_cat != 'vocal' and not vocal_re.search(row['path']):
                        if new_cat != 'other' or sonic._NO_AUDIO_VOCAL.search(row['path']):
                            values['category'] = new_cat
                            if 'tags' not in edits:
                                kept = [t for t in values['tags'] if t != 'Vocal']
                                values['tags'] = list(dict.fromkeys([*parsed['tags'], *kept]))[:8]
                            changed = True
                    elif old_cat == 'ambient' and 'tags' not in edits and not values['tags'] and parsed['tags']:
                        values['tags'] = parsed['tags']
                        changed = True
                # 3. Recover missed loops whose bare filename tempo aligns to whole bars
                if (not explicit_kind and 'kind' not in edits and 'bpm' not in edits
                        and values['kind'] == 'shot' and not values['bpm'] and (values.get('duration') or 0) >= 1.5):
                    _, segs = sonic._path_segments(row['path'])
                    for seg in segs[:2]:
                        cand = seg[3][1]
                        if cand and 55 <= cand <= 210:
                            beats = values['duration'] * cand / 60
                            if beats >= 3.85 and abs(beats/4 - round(beats/4)) < .035:
                                values['bpm'] = cand
                                values['bpm_source'] = 'name'
                                values['kind'] = 'loop'
                                changed = True
                                break
                if changed:
                    fields = metadata(row['path'], values)
                    db.execute('''UPDATE clips SET category=?,kind=?,bpm=?,key=?,tags=?,styles=?,bpm_source=?,key_source=?,search=? WHERE id=?''',
                               (*fields, row['id']))
                    guidance.store(db, row['id'], row['path'], row['pack'], values, edits, row['data'])
            db.execute('PRAGMA user_version=2')
        if ver < 3:
            from classify_repair import repair_classifications
            repair_classifications(db, filemeta, metadata)
            _repair_explicit_shots(db)
            db.execute('PRAGMA user_version=3')

inspect_cancelled=ContextVar('inspect_cancelled',default=None)


class _Measurement(dict):
    """Shared only while a caller or a pending scan batch holds this result."""
    def __init__(self):
        super().__init__()
        self.ready=threading.Event()
        self.error=''


_CHANGED='采样已变动，请重新扫描后重试'


def _same_file(r):
    s=os.stat(r['path'])
    return stat.S_ISREG(s.st_mode) and (s.st_size,s.st_mtime_ns)==(r['size'],r['stamp'])


class Catalog:
    def __init__(self,folder,notify=lambda *_:None):
        self.dir=Path(folder).resolve();self.dir.mkdir(exist_ok=True,parents=True);self.file=self.dir/'library.db'
        self.notify=notify; self.local=threading.local();self.stop=threading.Event();self.pause=threading.Event();self.busy=threading.Lock();self.write=threading.RLock();self.scanning=False;self.working=False;self.task='';self.generation=0
        self._analysis_lock=threading.Lock();self._measurements=WeakValueDictionary()
        self.db.execute('PRAGMA journal_mode=WAL');self.db.executescript(SQL)
        _upgrade_evidence(self.db)
        # Upgrade an old catalogue in original clip insertion order. New
        # imports are registered atomically by the triggers above.
        if not self.db.execute('SELECT 1 FROM pack_default_order LIMIT 1').fetchone():
            with self.db:
                self.db.execute('''INSERT INTO pack_default_order(pack)
                SELECT c.pack FROM clips c
                WHERE c.pack IS NOT NULL AND c.pack<>'' AND
                NOT EXISTS(SELECT 1 FROM pack_default_order p WHERE p.pack=c.pack)
                GROUP BY c.pack ORDER BY min(c.id)''')
        # Re-analyse pre-feature catalogues only. A missing measurement is
        # represented by a signals row with NULL data and is not retried.
        with self.db:
            self.db.execute('UPDATE clips SET state=0 WHERE state=1 AND id NOT IN (SELECT id FROM signals)')
        self.stats_cache=None
        self._part_cache={}
        self._nature_cache={}
        self._ranked_ids=lru_cache(maxsize=12)(self._load_ranked_ids)
        self._part_locks={part:threading.Lock() for part in parts.PARTS}
    @property
    def db(self):
        if not hasattr(self.local,'db'):
            con=sqlite3.connect(self.file,timeout=25);con.row_factory=sqlite3.Row
            con.executescript('PRAGMA synchronous=NORMAL; PRAGMA cache_size=-16000; PRAGMA mmap_size=400000000; PRAGMA temp_store=MEMORY;')
            self.local.db=_ThreadDatabase(con)
        return self.local.db.connection
    def close_current(self):
        if hasattr(self.local,'db'):del self.local.db
    def roots(self):return [dict(r) for r in self.db.execute('SELECT * FROM roots ORDER BY id')]
    def count(self):return self.db.execute('SELECT COUNT(*) FROM clips').fetchone()[0]
    def pending(self):return self.db.execute('SELECT COUNT(*) FROM clips WHERE state=0').fetchone()[0]
    def progress(self,**kw):self.notify(dict(event='progress',scanning=self.scanning,working=self.working,paused=self.pause.is_set(),task=self.task,**kw))
    def invalidate(self):
        self.generation+=1;self.stats_cache=None;self._part_cache={};self._nature_cache={}
        # An older read still finishing can only fill the discarded cache.
        self._ranked_ids=lru_cache(maxsize=12)(self._load_ranked_ids)
    def scan(self,roots,force=False):
        if not self.busy.acquire(False):raise ValueError('正在扫描其他文件夹，请在本次完成后重试')
        try:return self._scan(roots,force)
        finally:self.busy.release()
    def _scan(self,roots,force=False,relocating=False):
        # The caller holds busy through both relocation and its follow-up scan.
        self.scanning=True; self.task='读取目录'; self.progress();summary=[]
        try:
            for raw in roots:
                if self.stop.is_set():break
                p=os.path.abspath(raw);rr=self.roots();root=next((r for r in rr if os.path.normcase(r['path'])==os.path.normcase(p)),None)
                if not os.path.isdir(p):
                    if root:
                        with self.write,self.db:self.db.execute('UPDATE roots SET warning=? WHERE id=?',(_OFFLINE,root['id']))
                    summary.append('找不到目录，已跳过 '+p);continue
                if not root:
                    overlapped=next((r for r in rr if inside(p,r['path']) or inside(r['path'],p)),None)
                    if overlapped:
                        summary.append('已与现有目录重叠，跳过 '+p);continue
                    with self.write,self.db:self.db.execute('INSERT INTO roots(path) VALUES (?)',(p,))
                    root=self.db.execute('SELECT * FROM roots WHERE path=?',(p,)).fetchone()
                rid=root['id'];self.task=os.path.basename(p) or p
                old={}
                for r in self.db.execute('SELECT id,path,size,stamp,state FROM clips WHERE root=?',(rid,)):
                    if self.stop.is_set():break
                    old[os.path.normcase(r['path'])]=r
                if self.stop.is_set():break
                batch=[];errors=[];seen=0;added=int(time.time());last=time.monotonic()
                def flush():
                    nonlocal last
                    if batch:
                        with self.write,self.db:
                            # Read edits under the write lock, including any made as we walked the directory.
                            ids=[item[0] for item in batch if item[0] is not None]
                            edits={}
                            if ids:
                                sql="SELECT id,manual FROM clips WHERE manual<>'{}' AND id IN ("+','.join('?'*len(ids))+')'
                                edits={r['id']:json.loads(r['manual']) for r in self.db.execute(sql,ids)}
                            inserts=[];updates=[]
                            for cid,path,name,pack,size,stamp,m,retry in batch:
                                if cid in edits:m.update(edits[cid])
                                row=(path,name,pack,size,stamp,*metadata(path,m))
                                if cid is None:inserts.append((rid,*row,added,random.randint(0,2**31-1)))
                                else:updates.append((*row,cid,retry))
                            self.db.executemany('''INSERT INTO clips(root,path,name,pack,size,stamp,category,kind,bpm,key,tags,styles,bpm_source,key_source,search,added,rank) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',inserts)
                            # A successful inspect may have repaired an unchanged error while
                            # this batch was pending. Only retry if it is still in error.
                            self.db.executemany('''UPDATE clips SET path=?,name=?,pack=?,size=?,stamp=?,category=?,kind=?,bpm=?,key=?,tags=?,styles=?,bpm_source=?,key_source=?,search=?,duration=NULL,rate=NULL,channels=NULL,wave=NULL,state=0,error='' WHERE id=? AND (NOT ? OR state=-1)''',updates)
                        batch.clear();self.invalidate()
                    if time.monotonic()-last>.7:
                        self.progress(seen=seen);last=time.monotonic()
                for d,ds,fs in os.walk(p,onerror=errors.append):
                    if self.stop.is_set():break
                    ds[:]=sorted([n for n in ds if not n.startswith(('.','$')) and n not in ('System Volume Information', '__MACOSX') and not os.path.isjunction(os.path.join(d,n)) and not inside(os.path.join(d,n),str(self.dir))],key=lambda n:(0 if n in ('采样包','Samples') else 1,n.lower()))
                    for name in sorted(fs):
                        if self.stop.is_set():break
                        if not valid(name) or name.startswith('._'):continue
                        fn=os.path.join(d,name)
                        try:
                            st=os.stat(fn);seen+=1
                            prev=old.pop(os.path.normcase(fn),None)
                            unchanged=not force and prev is not None and (fn,st.st_size,st.st_mtime_ns)==prev[1:4]
                            if unchanged and prev['state']!=-1:continue
                            m=sonic.hints(fn);pack=pack_name(fn,p)
                            batch.append((prev['id'] if prev else None,fn,os.path.splitext(name)[0],pack,st.st_size,st.st_mtime_ns,m,unchanged))
                        except (ValueError,OSError,OverflowError) as err:errors.append(err)
                        if len(batch)>=350:flush()
                    if self.stop.is_set():break
                    if time.monotonic()-last>1:flush()
                flush()
                if self.stop.is_set():break
                with self.write,self.db:
                    if not os.path.isdir(p):
                        warn=_OFFLINE
                    elif not seen and old and root['warning'] in (_OFFLINE,_EMPTY_RECONNECT):
                        # A disconnected device may temporarily expose a vacant mount point.
                        warn=_EMPTY_RECONNECT
                    elif old and (relocating or root['warning']==_INCOMPLETE_MOVE):
                        warn=_INCOMPLETE_MOVE
                    elif errors:
                        warn=f'{len(errors)} 处无法访问，保留旧记录'
                    elif old:
                        # Even an online folder can be a vacant mount point. Read saved
                        # tracks and annotations under the lock, after the directory walk.
                        tracks={os.path.normcase(path) for path in self._saved_track_paths()}
                        deleted=self.db.executemany(
                            "DELETE FROM clips WHERE id=? AND path=? AND fav=0 AND manual='{}'",
                            ((r['id'],r['path']) for key,r in old.items() if key not in tracks))
                        kept=len(old)-deleted.rowcount
                        warn=(f'{kept:,} 条采样缺失，已保留相关收藏、修改和工作台记录。请补齐文件后更新，或用「重新定位文件夹」。' if kept else '')
                    else:
                        warn=''
                    self.db.execute('UPDATE roots SET scanned=?,warning=? WHERE id=?',(int(time.time()),warn,rid))
                summary.append(f'{self.task} · {seen:,} 条'+(' · '+warn if warn else ''))
            return summary
        finally:
            self.invalidate();self.scanning=False;self.task='';self.progress(finished=True)
    def analyze_one(self,r,*,queued_generation=None):
        key=r['id'],r['path'],r['stamp'],r['size']
        with self._analysis_lock:
            # A scan, removal or foreground inspect can invalidate queued rows.
            # Flush completed work and select the remaining rows again, without
            # opening a database on each decoder thread or delaying the listener.
            if queued_generation is not None and (self.stop.is_set() or self.pause.is_set() or self.generation!=queued_generation):
                return None
            result=self._measurements.get(key)
            owner=result is None
            if owner:result=self._measurements[key]=_Measurement()
        if owner:
            try:
                result.update(sonic.analyze(r['path'],with_character=True))
                if not _same_file(r):result.error=_CHANGED
            except Exception as e:result.error=explain_failure(r['path'],e)
            finally:result.ready.set()
        else:
            cancelled=inspect_cancelled.get()
            while not result.ready.wait(.025):
                if cancelled is not None and cancelled.is_set():return r,None,''
        return r,None if result.error else result,result.error
    def apply(self,rows):
        with self.write,self.db:
            before=self.db.total_changes
            for r,m,err in rows:
                # Relocation and case-only renames can retain both stamp and size.
                identity=(r['id'],r['path'],r['stamp'],r['size'])
                match='id=? AND path COLLATE BINARY=? AND stamp=? AND size=?'
                if err:
                    self.db.execute('UPDATE clips SET state=-1,error=? WHERE '+match+' AND state<>1 AND (state<>-1 OR error IS NOT ?)',(err,*identity,err));continue
                cur=self.db.execute('SELECT manual,pack FROM clips WHERE '+match+' AND state<>1',identity).fetchone()
                if not cur:continue
                m=dict(m)
                refine_tempo(self.db,r['path'],m)
                manual=json.loads(cur[0]);m.update(manual)
                self.db.execute('''UPDATE clips SET category=?,kind=?,bpm=?,key=?,tags=?,styles=?,bpm_source=?,key_source=?,search=?,duration=?,rate=?,channels=?,wave=?,state=1,error='' WHERE '''+match,(*metadata(r['path'],m),m['duration'],m['rate'],m['channels'],bytes(m['wave']),*identity))
                guidance.store(self.db,r['id'],r['path'],cur[1],m,manual,m.get('character'))
        if self.db.total_changes!=before:self.invalidate()
    def analyze_all(self,workers=4):
        self.working=True;start=time.monotonic();last=0;done=0
        try:
            if not self.pending():return
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                while not self.stop.is_set():
                    if self.pause.is_set():self.stop.wait(.3);continue
                    generation=self.generation
                    rows=self.db.execute('SELECT id,path,stamp,size FROM clips WHERE state=0 LIMIT 144').fetchall()
                    if not rows:break
                    results=pool.map(lambda r:self.analyze_one(r,queued_generation=generation),rows)
                    completed=[r for r in results if r is not None]
                    if not completed:continue
                    self.apply(completed);done+=len(completed)
                    del completed
                    now=time.monotonic()
                    if now-last>.85:
                        last=now;self.progress(done=done,total=done+self.pending(),perSec=round(done/max(1,now-start)))
        finally:
            self.working=False;self.progress(analyzed=True)
    def stats(self):
        cached=self.stats_cache;generation=self.generation
        if cached and cached[2]==generation and time.monotonic()-cached[0]<4:
            return dict(cached[1],working=self.working,scanning=self.scanning,paused=self.pause.is_set())
        db=self.db; roots=self.roots()
        for r in roots:
            r['online']=os.path.isdir(r['path']);r['count']=db.execute('SELECT count(*) FROM clips WHERE root=?',(r['id'],)).fetchone()[0]
        def grouped(field,split=False):
            counts=Counter()
            for s,n in db.execute('SELECT '+field+',count(*) FROM clips GROUP BY '+field):
                for k in (unpack(s) if split else [s]):counts[k]+=n
            return dict(counts.most_common())
        groups=grouped('state');out=dict(roots=roots,total=sum(groups.values()),pending=groups.get(0,0),errors=groups.get(-1,0),ok=groups.get(1,0),fav=db.execute('SELECT count(*) FROM clips WHERE fav=1').fetchone()[0],categories=grouped('category'),styles=grouped('styles',True),tags=grouped('tags',True),packs=grouped('pack'),working=self.working,scanning=self.scanning,paused=self.pause.is_set(),directory=str(self.dir))
        out['genres']=list(out['styles'])  # Only labels present in this user's library.
        out['flex']=db.execute("SELECT count(*) FROM flexible").fetchone()[0]
        out['packDefaultSlots']={pack:ordinal-1 for pack,ordinal in db.execute(
            'SELECT pack,ordinal FROM pack_default_order ORDER BY ordinal') if pack in out['packs']}
        # Count only existing classifier/edited style labels; no guessed genre.
        styles_by_pack={}
        for pack,labels,count in db.execute('SELECT pack,styles,count(*) FROM clips GROUP BY pack,styles'):
            labels=unpack(labels)
            if labels:
                histogram=styles_by_pack.setdefault(pack,Counter())
                histogram.update({label:count for label in labels})
        out['packStyles']={pack:[style for style,_ in sorted(histogram.items(),
            key=lambda entry:(-entry[1],entry[0].casefold(),entry[0]))]
            for pack,histogram in styles_by_pack.items()}
        self.stats_cache=(time.monotonic(),out,generation);return out
    def _part_ids(self,part,kind):
        # Reuse the exact matches across pages and keyword changes. Replacing
        # the cache on edits keeps in-flight queries from repopulating it.
        key=(part,kind if kind in ('shot','loop') else '')
        def load():
            where,args=parts.part_sql(part)
            if key[1]:where+=' AND s.kind=?';args.append(key[1])
            # Start with sig_type, not the much larger set of ready clips.
            rows=self.db.execute('''SELECT c.id,c.name,c.path,c.tags,s.data,s.role,s.category,s.kind
                FROM signals s CROSS JOIN clips c USING(id)
                WHERE c.state=1 AND c.category=s.category AND c.kind=s.kind AND '''+where,args)
            return [r['id'] for r in rows if parts.match_part(r,part)]
        lock=self._part_locks[part]
        while not lock.acquire(timeout=.025):_check_query()
        try:
            _check_query()
            return _matching_ids(self,self._part_cache,key,load)
        finally:lock.release()
    def _load_ranked_ids(self,where,args,kind_only,_serial):
        result=self._scan_ranked_ids(where,args,kind_only)
        _check_query()  # never let an interrupted scan populate the LRU
        return result
    def _scan_ranked_ids(self,where,args,kind_only):
        # Count and collect narrow label matches in one scan. Bound both the
        # temporary list and the retained data (12 x 4999 signed 64-bit IDs).
        if kind_only:
            return self.db.execute('SELECT COUNT(*) FROM clips'+where,args).fetchone()[0],None
        # Keep a bounded prefix in rowid order. For a wide result, count the
        # remaining range in the same SQLite snapshot and return one summary
        # row (a real INTEGER PRIMARY KEY cannot be NULL).
        rows=self.db.execute('''WITH matched AS NOT MATERIALIZED (SELECT rank,id FROM clips'''+where+'''),
            head AS MATERIALIZED (SELECT rank,id FROM matched ORDER BY id LIMIT 5000)
            SELECT rank,id FROM head WHERE (SELECT count(*) FROM head)<5000
            UNION ALL SELECT 5000+(SELECT count(*) FROM matched WHERE id>(SELECT max(id) FROM head)),NULL
            WHERE (SELECT count(*) FROM head)=5000''',args)
        rows.row_factory=None
        pairs=rows.fetchall()
        if pairs and pairs[0][1] is None:return pairs[0][0],None
        # SQLite handles NULL and mixed-type ranks in older catalogues.
        if any(not isinstance(rank,int) for rank,_ in pairs):return len(pairs),None
        pairs.sort()
        return len(pairs),array('q',(i for _,i in pairs))
    def _category_count(self,predicate,args,visible):
        # Count via the category index and subtract the much smaller set of
        # hidden rows via the state index. Legacy indexes are optional.
        indexes={row[1] for row in self.db.execute("PRAGMA index_list('clips')") if not row[4]}
        if not {'bycat','bystate','byrank'}<=indexes:return None
        counts=['SELECT COUNT(*) FROM clips WHERE '+predicate]
        if visible:
            counts.extend('SELECT COUNT(*) FROM clips WHERE '+state+' AND ('+predicate+') IS TRUE'
                          for state in ('state<0','state IS NULL'))
        return self.db.execute('SELECT ('+')-('.join(counts)+')',args*len(counts)).fetchone()[0]
    def query(self,q,cancelled=None):
        if cancelled is None:return self._query(q)
        if cancelled.is_set():return {'cancelled':True}
        # The catalog owns one connection per worker. Keep the handler local
        # to this request so a reused worker can run writes or unrelated reads.
        db=self.db
        db.set_progress_handler(cancelled.is_set,1024)
        token=_query_cancelled.set(cancelled)
        try:
            result=self._query(q)
            _check_query()
            return result
        except _QueryCancelled:return {'cancelled':True}
        except sqlite3.OperationalError as exc:
            if getattr(exc,'sqlite_errorcode',None)!=sqlite3.SQLITE_INTERRUPT or not cancelled.is_set():raise
            return {'cancelled':True}
        finally:
            _query_cancelled.reset(token)
            db.set_progress_handler(None,0)
    def _query(self,q):
        terms=[];args=[]
        def add(sql,*v):terms.append(sql);args.extend(v)
        for k in ['root','category','pack','kind','key']:
            if q.get(k):add(k+'=?',q[k])
        pack_text=None if q.get('pack') else q.get('packText')
        if pack_text is not None and not isinstance(pack_text,str):
            raise ValueError('packText 必须是字符串')
        if pack_text and (needle:=pack_text.strip().casefold()):
            # Fold each distinct pack once. Keep punctuation literal and use
            # the pack index even when the matches exceed SQLite's bind limit.
            packs=self.db.execute('SELECT DISTINCT pack FROM clips WHERE pack IS NOT NULL')
            matches=[name for (name,) in packs if needle in name.casefold()]
            add('pack IN (SELECT value FROM json_each(?))',json.dumps(matches,ensure_ascii=False))
        categories=q.get('categories',[])
        if not isinstance(categories,list) or any(not isinstance(c,str) or c not in CATS for c in categories):
            raise ValueError('categories 必须是有效的采样分类数组')
        if categories:
            categories=list(dict.fromkeys(categories))
            add('category IN ('+','.join('?'*len(categories))+')',*categories)
        part=parts.normalize_part(q.get('part'))
        if part:
            # A popular part can exceed SQLite's bound-parameter limit.
            add('id IN (SELECT value FROM json_each(?))',self._part_ids(part,q.get('kind')))
        if q.get('key'):add("coalesce(key_source,'')<>'offset'")
        if q.get('view')=='fav':add('fav=1')
        if q.get('view')=='recent':add('played>0')
        if q.get('view')=='errors':add('state=-1')
        elif q.get('hideErrors'):add('state>=0')
        for k,field in [('style','styles'),('tag','tags')]:
            if q.get(k):add('instr('+field+',?)>0','|'+q[k]+'|')
        for field,sql in [('lo','bpm>='),('hi','bpm<='),('min','duration>='),('max','duration<=')]:
            if q.get(field) not in ('',None):add(sql+'?',float(q[field]))
        if q.get('ext'):add('lower(path) LIKE ?','%.'+q['ext'].lower())
        if q.get('channels'):add('channels=?',int(q['channels']))
        text=q.get('text','').strip()[:240]
        flex=re.compile(r'(?<!\S)(?:万金油|跨风格通用|通用单发)(?!\S)')
        if q.get('flex') or flex.search(text):
            add("state=1 AND id IN (SELECT id FROM flexible)")
            text=flex.sub(' ',text).strip()
        parsed,paired=_parse_search(text)
        predicates=list(_search_conditions(parsed,self,q.get('pack')))
        if predicates:
            sql=' AND '.join(clause for clause,_ in predicates)
            values=[v for _,params in predicates for v in params]
            # A pasted filename may contain filter words or a tempo different
            # from the edited metadata. Keep it subject to all sidebar filters.
            # A joined style query requires both styles, even for a matching stem.
            plain=not paired and not re.search(r'(?:^|\s)-\S|["“”]',text)
            if plain and valid(text) and len(predicates)>1:
                sql='('+sql+' OR instr(search,?)=1)'
                values.append(norm(text)+' ')
            elif plain and not any(term[1] in ('nature','epiano') for term in parsed) and (len(predicates)>1 or norm(text) in _SEARCH_WORDS):
                sql='('+sql+' OR name=? COLLATE NOCASE)';values.append(text)
            add(sql,*values)
        order={'rank':'rank','name':'name COLLATE NOCASE,id','bpm':'bpm IS NULL,bpm,id','duration':'duration IS NULL,duration,id','latest':'added DESC,id DESC','played':'played DESC','bpmDesc':'bpm DESC,id','durationDesc':'duration DESC,id','nameDesc':'name COLLATE NOCASE DESC,id'}.get(q.get('sort'),'rank')
        if q.get('view')=='recent' and q.get('sort')=='rank':order='played DESC'
        offset=max(0,int(q.get('offset',0)));limit=max(1,min(150,int(q.get('limit',64))))
        if q.get('shuffle') and order=='rank':order='(rank * '+str(max(1,min(int(q['shuffle']),1000000)))+') % 2147483647,id'
        where=' WHERE '+' AND '.join(terms) if terms else ''
        # Favorites can be changed from the player while viewing any page.
        count_page=not offset or q.get('view')=='fav' or q.get('includeTotal')
        count=ids=None
        visible=['state>=0'] if q.get('hideErrors') else []
        rank_only=order=='rank' and q.get('view') not in ('fav','recent','errors')
        only_kind=terms==['kind=?',*visible]
        text_only=(parsed and terms[:-1] in (visible,['kind=?',*visible]) and
                   all(term[1] not in ('nature','epiano','phrase') for term in parsed))
        if (rank_only and (q.get('category') or categories) and terms[1:]==visible
                and (count_page or offset+limit<=1024)):
            count=self._category_count(terms[0],args,visible)
            # For broad categories, stop at the first page of ranked matches.
            # For a deep page prefer sorting the smaller category index scan.
            if count is not None and count>=8192 and offset+limit<=min(1024,count//128):
                # IS TRUE lets SQLite use byrank without requiring that index.
                where=' WHERE ('+' AND '.join(terms)+') IS TRUE'
        elif (rank_only and (only_kind or text_only) and (count_page or offset<1600)
                and offset<(1<<63) and not self.db.in_transaction and len(args)<=64
                and all(isinstance(v,(float,str)) for v in args)
                and sum(len(v) for v in args if isinstance(v,str))<=3072):
            # Skip large parameter sets, temporary snapshots and cold deep jumps.
            count,ranked=self._ranked_ids(where,tuple(args),only_kind,_query_stamp(self))
            if offset>=count:
                ids=[]
            elif ranked is not None:
                ids=ranked[offset:offset+limit].tolist()
            elif offset+limit>min(1600,count//8) and (count<8192 or count*2<self.count()):
                order='+rank'
        if count_page and count is None:
            count=self.db.execute('SELECT COUNT(*) FROM clips'+where,args).fetchone()[0]
        total=count if count_page else None
        if total==0:return dict(total=0,offset=offset,items=[])
        if ids is None:
            # +rank discourages a long index walk for sparse filters. It must
            # leave the same tie order as the rank index on every page.
            if (order=='rank' and terms and terms!=['state>=0'] and (count or 0)<5000
                    and not (q.get('category') or categories or q.get('root') or q.get('pack'))):
                order='+rank'
            if order in ('rank','+rank'):order+=',id'
            if (not terms and offset>=8192 and q.get('sort') in ('name','nameDesc','duration','durationDesc')
                    and 3*offset>=2*(count if count is not None else self.count())):
                # For a late unfiltered page keep the shorter tail in the sorter.
                # Recheck bounds in this statement in case another writer committed.
                reverse=','.join(v[:-5] if v.endswith(' DESC') else v+' DESC' for v in order.split(','))
                sql='''SELECT id FROM clips ORDER BY '''+reverse+'''
                    LIMIT max(0,min(?,(SELECT count(*) FROM clips)-?))
                    OFFSET max(0,(SELECT count(*) FROM clips)-?-?)'''
                ids=[r[0] for r in self.db.execute(sql,(limit,offset,offset,limit))][::-1]
            else:
                sql='SELECT id FROM clips'+where+' ORDER BY '+order+' LIMIT ? OFFSET ?'
                ids=[r[0] for r in self.db.execute(sql,(*args,limit,offset))]
        result={r['id']:filemeta(r) for r in self.db.execute('SELECT * FROM clips WHERE id IN ('+','.join('?'*len(ids))+')',ids)}
        return dict(total=total,offset=offset,items=[result[i] for i in ids if i in result])
    def get(self,id):
        r=self.db.execute('SELECT * FROM clips WHERE id=?',(id,)).fetchone()
        if r is None:raise ValueError('采样不在当前索引中，请刷新列表')
        return r
    def inspect(self,id):
        r=self.get(id)
        if r['state']!=1:
            try:current=_same_file(r)
            except OSError:raise ValueError('找不到采样，请检查磁盘或重新定位文件夹') from None
            if not current:raise ValueError(_CHANGED)
            result=self.analyze_one(r)
            cancelled=inspect_cancelled.get()
            if cancelled is not None and cancelled.is_set():return {'cancelled':True}
            if result[2]==_CHANGED:raise ValueError(_CHANGED)
            self.apply([result]);latest=self.get(id)
            if latest['state']==0 or any(r[k]!=latest[k] for k in ('path','stamp','size')):
                raise ValueError(_CHANGED)
            r=latest
        out=filemeta(r)
        row=self.db.execute('SELECT data,role,flex,source,mode FROM signals WHERE id=?',(id,)).fetchone()
        if row:
            conflict=bool(row[2] and not self.db.execute('SELECT 1 FROM flexible WHERE id=?',(id,)).fetchone())
            out.update(measure=guidance.details(row[0]),role=row[1],flex='' if conflict else row[2],
                       style_source=row[3],key_mode=bool(row[4]),duplicate_conflict=conflict)
        return out
    def edit(self,id,changes):
        with self.write,self.db:
            r=self.get(id);values=filemeta(r);manual=values['manual']
            if changes.get('reset'):
                self.db.execute("UPDATE clips SET manual='{}',state=0,error='',category=?,kind=?,bpm=?,key=?,tags=?,styles=?,bpm_source=?,key_source=?,search=? WHERE id=?",(*metadata(r['path'],sonic.hints(r['path'])),id))
            else:
                for field,v in changes.items():
                    if field in ('tags','styles'):
                        items=re.split('[,，、|]',v) if isinstance(v,str) else (v or [])
                        clean=(str(t).replace('|','').strip()[:60] for t in items)
                        manual[field]=list(dict.fromkeys(t for t in clean if t))[:30]
                    if field=='category' and v in CATS:manual[field]=v
                    if field=='kind' and v in ('loop','shot'):manual[field]=v
                    if field=='usage':
                        if v in ('special','flex'):manual[field]=v
                        else:manual.pop(field,None)
                    if field=='bpm':
                        try:bpm=None if v is None or v=='' else float(v)
                        except (TypeError,ValueError,OverflowError):raise ValueError('BPM 需要在 20 至 400 之间') from None
                        if bpm is not None and not (20<=bpm<=400):raise ValueError('BPM 需要在 20 至 400 之间')
                        manual['bpm']=bpm;manual['bpm_source']='user'
                    if field=='key':manual['key']=v or None;manual['key_source']='user'
                values.update(manual)
                self.db.execute('UPDATE clips SET manual=?,category=?,kind=?,bpm=?,key=?,tags=?,styles=?,bpm_source=?,key_source=?,search=? WHERE id=?',(json.dumps(manual,ensure_ascii=False),*metadata(r['path'],values),id))
                old=self.db.execute('SELECT data FROM signals WHERE id=?',(id,)).fetchone()
                if old:guidance.store(self.db,id,r['path'],r['pack'],values,manual,old[0])
        self.invalidate()
        # Editing tags is an index-only operation, even when the drive is offline.
        if (os.path.isfile(r['path']) if changes.get('reset') else r['state']==1):return self.inspect(id)
        return filemeta(self.get(id))
    def remove(self,id):
        if not self.busy.acquire(False):raise ValueError('扫描期间无法移除目录')
        try:
            with self.write,self.db:
                self.db.execute('DELETE FROM clips WHERE root=?',(id,));self.db.execute('DELETE FROM roots WHERE id=?',(id,))
            self.invalidate()
        finally:self.busy.release()
    @staticmethod
    def _tracks(mix):
        tracks=mix.get('list') if isinstance(mix,dict) else None
        return [t for t in tracks if isinstance(t,dict) and isinstance(t.get('path'),str)] if isinstance(tracks,list) else []
    def _saved_mix(self):
        row=self.db.execute("SELECT v FROM settings WHERE k='mix'").fetchone()
        return json.loads(row[0]) if row else None
    def _saved_track_paths(self):
        mix=self._saved_mix();self.sync_mix_paths(mix)
        return [os.path.normpath(t['path']) for t in self._tracks(mix)]
    def sync_mix_paths(self,mix,src=None,dst=None,*,saving=False):
        """Resolve stale saves and older workspaces by stable clip ID. During a
        move also update unindexed files dragged directly from the old tree."""
        changed=False;prior=None
        for t in self._tracks(mix):
            p=t['path'];cid=t.get('id')
            row=None
            if type(cid) is int and 0<cid<2**63:
                row=self.db.execute('SELECT c.path,c.pack,c.key,c.key_source,s.mode FROM clips c '
                                    'LEFT JOIN signals s ON s.id=c.id WHERE c.id=?',(cid,)).fetchone()
            if row:
                new,pack,key,key_source,mode=row
                # Refresh the source key after edits or re-analysis. Keep per-track
                # transposition and tempo overrides intact, including older sessions.
                for field,value in (('key',key),('key_source',key_source),('key_mode',bool(mode))):
                    if t.get(field)!=value:t[field]=value;changed=True
            elif src is not None and inside(os.path.normpath(p),src):
                new=os.path.join(dst,os.path.relpath(p,src));pack=pack_name(new,dst)
            elif saving and isinstance(t.get('uid'),str):
                # A direct drop has no clip ID. Its UID stays fixed through
                # edits while a folder move can already have committed.
                if prior is None:prior={v['uid']:v for v in self._tracks(self._saved_mix()) if isinstance(v.get('uid'),str)}
                old=prior.get(t['uid'])
                if not old:continue
                new=old['path'];pack=old.get('pack')
            else:continue
            if p!=new:t['path']=new;changed=True
            if pack and 'pack' in t and t['pack']!=pack:t['pack']=pack;changed=True
        return changed
    def _check_move_paths(self,id,moved):
        """Verify the entire old tree before changing any root or clip paths."""
        for path,size in self.db.execute('SELECT path,size FROM clips WHERE root=?',(id,)):
            if self.stop.is_set():raise ValueError('已取消重新定位，原索引未更改')
            try:info=os.stat(moved(path))
            except (OSError,ValueError):
                raise ValueError('目标目录缺少文件或无法访问 '+os.path.basename(path)+_MOVE_ADVICE) from None
            if not stat.S_ISREG(info.st_mode) or info.st_size!=size:
                raise ValueError('目标文件类型或大小不匹配 '+os.path.basename(path)+_MOVE_ADVICE)
    def _check_move_audio(self,id,moved):
        # Equal-length audio can have the same filename and byte count. Reuse
        # cached audio information for favorites, edits and saved tracks.
        paths=self._saved_track_paths()
        tracked=' OR path IN ('+','.join('?'*len(paths))+')' if paths else ''
        rows=self.db.execute("SELECT path,duration,rate,channels,wave FROM clips "
            "WHERE root=? AND (fav=1 OR manual<>'{}'"+tracked+") AND wave IS NOT NULL",(id,*paths))
        for path,duration,rate,channels,wave in rows:
            if self.stop.is_set():raise ValueError('已取消重新定位，原索引未更改')
            try:seconds,hz,ch,peaks,_=sonic._decode(moved(path))
            except (OSError,RuntimeError,ValueError,OverflowError):
                raise ValueError('无法核对已收藏、编辑或加入工作台的音频 '+os.path.basename(path)+_MOVE_ADVICE) from None
            if (seconds,hz,ch,bytes(peaks))!=(duration,rate,channels,wave):
                raise ValueError('已收藏、编辑或加入工作台的音频与原记录不匹配 '+os.path.basename(path)+_MOVE_ADVICE)
    def relocate(self,id,path):
        if not os.path.isdir(path):raise ValueError('目标文件夹不可用')
        if not self.busy.acquire(False):raise ValueError('扫描期间无法重新定位')
        try:
            root=next((r for r in self.roots() if r['id']==id),None)
            if not root:raise ValueError('目录不在当前索引中，请刷新列表')
            src=root['path'];dst=os.path.abspath(path)
            if any((inside(r['path'],dst) or inside(dst,r['path'])) for r in self.roots() if r['id']!=id):raise ValueError('目标位置与其他目录重叠')
            def moved(p):return os.path.join(dst,os.path.relpath(p,src))
            self._check_move_paths(id,moved)
            def transformed():
                rows=self.db.execute('SELECT id,path,category,kind,bpm,key,tags,styles FROM clips WHERE root=? ORDER BY id',(id,))
                for row in rows:
                    if self.stop.is_set():raise ValueError('已取消重新定位，原索引未更改')
                    new=moved(row['path']);m=dict(row)
                    m.update(tags=unpack(m['tags']),styles=unpack(m['styles']))
                    yield new,pack_name(new,dst),metadata(new,m)[-1],row['id']
            with self.write,self.db:
                # Include edits made during the filesystem pass. Keep annotated
                # clips stable between the audio check and the path update.
                self._check_move_audio(id,moved)
                self.db.executemany("UPDATE clips SET path=?,pack=?,search=?,state=0,error='' WHERE id=?",transformed())
                if self.stop.is_set():raise ValueError('已取消重新定位，原索引未更改')
                self.db.execute("UPDATE roots SET path=?,warning='' WHERE id=?",(dst,id))
                # Commit the workspace alongside the catalogue. Closing the
                # window during the follow-up scan must not leave split paths.
                mix=self._saved_mix()
                if self.sync_mix_paths(mix,src,dst):
                    self.db.execute("UPDATE settings SET v=? WHERE k='mix'",(json.dumps(mix,ensure_ascii=False),))
            self.invalidate()
            try:
                return self._scan([dst],relocating=True)
            except Exception as error:
                # The relocated root, clips and persisted workbench paths
                # were already committed atomically above. A follow-up scan
                # failure must not be mistaken for a failed relocation.
                reason=storage_full_message(error,self.dir) or (str(error) or '后续读取失败')
                return [f'重新定位已完成，后续扫描未完成：{reason[:300]}。请解决问题后使用「更新此文件夹」继续扫描。']
        finally:self.busy.release()
