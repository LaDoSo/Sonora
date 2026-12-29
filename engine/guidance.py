"""Arrangement evidence derived from labelled sources and measured audio.

A source label is not a musical guarantee. Never promote a short recording to
another genre. Keep the independent 'flex' flag separate from its source.
"""
import unicodedata
import os
import re
from character import shape
import sonic

SCHEMA = '''
CREATE TABLE IF NOT EXISTS signals (
 id INTEGER PRIMARY KEY, data BLOB, role TEXT NOT NULL, flex TEXT NOT NULL,
 source TEXT NOT NULL, mode INTEGER NOT NULL, ident INTEGER NOT NULL,
 category TEXT NOT NULL, kind TEXT NOT NULL, tempo REAL, note TEXT, seconds REAL);
CREATE INDEX IF NOT EXISTS sig_type ON signals(category,kind,role,tempo);
CREATE INDEX IF NOT EXISTS sig_flex ON signals(category) WHERE flex<>'';
CREATE INDEX IF NOT EXISTS sig_peers ON signals(ident) WHERE flex='';
-- A renamed copy can hide an explicit pitch or an open hi-hat. Verify the
-- measurements and waveform together, not a short hash or basename alone.
-- This is only negative evidence. Never copy a key or style from a peer, and
-- always let the musician mark an individual sound as portable.
'''
FLEXIBLE_VIEW = '''CREATE VIEW IF NOT EXISTS flexible AS
 SELECT s.* FROM signals s WHERE s.flex<>'' AND (s.flex='user' OR NOT EXISTS(
   SELECT 1 FROM signals peer JOIN clips p ON p.id=peer.id JOIN clips c ON c.id=s.id
   WHERE peer.flex='' AND peer.ident=s.ident AND peer.category=s.category
   AND peer.seconds=s.seconds AND peer.data=s.data AND p.rate=c.rate
   AND p.channels=c.channels AND p.wave=c.wave AND (
      (s.category='hat' AND instr(p.tags,'|Open Hat|')>0) OR
      (s.category IN ('kick','snare') AND length(peer.note)>0 AND (
         p.key_source='user' OR (p.key_source='name' AND
         (upper(rtrim(p.name,' )]')) GLOB '*[ _(-]'||upper(peer.note) OR
          (peer.note LIKE '%m' AND upper(rtrim(p.name,' )]')) GLOB '*[ _(-]'||upper(rtrim(peer.note,'m')))))))
   )
 ));'''
SCHEMA += FLEXIBLE_VIEW + '''
CREATE TABLE IF NOT EXISTS origins (id INTEGER NOT NULL, style TEXT NOT NULL,
 PRIMARY KEY(id,style)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS origin_by_style ON origins(style,id);
CREATE TRIGGER IF NOT EXISTS clip_removed AFTER DELETE ON clips BEGIN
 DELETE FROM signals WHERE id=OLD.id;
 DELETE FROM origins WHERE id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS clip_changed AFTER UPDATE OF state,stamp,size ON clips
 WHEN NEW.state<>1 OR NEW.stamp IS NOT OLD.stamp OR NEW.size IS NOT OLD.size BEGIN
 DELETE FROM signals WHERE id=OLD.id;
 DELETE FROM origins WHERE id=OLD.id;
END;
'''

INSERT = 'INSERT OR REPLACE INTO signals VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
ADD_STYLE = 'INSERT OR IGNORE INTO origins(id,style) VALUES(?,?)'
DRUMS = frozenset(('kick','snare','clap','hat','cymbal','perc','drums'))
_BAD = re.compile(r'(?<![a-z])(?:demo|preview|2[ _-]?mix|mixdown|full[ _-]?mix|off[ _-]?vocal|instrumental[ _-]?version|backing[ _-]?track)(?![a-z])|试听曲|演示曲',re.I)
_MASTER = re.compile(r'(?<![a-z])master(?:ed)?$',re.I)
_FX_SPECIFIC = re.compile(r'(?<![a-z])(?:animals?|snake|wildlife|video[ _-]?games?|blasters?|flangers?|rattle|stutter|laser|steam|hit|drop|vocal|voices?|foley|horn|bird|engine|gun|siren|metal|vinyl|glitch|tape|scratch)(?![a-z])|动物|游戏|枪声|引擎|转场对白',re.I)
_FILL = re.compile(r'(?<![a-z])(?:fills?|rolls?|buil[d]+[ _-]?ups?|snare[ _-]?build|drum[ _-]?build|pre[ _-]?drop)(?![a-z])|过门|加花|滚奏',re.I)
_DISQUALIFY = re.compile(r'(?<![a-z])(?:808s?|dist(?:orted|ortion)?|overdrive|tonal|tuned|pitched|layered|vinyl|vocal|vox|rap|metallic|industrial|gabber|hardstyle|rawstyle|gabba|hardcore|rave|phonk|psytrance|techno|frenchcore|neuro|growls?|screech|reverse[d]?|revs?|riser|stereo[ _-]?loop|swing|grunge|glitch|bass(?:line)?|sub|tom|bongo|conga|clave|timbales?|cowbell|bell|reverb|delay|wet|crush(?:ed)?|saturat(?:ed|ion)|fx|live|foley|chords?|stabs?|vocals?|loops?|phrases?|fills?|shouts?|multi|rolls?|rides?|crashes?|impact|scratch|noise[ _-]?kick|tail|long|huge|brutal|stomp|punch[ _-]?fx)(?![a-z])|失真|变调|长尾|反向|倒放|旋律|循环|鼓组演示|对白|人声|特效|口技|混响|音高|牛铃|通鼓',re.I)
_DRUM_NAMES={k:re.compile(r'(?<![a-z])(?:'+v+r')(?![a-z])',re.I) for k,v in {
    'kick':r'kicks?|bd|kik|底鼓|大鼓|キック',
    'snare':r'snares?|sd|snr|军鼓|小鼓|斯内尔|スネア',
    'clap':r'claps?|hand[ _-]?claps?|拍手|クラップ',
    'hat':r'hats?|hi[ _-]?hats?|hh|chh|ohh|踩镲|踩钹|ハイハット',
    'perc':r'shakers?|clicks?|rim[ _-]?shots?|木鱼|沙锤|沙槌|シェイカー',
}.items()}
_CONFLICT=re.compile(r'(?<![a-z])(?:909|flams?|lasers?|lazers?|leads?|voice|sfx|swells?|sweeps?|transition|downlifter|builds?|swing|industrial|ringing|splash|wash|pad|crash|zap|tom|tone|dirty|distort|trap[ _-]?roll|drop|clipped|vinyl|slap|snaps?|open|voices?|drill|riddim|dubstep|metal|beat[ _-]?box(?:ing|er|es)?|enhancers?|(?:o|op)[ _-]+hats?|half[ _-]?open|lo[ _-]?fi|noisy|beat|acoustic[ _-]?room)(?![a-z])|过渡|填充|起势|音效|长音|开镲',re.I)
_STYLE_LOCK={'hardstyle','hardcore','frenchcore','phonk','gabber','rawstyle','industrial','neurofunk','psytrance','riddim','dubstep','brostep','metal','drill','techno','glitch','lo-fi'}
_KICK_LAYER = re.compile(r'(?<![a-z])(?:(?:ghost|top)[ _-]+kicks?|kicks?[ _-]+(?:one[ _-]*shot[ _-]+)?(?:ghost|top))(?![a-z])', re.I)
_KICK_EFFECT = re.compile(r'(?<![a-z])(?:s?fx|effects?)(?![a-z])|特效|音效',re.I)
_STICK_HIT = re.compile(r'(?<![a-z])(?:cross[ _-]*)?sticks?(?![a-z])', re.I)
_LAYER_HIT = re.compile(r'(?<![a-z])(?:layers?|weird[ _-]+hits?)(?![a-z])',re.I)
_WITH_LAYER = re.compile(r'(?<![a-z])with[ _-]+layers?(?![a-z])',re.I)
_GHOST_NOTE = re.compile(r'(?<![a-z])ghost[ _-]+notes?(?![a-z])', re.I)
_KIT_MIX=re.compile(r'(?<![a-z])(?:kit|construction)[ _-]*(?:\d+[ _-]*)?(?:loop[ _-])?.{0,64}?(?<![a-z])(?:full|mix)(?![a-z])',re.I)
_FULL_STEM=re.compile(r'(?<![a-z])(?:full[ _-]?(?:song|kit|drop|track|beat|instrumental)|(?:rough|main|final|master)[ _-]?mix|no[ _-]?drums?)(?![a-z])',re.I)
_MASK={'Demo','Full Mix','Impulse Response'}
_TABLE_DIR=re.compile(r'(?<![a-z])wave[ _-]*tables?(?![a-z])|波表',re.I)
_LABELLED_DRUM = re.compile(r'(?<![a-z])drum[s ]*[ _-]*loop[ _-]+(full|tops?)[ _-]+\d{2,3}\s*bpm(?:[ _-]|$)',re.I)
_CHORD_PART = re.compile(r'(?<![a-z])chord[ _-]?(?:stacks?|progressions?|loops?|layers?|stabs?|pads?)(?![a-z])',re.I)
_FILL_TAGS={'Drum Fill','Fill','Roll','Build Up'}
_TRANS={'Riser','Downlifter','Transition','Impact','Sweep','Reverse'}
_NO_FLEX={'Vocal','Spoken','Adlib','Shout','Vocal Chop','Tom','Conga','Bongo','Cowbell','Foley','Bass','Sub Bass','Growl','808','Distorted','Reverse','Wet','Processed','Glitch','Melody','Riff','Chord','Live','Beatbox','Noise','Chop','FX','Laser','Open Hat','Drop','Snare Roll','Full Loop','Top Loop','Atmosphere','Texture','Stab','Arp','Hook','Phrase'} | _FILL_TAGS | _TRANS

def _role(cat,kind,name,tags,duration,s):
    if not s or not .018<=duration<=120 or s.peak < -54 or s.end<12 or tags&_MASK or _BAD.search(name):return 'skip'
    if _MASTER.search(name) and (duration>8 or cat=='other' or not (kind=='shot' or tags&{'Guitar','Piano','Bass','Synth','Drums','Strings'})):return 'skip'
    if cat not in DRUMS and (_KIT_MIX.search(name) or cat!='vocal' and _FULL_STEM.search(name)):return 'skip'
    if cat in DRUMS and tags & {'Spoken','Beatbox','Vocal','Adlib','Vocal Chop','Shout','Melody','Chord'}:return 'skip'
    if cat=='vocal' and tags & {'Spoken','Beatbox','Whisper','Shout'}:return 'voice'
    if cat=='drums' and kind=='loop' and (part:=_LABELLED_DRUM.search(name)):
        return 'groove' if part[1].casefold()=='full' else 'top'
    if tags&_FILL_TAGS or _FILL.search(name):
        return 'transition' if cat in ('fx','ambient') else 'voice' if cat=='vocal' else 'fill'
    if tags&_TRANS:return 'transition'
    if cat=='drums':
        if 'Top Loop' in tags or re.search(r'(?<![a-z])(?:tops?|no[ _-]?kick|kickless)(?![a-z])',name,re.I):return 'top'
        if kind=='loop':return 'groove'
        return 'hit'
    if cat in DRUMS:return 'top' if cat in {'cymbal','hat','perc'} else 'hit'
    if cat=='bass':return 'low' if tags&{'808','Sub Bass','Reese'} or s.low>=.52 else 'mid'
    if cat=='vocal':return 'chop' if tags&{'Vocal Chop','Chop'} else 'vox'
    if cat in {'ambient','fx'}:return 'bed' if cat=='ambient' or tags&{'Noise','Texture','Atmosphere'} else 'accent'
    if cat=='other':return 'unknown'
    if tags&{'Chord','Harmony','Pad','Choir'} or _CHORD_PART.search(name):return 'chords'
    if tags&{'Arp','Sequence'}:return 'arp'
    return 'line'


def _tokens(name):
    return re.sub(r'(?<=[a-z])(?=[A-Z])',' ',unicodedata.normalize('NFKC',name))


def kick_layer(name,folder,s):
    # A top or ghost layer can sound useful on its own. Only withhold it
    # as the missing foundation when the kit or audio confirms its role.
    parent=_tokens(folder)
    if _KICK_LAYER.search(parent):return True
    if s and s.low<.20 and _KICK_EFFECT.search(_tokens(name)):return True
    if _KICK_LAYER.search(_tokens(name)) or _GHOST_NOTE.search(parent):
        return not s or s.low<.2 or s.end-s.lead<96
    return False


def _flex(cat,kind,name,tags,duration,s,role,key,bpm,styles):
    if not s or role in {'skip','fill'} or kind!='shot' or key or bpm or not -36<s.peak<=1 or s.low+s.high>1.001:return ''
    if any(a.casefold() in _STYLE_LOCK for a in styles):return ''
    if cat=='fx':
        if _FX_SPECIFIC.search(name):return ''
        # Gated noise can have the spectrum of a riser but a fixed rhythm.
        # A three-digit sample number on its own says nothing about tempo.
        if s.hits>=2:
            for value in re.findall(r'(?<!\d)(\d{2,3})[ _-]+(?:fx|sfx|noise)(?![a-z])',name,re.I):
                beats=duration*int(value)/60
                if 70<=int(value)<=200 and beats>=1.98 and abs(beats-round(beats))<.02:return ''
        if (tags&{'Sweep','Riser','Downlifter','Noise'} and not tags & {'Glitch','Impact','Distorted','Laser','Vocal','Bass','Melody','Chord','Texture','Reverse'} and
                re.search(r'(?<![a-z])(?:noise|swoosh|whoosh|sweep|hiss)(?![a-z])|噪声|噪音',name,re.I) and
                .15<=duration<=3.2 and s.high>.19 and s.low<.05 and s.narrow<.11 and s.hits<=2 and s.lead<65):return 'air'
        return ''
    if cat not in _DRUM_NAMES or tags&_NO_FLEX or not .08<=duration<=.60 or s.peak< -18:return ''
    name=_tokens(name)
    if cat=='kick' and _KICK_LAYER.search(name):return ''
    # A component labelled as a layer and a complete hit with a layer
    # are different use cases. Cross-stick is its own articulation.
    if cat=='snare' and _STICK_HIT.search(name):return ''
    if _LAYER_HIT.search(_WITH_LAYER.sub(' ',name)):return ''
    if (not _DRUM_NAMES[cat].search(name) or _DISQUALIFY.search(name) or _CONFLICT.search(name)
        or any(p.search(name) for k,p in _DRUM_NAMES.items() if k!=cat)):return ''
    span=s.end-s.lead
    if (s.hits!=1 or s.lead>12 or not 32<=span<=440 or not 0<=s.attack-s.lead<=(120 if cat=='kick' else 40)
        or s.crest<4 or s.crest>30):return ''
    # A named specialised kit is weak evidence of portability. Only allow
    # short, dry layers from it. A highly concentrated bass tail is normal
    # on a kick but inappropriate evidence for an unpitched hi-hat.
    if styles and (span>215 or s.attack>30 or cat=='kick' and span>165):return ''
    if cat=='kick' and s.low>=.80 and s.high<=.08 and s.narrow>=.72 and span<=310:return 'punch'
    if cat=='hat' and s.high>=.70 and s.low<=.02 and s.narrow<=.36 and span<=300:return 'tick'
    if cat=='clap' and s.low<=.06 and .08<=s.high<=.65 and s.narrow<=.45:return 'clap'
    if cat=='snare' and span>=100 and s.crest<5:return ''
    if cat=='snare' and s.low<=.30 and .035<=s.high<=.60 and s.narrow<=.80:return 'backbeat'
    if cat=='perc' and s.low<.055 and s.narrow<.26 and s.high>.24 and span<=235:
        return 'shake' if 'Shaker' in tags else 'click'
    return ''


def classify(i,path,pack,m,manual,blob):
    s=shape(blob);cat=m['category'];kind=m['kind'];dur=m['duration'] or 0
    tags=set(m['tags']);styles=m['styles'];name=os.path.splitext(os.path.basename(path))[0]
    src='none';origins=[]
    if styles:
        evidence={k:'user' for k in styles} if 'styles' in manual else sonic.style_evidence(path,pack,styles)
        # An inherited parent can be offered as a subgenre, never as an
        # explicit label. A user can deliberately assign both tags.
        inherited={sonic.STYLE_PARENTS.get(k) for k in styles} if 'styles' not in manual else set()
        origins=[(i,k.casefold()) for k,v in evidence.items() if v in ('user','filename','folder') and k not in inherited]
        src=next((v for v in ('user','filename','folder','other') if v in evidence.values()),'other')
    key=m.get('key');bpm=m.get('bpm');role=_role(cat,kind,name,tags,dur,s)
    mode=sonic.key_mode(path,key,m.get('key_source'))
    if 'Wavetable' in tags and _TABLE_DIR.search(os.path.dirname(os.fspath(path).replace(chr(92),'/'))):
        role='skip'
    if (role=='voice' and cat=='vocal' and mode and 'Build Up' in tags
            and (kind=='loop' or (bpm and dur>=1) or tags&{'Vocal Chop','Chop','Harmony','Choir'})
            and not tags & {'Spoken','Beatbox','Whisper','Shout'}):
        role='chop' if tags&{'Vocal Chop','Chop'} else 'vox'
    if role!='skip' and sonic._VOICE_PACK.search(path) and 'category' not in manual:
        role='voice' if cat=='vocal' else 'skip'
    flex=_flex(cat,kind,name,tags,dur,s,role,key,bpm,styles)
    if flex=='punch' and kick_layer(name,os.path.basename(os.path.dirname(path)),s):flex=''
    if manual.get('usage')=='special':flex=''
    if manual.get('usage')=='flex' and role!='skip':flex='user'
    return (i,blob,role,flex,src,int(mode),s.identity if s else 0,cat,kind,bpm,key,dur),origins


def store(db,i,path,pack,m,manual,blob):
    row,origins=classify(i,path,pack,m,manual,blob)
    db.execute(INSERT,row)
    db.execute('DELETE FROM origins WHERE id=?',(i,))
    if origins:db.executemany(ADD_STYLE,origins)


def details(blob):
    s=shape(blob)
    if not s:return None
    return dict(peak=round(s.peak,1),crest=round(s.crest,1),lead=s.lead,attack=s.attack,
                end=s.end,hits=s.hits,low=round(s.low*100),high=round(s.high*100))
