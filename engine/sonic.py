"""Local, bounded-memory sample analysis. No file contents leave this process."""
from __future__ import annotations

from functools import lru_cache
import math
import os
import re
import unicodedata

import numpy as np
from safeaudio import open_read


_NOTES = ('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B')
_DRUMS = {'kick', 'snare', 'clap', 'hat', 'cymbal', 'perc', 'drums'}
_TONAL = {'bass', 'keys', 'guitar', 'synth', 'strings', 'brass', 'orchestra'}

# Literal words and phrases. Keep subtypes separate from broad categories so
# that a search for e.g. "Rim" still finds items grouped under snare.
_LEXICON = '''
kick|Kick|kick kicks kickdrum kickdrums bassdrum bass_drum bd bds 底鼓 大鼓 踢鼓 キック
snare|Snare|snare snares snr snrs sd 军鼓 军鼓声 小鼓 スネア
snare|Rim|rim rims rimshot rimshots rim_shot rim_shots sidestick 边击 鼓边
clap|Clap|clap claps handclap handclaps hand_clap 拍手 掌声 クラップ
clap|Snap|snap snaps fingersnap fingersnaps 响指
hat|Open Hat|open_hat open_hats open_hi_hat open_hi_hats open_hihat open_hihats hihat_open hihats_open ohh hat_open hats_open openhat openhats openhihat openhihats 开镲 开踩镲
hat|Closed Hat|closed_hat closed_hats closed_hi_hat closed_hi_hats closed_hihat closed_hihats hihat_closed hihats_closed chh hat_closed hats_closed closedhat closedhats closedhihat closedhihats close_hat close_hats close_hihat 闭镲 闭踩镲
hat|Hi-Hat|hi_hat hi_hats hihats hihat hat hats hh hit_hat hhat hhats high_hat high_hats hihatsloop hihatloop hihatloops 踩镲 ハイハット
cymbal|Crash|crash crashes crashs crash_cymbal 吊镲 强音镲
cymbal|Ride|ride rides ride_cymbal 叮叮镲 节奏镲
cymbal|Cymbal|cymbal cymbals cym cyms china_cymbal splash splashes cymb シンバル 铜钹 钹
perc|Tom|tom toms tomtom tomtoms 通鼓 桶鼓 嗵鼓
perc|Shaker|shaker shakers 蛋沙 沙锤 沙蛋 沙槌
perc|Tambourine|tamb tambs tambourine tambourines 铃鼓
perc|Conga|conga congas 康加鼓
perc|Bongo|bongo bongos 邦戈鼓
perc|Cowbell|cowbell cowbells 牛铃
perc|Click|click clicks ticking tick ticks 时针 钟表
perc|Foley|foley foleys 拟音
perc|Percussion|perc percs percussion percussions percus percusstion cajon djembe clave claves maracas woodblock block timpani tabla cabasa guiro triangle agogo castanet handdrum 打击乐 打击音 手鼓 三角铁
drums|Drum Fill|drum_fill drum_fills drumfill drumfills 加花 过门鼓
drums|Top Loop|top_loop top_loops toploop toploops
drums|Breakbeat|drumbreak drumbreaks drum_break drum_breaks breakbeat breakbeats
drums|Drums|drum drums drumloop drumloops drumkit drumkits beat beats breakloop 打击组 鼓组 鼓点 鼓循环 ドラム
bass|808|808 808s
bass|Growl|growl growls growlz growling 咆哮
bass|Reese|reese reeses neurobass
bass|Sub Bass|sub subs subbass sub_bass 重低音
bass|Wobble|wobble wobbles wub wubs wob
bass|Bass|bass basses bassline basslines midbass mid_bass bassloop bassloops bassshot bassshots 贝斯 贝司 低音 ベース
synth|Lead|lead leads ld 主音
synth|Pad|pad pads 铺底 音垫 铺底音色
synth|Pluck|pluck plucks plucky plucked 拨弦
synth|Arp|arp arps arpeggio arpeggios 琶音
synth|Stab|stab stabs
synth|Supersaw|supersaw supersaws super_saw saw saws sawtooth 锯齿
synth|Synth|synth synths synthesizer synthesizers synthloop synthloops sq synthshot synthshots acid 303 blip blips chordstack serum vital colorbass synthbass 合成器 シンセ
synth|Wavetable|wavetable wavetables 波表
synth|Granular|granular 颗粒合成
synth|Sequence|sequence sequences seq
keys|Piano|piano pianos pianoforte grandpiano felt toypiano toy_piano 键盘乐 钢琴 电钢琴 ピアノ
keys|Rhodes|rhodes epiano electric_piano electricpiano e_piano wurli wurlitzer 电钢
keys|Organ|organ organs 风琴
keys|Keys|keys keyboard keyboards clav clavinet harpsichord accordion harmonica 键盘
keys|Bell|bell bells chime chimes windchime windchimes glock glocken glockenspiel musicbox music_box celesta 钟琴 风铃 铃铛 音乐盒 八音盒 钢片琴
keys|Mallet|mallet mallets kalimba xylophone marimba vibraphone 木琴 马林巴
guitar|Guitar|guitar guitars gutiar guit gtr gtrs gt guitarsolo 吉他 ギター
guitar|Ukulele|ukulele uke 尤克里里
strings|Violin|violin violins viola violas 小提琴 中提琴
strings|Cello|cello cellos 大提琴
strings|Harp|harp harps 竖琴
strings|Strings|string strings stringsection pizzicato pizz kemenche erhu guzheng pipa koto shamisen banjo mandolin dulcimer guqin 弦乐 二胡 古筝 古琴 琵琶 弦组
brass|Sax|sax saxophone saxophones 萨克斯
brass|Trumpet|trumpet trumpets 小号
brass|Brass|brass brasss horn horns trombone trombones tuba 铜管 圆号 长号
brass|Flute|flute flutes panflute clarinet oboe woodwind woodwinds recorder ocarina shakuhachi dizi xiao suona 笛 笛子 长笛 箫 唢呐 木管
vocal|Vocal Chop|vocal_chop vocal_chops vocalchop vocalchops vox_chop vox_chops 人声切片
vocal|Choir|choir choirs choral choirpad 合唱 唱诗班
vocal|Adlib|adlib adlibs ad_lib ad_libs
vocal|Shout|shout shouts scream screams yell yells 喊声 呐喊
vocal|Whisper|whisper whispers whispering 耳语
vocal|Beatbox|beatbox beatboxing
vocal|Spoken|spoken speech dialogue dialog talking talk laugh laughter giggle cough 人声对白 说话 台词 语音 笑声 咳嗽 弹舌 爆笑 口播 直播切片 喊麦 干音台词
vocal|Vocal|vox voxshot vocal vocals vocalcium voc vocs voice voices vocaloid acapella acappella singer singing vocalshot vocalshots vocalloops vocalloop vowel vowels 人声 女声 男声 和声 歌声 人音 ボーカル ボイス
fx|Riser|riser risers rise rises upriser uprisers uplift uplifter uplifters upsweep upsweeps sweepup sweep_up 上升
fx|Downlifter|downlifter downlifters downlift downer downers downsweep downsweeps sweep_down 下落 下降
fx|Impact|impact impacts hitfx slam slams 爆破 撞击 冲击
fx|Sweep|sweep sweeps swoosh swooshes whoosh whooshes 划过
fx|Transition|transition transitions transitional 过渡 转场
fx|Glitch|glitch glitches glitchy 故障
fx|Noise|noise noises hiss crackle vinyl 噪声 噪音
fx|Laser|laser lasers lazer lazers zap zaps 激光
fx|Scratch|scratch scratchy scratches 搓碟 打碟
fx|FX|fx sfx fxs effect effects soundfx soundeffect soundeffects fxoneshots fxshot fxshots cool_sound special_sound special_sounds sound_design tapestop tape_stop subdrop sub_drop braam braams stutter alarm siren swell swells 特效 音效 効果音
ambient|Atmosphere|ambient atmo atmos atmosphere atmospheres atmospheric soundscape soundscapes ambience ambiences ambiance ambiances drone drones nature forest rain rainfall water stream river ocean wind breeze bird birds birdsong thunder campfire roomtone room_tone fieldrecording 氛围 氛围音 环境音 环境声 自然 森林 雨声 水流 流水 水声 风声 鸟鸣 鸟叫 海浪 雷声 虫鸣 篝火
ambient|Texture|texture textures beds field_recording vinyl_crackle tape_hiss 水滴 黑胶 纹理 质感
'''

_EXTRAS = '''
Dry|dry 干声
Wet|wet 湿声
Reverse|reverse reversed rev 反转 倒放
Fill|fill fills 加花 过门
Roll|roll rolls 滚奏
Build Up|buildup buildups build_up build_ups
Drop|drop drops
Chop|chop chops chopped 切片
Acoustic|acoustic unplugged 原声吉他 木吉他
Electric|electric 电吉他
Distorted|distortion distorted dist 失真
Clean|clean 清音
Processed|processed
Live|live
Female|female 女声
Male|male 男声
Hook|hook hooks 副歌
Phrase|phrase phrases 短句
Harmony|harmony harmonies 和声
Melody|melody melodies 旋律
Chord|chord chords chorder 和弦
Riff|riff riffs
Solo|solo solos 独奏
Full Loop|full_loop full_loops
Full Mix|full_mix fullmix full_drop_kit
Stem|stem stems 分轨
Demo|demo demos preview 演示
Bright|bright 明亮
Dark|dark 阴暗
Soft|soft gentle 柔和
Deep|deep
Heavy|heavy 重型
Short|short
Long|long
Punchy|punchy punch
Layer|layer layers layered 分层
Analog|analog analogue 模拟
Wavetable|wavetable wavetables 波表
'''

_STYLES = '''
Melodic Dubstep|melodic_dubstep melodicdubstep melodic_dusbtep melodic_dub mel_dubstep meldub melstep 旋律达步
Heavy Dubstep|heavy_dubstep brostep 重型达步
Tearout|tearout tear_out
UK Dubstep|uk_dubstep
Dubstep|dubstep dusbtep dub_step 达步
Dub|dub
Color Bass|color_bass colour_bass colorbass colourbass colorful_dubstep
Melodic Bass|melodic_bass melodicbass
Future Bass|future_bass futurebass futures_bass 未来贝斯
Future Rave|future_rave futurerave
Future Garage|future_garage futuregarage
Bass House|bass_house basshouse 贝斯浩室
Afro House|afro_house afrohouse 非洲浩室
Future House|future_house futurehouse 未来浩室
Tech House|tech_house techhouse
Melodic House|melodic_house melodichouse
Progressive House|progressive_house progressivehouse prog_house
Deep House|deep_house deephouse 深度浩室
Electro House|electro_house electrohouse
Tropical House|tropical_house tropicalhouse
Slap House|slap_house slaphouse
House|house 浩室
Hardstyle|hardstyle hard_style rawstyle 硬派
Hardcore|hardcore happy_hardcore j_core jcore
Drum & Bass|dnb drum_and_bass drum_n_bass drum_bass drumandbass drumnbass drumn_bass d_n_b liquid_dnb jungle
Breakbeat|breakbeat breakbeats breaks
Midtempo|midtempo mid_tempo
Complextro|complextro
Melodic Riddim|melodic_riddim melodicriddim
Future Riddim|future_riddim futureriddim
Riddim|riddim
Glitch Hop|glitch_hop glitchhop
UK Garage|ukg uk_garage
Trance|trance 迷幻舞曲
Psytrance|psytrance psy_trance psychedelic_trance psy
Melodic Techno|melodic_techno melodictechno 旋律铁克诺
Techno|techno 铁克诺
Synthwave|synthwave synth_wave retrowave vaporwave
Hyperpop|hyperpop hyper_pop
Electro|electro
EDM|edm 电子舞曲
Trap|trap trapstep 陷阱
Drill|drill
Hip Hop|hip_hop hiphop 嘻哈 说唱
Boom Bap|boom_bap boombap
Phonk|phonk
Lo-Fi|lo_fi lofi
R&B|r_b rnb r_and_b
Soul|soul
Funk|funk funky 放克
Disco|disco
Jazz|jazz jazzy 爵士
Blues|blues 布鲁斯
Reggaeton|reggaeton
Afrobeat|afrobeat afrobeats afro_beat afro_beats
Latin|latin latino 拉丁
Reggae|reggae 雷鬼
Kawaii|kawaii かわいい 可爱系
Anime|anime 动漫 二次元 アニメ
J-Pop|j_pop jpop
J-Rock|j_rock jrock
K-Pop|k_pop kpop
Pop|pop 流行
Indie|indie 独立音乐
Folk|folk 民谣
Country|country 乡村
Rock|rock 摇滚
Metal|heavy_metal metalcore 金属乐
Punk|punk
Emo|emo
Ambient|ambient 氛围音乐
Cinematic|cinematic trailer soundtrack 电影 影视 史诗
Orchestral|orchestral orchestra symphonic 交响 管弦
Classical|classical 古典
Botanica|botanica
Chill|chill chillout chillstep
8-Bit|8bit 8_bit chiptune 芯片音乐
HiTECH|hitech hi_tech
'''


def _dictionary(data):
    words, chinese = {}, {}
    for line in data.strip().splitlines():
        *labels, patterns = line.split('|')
        for pattern in patterns.split():
            (words if pattern.isascii() else chinese)[pattern] = tuple(labels)
    return words, chinese, re.compile('|'.join(sorted(chinese, key=len, reverse=True)))


_CATS = _dictionary(_LEXICON)
_TAGS = _dictionary(_EXTRAS)
_GENRES = _dictionary(_STYLES)
_LOOP = {'loop', 'loops', 'drumloops', 'drumloop', 'toploop', 'toploops', 'synthloop',
         'synthloops', 'vocalloop', 'vocalloops', 'bassloop', 'bassloops', 'hihatloop', 'hihatloops'}
_SHOT = {'shot', 'shots', 'oneshot', 'oneshots', 'fxoneshots', 'vocalshots', 'vocalshot',
         'synthshot', 'synthshots', 'bassshot', 'bassshots'}
_NON_INSTRUMENT = re.compile(r'\b(?:futures? |color |colour |melodic |drum (?:and |n )?|drumn |glitch |kawaii (?=bass drums\b))bass\b|\bbass house\b')
_CAMEL = re.compile(r'(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]{3})')
_WORD = re.compile(r'[a-z]+|[0-9]+[s]?')
_BPM = re.compile(r'(?<!\d)(\d{2,3}(?:\.\d+)?)[ _-]*(?:b\.?p\.?m|拍每分)|(?:bpm|速度)[ _:=\-]*(\d{2,3}(?:\.\d+)?)(?!\d)', re.I)
_TEMPO = re.compile(r'(?<![A-Za-z0-9])(\d{2,3})(?![0-9A-Za-z])')
_NOTE = re.compile(r'(?<![A-Za-z0-9])([a-gA-G])([#b]?)(?:[ _-]*(major|minor|maj|min|m|小调|大调))?([0-9]?)(?![A-Za-z0-9])', re.I)
_SPELLED_ACCIDENTAL = re.compile(r'(?<![a-z0-9])([a-g])[ ._-]+(sharp|flat)(?![a-z])', re.I)
_TEMPO_KEY = re.compile(r'[\[(]\s*\d{2,3}(?:\.\d+)?\s*(?:bpm)?\s*,\s*$', re.I)
_HALF_SHARP = re.compile(r'(?<![a-z0-9])[a-g][#b]?(?:[ _.-]*(?:major|minor|maj|min|m|大调|小调))?\d?\s*[\[(]?\s*\+\s*50(?![.\da-z])|\+\s*50\s*(?:cents?|c|音分)(?![a-z0-9])', re.I)
_KIT_ARRANGEMENT = re.compile(r'^KSHMR_Song_Starter_.+?_\d{2,3}_[a-g][#b]?m?7?(?:-[a-g][#b]?m?7?)*(?:_(?:Full|No_Drums|Arabic|A|B))?$', re.I)
_KEY_LABEL = re.compile(r'(?:\bkey|_key|调性)[\s_:=\-]*$', re.I)
_PREFIX_SHARP = re.compile(r'(?<![a-z0-9])#([a-g])(?=maj|min|m(?![a-z])|[^a-z]|$)', re.I)
_CHORD_SUFFIX = re.compile(r'(?<![a-z0-9])([a-g][b#]?(?:maj|min|m))(?:11|13|[679]?(?:add|b|#)\d{1,2}|[6-9]\d|[679]?[12]\d\d(?:bpm)?)(?![a-z0-9])', re.I)
_MODAL_ROOT = re.compile(r'(?<![a-z0-9])([a-g])([#b]?)(?:[679]?(?:sus\d{0,2}|add\d{1,2})|phr(?:ygian)?)(?![a-z0-9])', re.I)
_PRECEDING_BPM = re.compile(r'\d{2,3}(?:bpm)?[ ,_-]+$', re.I)
_FOLLOWING_BPM = re.compile(r'[ ,_-]+\d{2,3}(?:bpm)?(?![a-z0-9])', re.I)
_BEFORE_TEMPO = re.compile(r'(?:^|[^a-z])(?:vol|part|take|no|kit|version)[._ -]*$', re.I)
_PAIR_BEFORE = re.compile(r'(?<![a-z])[a-g][#b]?(?:[ _-]?(?:maj|min|m|minor|major))?[ ,_-]+$', re.I)
_PAIR_AFTER = re.compile(r'[ ,_-]+[a-g][#b]?(?:[ _-]?(?:maj|min|m|minor|major))?(?![a-z])', re.I)
_PACK_PREFIX = re.compile(r'^CHIME[ _.-]+')
_STARDUST_PREFIX = re.compile(r'^TSP_CS_SD_', re.I)
_SONGSTARTER = re.compile(r'^KSHMR (.+?) SS - (.+?) \((?:\d{2,3},\s*)?[A-G][#b]?m?\)(?: - (.+))?$', re.I)
_DS_DRUM = re.compile(r'^DS_[a-z0-9_]+_\d{2,3}_drums?_(full|top)(?:_|$)', re.I)
_DRUM_PART = re.compile(r'(?<![a-z])drums?[ _-]*loops?\s*-\s*(full|tops?|roller|rumble)\s*-\s*\d{2,3}\s*bpm(?:\s*-|$)', re.I)
_DRUM_OMISSION = re.compile(r'(?<![a-z])drums?[ _-]*loops?(?![a-z]).*?[ _-]ohne[ _-]+(bd|kick|bass|clap|perc)(?![a-z])', re.I)
_NO_KICK = re.compile(r'(?<![a-z])(?:no[ ._-]*(?:bd|kicks?)|kick[ ._-]*less|without[ ._-]*kicks?)(?![a-z])'
                      r'(?:[ ._+&-]+(?:(?:and|no)[ ._-]*)?(?:snares?|claps?)(?![a-z]))?', re.I)
_BEAT_PAIR = re.compile(r'(?<![a-z])kicks?[ ._+&/-]*(?:(?:and|n)[ ._+&/-]+)?(snare|clap)s?(?![a-z])', re.I)
_KIT_PART = re.compile(r'(?<![a-z])kit[ _.-]*(?:\d+|loops?)(?![a-z])', re.I)
_KIT_LOOP_FULL = re.compile(r'(?<![a-z])kit[ _.-]*\d*[ _.-]+loops?(?![a-z]).*?(?<![a-z])full(?![a-z])', re.I)
_PART_FOLDER = re.compile(r'^(?:instruments?|stems?|kit[ _.-]*loops?)$', re.I)
_LYRIC_WORDS = {'rise', 'rises', 'ohh', 'kick', 'kicks'}
_CROWD_PULSE = re.compile(r'(?<![a-z])crowd[ _-]+(?:s?fx|effects?)[ _-]+on[ _-]+kicks?(?![a-z])', re.I)
_NUMBERED_EXHAUST = re.compile(r'(?<![a-z])exhausts?[ _.-]*\d{1,3}(?![a-z0-9])', re.I)

# The children are useful on their own in a recommendation. A broad filter
# must also find the same sounds when a pack spells the child as one word.
STYLE_PARENTS = {
    **{name: parent for name, in _GENRES[0].values() for parent in ('House', 'Dubstep', 'Techno', 'Riddim')
       if name.endswith(' ' + parent)},
    'J-Rock': 'Rock', 'J-Pop': 'Pop', 'K-Pop': 'Pop',
}
_STYLE_ABBR = re.compile(r"(?<![a-z])([dr])(?:\s*&\s*|[ ._'-]*n[ ._'-]*)b(?![a-z])", re.I)
_COLLECTION = re.compile(r'风格合集|\b\d+\s+(?:[a-z -]+\s+)?packs\b|\b(?:genre|style)\s+collection\b', re.I)
_MULTI = re.compile(r'多(?:种)?风格|多曲风|\bmulti[ _-]?(?:style|genre)s?\b', re.I)
_PROMOTION = re.compile(r'【[^】]*(?:风格|曲风|采样包)[^】]*】|\[[^\]]*multi[ _-]?(?:style|genre)s?[^\]]*\]', re.I)
_VOICE_PACK = re.compile(r'\bkawaii[ _-]+voices?\b|音楽ジャンル', re.I)
_VELOCITY = re.compile(r'(?<![a-z0-9])[a-g][#b]?[0-9][ _.-]+(?:p{1,3}|mp|mf|f{1,3}|vel\d{1,3})(?![a-z0-9])', re.I)
_MASTER = re.compile(r'(?:^|[ _-])master(?:ed)?\s*$', re.I)
_KIT_MIX = re.compile(r'(?<![a-z0-9])(?:kit[ _.-]*\d+[ _.-]+|2[ _.-]*)mix(?![a-z])', re.I)

# These phrases name a publisher, song, lyric, recording technique or
# physical sound. Remove the phrase locally so a separate genre survives.
_NOT_STYLE = re.compile(
    r'\b(?:my house|big edm|edm templates?|snail s house|soul note|house monitor|emo cosine'
    r'|foley (?:one shot )?house keys?|house (?:stark|of cards)|(?:rock |out |in |to |at )?the house|rock (?:me|the|it|your)'
    r'|rock (?:impact|break|slide|fall|debris|crash)|(?:hammer|machine|power|know the) drill'
    r'|(?:mouth|lip|bubble|bottle|balloon) pop|pop (?:bottles?|it|your)'
    r'|(?:your|my|his|her) soul|dub (?:left|right|delay|echo)|stems? melodic bass)\b')


def _genre_names(tokens, raw):
    names = dict.fromkeys(item[0] for item in _lookup(tokens, raw, _GENRES))
    if not names:
        return ()
    words = ' '.join(tokens)
    clean = _NOT_STYLE.sub(' ', words)
    if 'jungle' in tokens and not re.search(r'\bjungle (?:drums?|claps?|kicks?|breaks?|loops?|beats?)\b', words):
        clean = re.sub(r'\bjungle\b', ' ', clean)
    if clean != words:
        names = dict.fromkeys(item[0] for item in _lookup(clean.split(), raw, _GENRES))
    if 'Electro House' in names:
        names.pop('Electro', None)
    if 'Melodic Dubstep' in names or 'dub step' in words:
        names.pop('Dub', None)
    for name in tuple(names):
        if name in STYLE_PARENTS:
            names[STYLE_PARENTS[name]] = None
    return tuple(names)


@lru_cache(maxsize=4096)
def _style_layer(raw, styles):
    """Return the strong and weak evidence from one path component."""
    title = _PROMOTION.sub(' ', raw)
    if title != raw:
        # An independent title is much better evidence than a reseller's
        # caption. Multi-genre captions do not describe any individual file.
        direct = _segment(title, False)[8]
        return direct, () if _MULTI.search(raw) else styles
    if _MULTI.search(raw):
        return (), ()
    if _COLLECTION.search(raw):
        return (), styles
    return styles, ()


def _resolve_styles(parts, segments, pack=''):
    weak = ()
    ambient_hit = None
    for i, (part, seg) in enumerate(zip(reversed(parts), segments)):
        if not seg[8]:
            continue
        if not i and seg[1] != 'loop' and any(_VOICE_PACK.search(p) for p in parts[:-1]):
            # A spoken list of genre names is not a collection of those genres.
            continue
        direct, fallback = _style_layer(part, seg[8])
        if direct:
            # 'Ambient' in a filename or subfolder (e.g. '2 - Ambient/ABSE_Ambient_02')
            # usually describes sound type, not a replacement for the pack's real genre.
            if direct == ('Ambient',):
                if ambient_hit is None:
                    ambient_hit = (direct, 'folder' if i else 'filename')
                continue
            styles = tuple(dict.fromkeys((*direct, 'Ambient'))) if ambient_hit else direct
            return styles, 'folder' if i else 'filename'
        weak = weak or fallback
    if pack:
        direct, fallback = _style_layer(pack, _segment(pack, False)[8])
        if direct:
            if direct == ('Ambient',) and ambient_hit:
                return ambient_hit
            styles = tuple(dict.fromkeys((*direct, 'Ambient'))) if ambient_hit else direct
            return styles, 'folder'
        weak = weak or fallback
    if ambient_hit:
        return ambient_hit
    return weak, 'other'


def style_evidence(path, pack, styles):
    """Classify existing tags without promoting collection or unverified tags.

    The caller knows whether a tag was assigned manually. This function only
    reports text evidence and does not rewrite the caller's spelling.
    """
    if isinstance(styles, str):
        styles = [value for value in styles.split('|') if value]
    if not styles:
        return {}
    parts, segments = _path_segments(path or '')
    selected, source = _resolve_styles(parts, segments, pack or '')
    labels = {item.casefold() for item in selected}
    return {name: source if name.strip().casefold() in labels else 'other' for name in styles}


def _lookup(tokens, raw, table):
    words, non_ascii, matcher = table
    for i, token in enumerate(tokens):
        if i + 2 < len(tokens):
            value = words.get(token + '_' + tokens[i + 1] + '_' + tokens[i + 2])
            if value:
                yield value
        if i + 1 < len(tokens):
            value = words.get(token + '_' + tokens[i + 1])
            if value:
                yield value
        if token in words:
            yield words[token]
    if not raw.isascii():
        for word in matcher.findall(raw):
            yield non_ascii[word]


def _note_tokens(raw, tonal, is_file):
    for match in _NOTE.finditer(raw):
        letter, acc, mode, octave = match.groups()
        before = raw[:match.start()]
        after = raw[match.end():]
        mode = mode or ''
        if (not mode and acc == 'B' and letter == 'D' and not tonal
                or mode == 'M' and letter in ('F', 'A') and not before.strip() and after.strip()
                or letter.lower() == 'a' and mode == 'm' and before.lower().endswith(('i ', 'i_'))):
            continue
        if _KEY_LABEL.search(before) or (_TEMPO_KEY.search(before) and after.lstrip().startswith((')', ']'))):
            score = 7
        elif mode and (len(mode) > 1 or letter.isupper() or tonal):
            score = 6
        elif acc and (acc == '#' or letter.isupper()):
            score = 5
        elif octave and (tonal or letter.isupper() and not before.strip()):
            score = 4
        elif is_file and not (mode or acc or octave or after.strip()) and before.lower().endswith('_one_shot_'):
            score = 3
        elif not octave and not mode and (letter.isupper() or tonal and before.endswith(('_high_', '_mid_', '_low_'))):
            if not after.strip(' ()[]{}!._-') and (tonal or before.endswith(('_', '(', '- ', '[', ' ')) or not before):
                score = 3
            elif _PRECEDING_BPM.search(before) or _FOLLOWING_BPM.match(after):
                score = 3
            elif before.endswith(('(', '[')) or re.match(r'^[,)]', after):
                score = 2
            else:
                continue
        else:
            continue
        if not is_file and score <= 3 and not _TEMPO.search(raw):
            continue
        yield score, letter, acc, mode, octave, before, after


def _not_pitch(letter, acc, mode, before, after):
    more = after.strip(' ()[]{}!._-')
    if not mode and acc == 'B':
        # [AB] / BB_2024... / FB Kick are identifiers. Preserve Ab,
        # explicit AB MAJ, a final AB, or an adjacent tempo instead.
        return more and (before.endswith('[') or not _FOLLOWING_BPM.match(after))
    if acc:
        return False
    if mode == 'M':
        # FM synthesis, AM harmonics and pack prefixes should not win over
        # a later real pitch. Fm and Fmaj remain distinct.
        if letter in ('F', 'A'):
            return not (not more and _PRECEDING_BPM.search(before) or _FOLLOWING_BPM.match(after))
        if letter == 'D':
            return before.endswith('FL_') or before == '(' and after.lower().startswith(') effect')
        if letter == 'G':
            return not before and after.lstrip().lower().startswith('ride')
        if letter == 'E':
            return before.lower().endswith('pick ') and after.lower().startswith(' up')
    if letter == 'f' and mode == 'm' and more:
        return not re.match(r'[ ,_-]+[1-9]\d{1,2}(?:bpm)?(?![a-z0-9])', after, re.I)
    return letter.lower() == 'a' and mode == 'm' and re.fullmatch(r'\d{1,2} +', before) and _NOTE.search(after)


def _tonic(letter, acc):
    root = 'C D EF G A B'.index(letter.upper())
    return _NOTES[(root + (1 if acc == '#' else -1 if acc else 0)) % 12]


def _name_notes(raw, tonal, is_file):
    # Normalise note spellings locally. Preserve the strength of the original
    # token for bare tempo pairing, independently of what pitch it denotes.
    original = raw
    if '#' in raw:
        raw = _PREFIX_SHARP.sub(r'\1#', raw)
    raw = _CHORD_SUFFIX.sub(r'\1', raw)
    best, highest, evidence, strength = None, 0, '', 0
    for score, letter, acc, mode, octave, before, after in _note_tokens(raw, tonal, is_file):
        strength = max(strength, score)
        if score < 7 and _not_pitch(letter, acc, mode, before, after):
            continue
        if score > highest:
            minor = mode == 'm' or mode.lower().startswith('min') or mode == '小调'
            best = _tonic(letter, acc) + ('m' if minor else '')
            highest = score
            evidence = 'mode' if mode else 'octave' if octave else 'pitch'
            if evidence == 'pitch' and is_file and before.lower().endswith('_one_shot_') and not after.strip():
                # The note played by a sampled instrument does not specify a scale.
                evidence = 'root'
    # A suspended chord or Phrygian scale supplies a tonic, not a major or
    # minor mode. In particular, never truncate F#phr to an unrelated F.
    if highest < 5 and (match := _MODAL_ROOT.search(raw)):
        best, evidence = _tonic(*match.groups()), 'root'
    if original != raw and _TEMPO.search(original):
        strength = max((item[0] for item in _note_tokens(original, tonal, is_file)), default=0)
    return best, strength, evidence


@lru_cache(maxsize=16384)
def _segment(raw, is_file):
    raw = unicodedata.normalize('NFKC', raw).replace('♯', '#').replace('♭', 'b')
    if 'sharp' in raw.casefold() or 'flat' in raw.casefold():
        raw = _SPELLED_ACCIDENTAL.sub(lambda m: m[1].upper() + ('#' if m[2].casefold() == 'sharp' else 'b'), raw)
    # Prevent the final B in D&B or R'n'B from doubling as a named pitch.
    raw = _STYLE_ABBR.sub(lambda m: m[1].lower() + 'nb', raw)
    if '降' in raw or '升' in raw:
        raw = re.sub(r'降([a-gA-G])', r'\1b', raw)
        raw = re.sub(r'升([a-gA-G])', r'\1#', raw)
    normalized = _CAMEL.sub(' ', raw).lower()
    # The ASCII tokenizer would turn the contributor name Padé into a Pad
    # in both the filename and its parent. A separate "Pad" still counts.
    if 'padé' in normalized:
        normalized = normalized.replace('padé', ' ')
    tokens = _WORD.findall(normalized)
    styles = _genre_names(tokens, raw)
    if styles:
        stripped = _NON_INSTRUMENT.sub(' ', ' '.join(tokens))
        tokens = stripped.split()
    if 'tom' in tokens or 'talk' in tokens or 'off' in tokens:
        tokens = re.sub(r'\b(?:tom tom factory|sweet talk|off vocals?)\b', ' ', ' '.join(tokens)).split()
    if 'oh' in tokens and (raw.upper() == raw or tokens[0] == 'oh') and not re.match(r'oh \d+ [a-g] (?:min|maj)\b', ' '.join(tokens)):
        tokens.append('ohh')
    if 'ch' in tokens and (raw.upper() == raw or tokens[0] == 'ch'):
        tokens.append('chh')
    instrument_text = raw.replace('未来贝斯', '').replace('贝斯浩室', '')
    categories = tuple(dict.fromkeys(_lookup(tokens, instrument_text, _CATS)))
    extras = tuple(dict.fromkeys(item[0] for item in _lookup(tokens, raw, _TAGS)))
    if is_file and 'Full Mix' not in extras and (_KIT_MIX.search(raw) or (
            _MASTER.search(raw) and not categories and (_BPM.search(raw) or _TEMPO.search(raw) and _NOTE.search(raw)))):
        extras += ('Full Mix',)
    kind = ''
    if _SHOT.intersection(tokens) or '单次' in raw or '单发' in raw or 'ワンショット' in raw:
        kind = 'shot'
    elif _LOOP.intersection(tokens) or ('循环' in raw and '鼓组与循环' not in raw) or 'ループ' in raw:
        kind = 'loop'
    category = ''
    tags = []
    if categories:
        def priority(item):
            category, tag = item
            if tag == 'Beatbox':
                return 0
            if tag == '808' and any(cat in _DRUMS and cat != 'drums' for cat, _ in categories):
                # In '808 Snare', 808 identifies the drum machine.
                return 2
            if tag == 'Vocal' and 'vowel' in tokens and any(c in ('synth', 'bass') for c, _ in categories):
                # 'vowel_synth' / 'vowel_bass' uses a vocal-formant filter, not a singer.
                return 0
            if tag in ('Drums', 'Synth', 'FX', 'Top Loop'):
                return 1
            if tag in ('Kick', 'Vocal Chop', 'Open Hat', 'Closed Hat', 'Growl', 'Rim', 'Sub Bass', 'Riser', 'Spoken'):
                return 5
            if category in _DRUMS or tag in ('Piano', 'Guitar', 'Vocal', 'Bass', '808'):
                return 4
            return 3
        category, primary = max(categories, key=priority)
        # "Cymbals Close Hihats" names a subtype. Don't reclassify a
        # combined ride, crash or cymbal-and-hat stem as a single hat.
        if (is_file and primary == 'Cymbal' and ('hat', 'Hi-Hat') in categories
                and all(cat in ('hat', 'drums') or tag == 'Cymbal' for cat, tag in categories)
                and not {'and', 'n'}.intersection(tokens) and not re.search(r'[&+]', raw)):
            category, primary = 'hat', 'Hi-Hat'
        tags.append(primary)
        tags.extend(tag for cat, tag in categories if cat == category and tag != primary)
        # A vocal pad and an atmosphere pad should match a Pad filter while
        # retaining their more descriptive source instrument and style.
        if (is_file and category not in _DRUMS and category != 'synth'
                and ('synth', 'Pad') in categories):
            extras = ('Pad', *extras)
        if '808' in tokens and '808' not in tags:
            tags.append('808')
        if category == 'hat' and 'Open Hat' not in tags and 'Closed Hat' not in tags:
            if 'open' in tokens:
                tags.insert(0, 'Open Hat')
            if 'closed' in tokens or 'close' in tokens:
                tags.insert(0, 'Closed Hat')
    elif 'Full Mix' in extras:
        category = 'other'
    elif 'ambient' in tokens:
        category = 'ambient'
    elif is_file and re.fullmatch(
            r'[\d\W_]*(?:rainstorm|drizzle|beach|seaside|海边|大海|海岸|海滩|下雨|雨滴|雷雨)[\d\W_]*', raw, re.I):
        # Bare field recordings only. “Seaside” can also be the name of a preset.
        category = 'ambient'
        tags.append('Atmosphere')
    elif set(tokens).intersection(('melody', 'melodies', 'melodics', 'chord', 'chords', 'songstarter', 'songstarters')) or '旋律' in raw or ('melodic' in tokens and not styles):
        category = 'melody'
    elif any(t in tokens for t in ('fills', 'fill', 'rolls')):
        category = 'fill'
    elif any(t in tokens for t in ('phrases', 'hooks', 'harmonies', 'phrase', 'hook', 'harmony')):
        category = 'phrase'
    note, score, evidence = _name_notes(raw, category in _TONAL, is_file)
    explicit = _BPM.search(raw)
    bpm = round(float(explicit.group(1) or explicit.group(2))) if explicit else None
    if bpm and not (30 <= bpm <= 320):
        bpm = None
    possible = []
    if bpm is None:
        for match in _TEMPO.finditer(raw):
            number = int(match.group())
            if not 55 <= number <= 210:
                continue
            before, after = raw[:match.start()], raw[match.end():]
            if _BEFORE_TEMPO.search(before):
                continue
            if not after.strip() and not before.strip() and not is_file:
                continue
            if match.group().startswith('0'):
                continue
            paired = score and (_PAIR_BEFORE.search(before) or _PAIR_AFTER.match(after))
            if paired and (score >= 5 or category not in _DRUMS or kind == 'loop'):
                weight = 3
            elif (not before or before.endswith(('_', ' ', '-'))) and (after.startswith(('_', ' ', '-')) or (is_file and not after.strip())):
                weight = 2
            else:
                weight = 1
            possible.append((weight, number))
    candidate = max(possible, default=(0, None), key=lambda item: item[0])
    return category, kind, bpm, candidate, note, score, tuple(tags), extras, styles, evidence


def _songstarter_part(match):
    # In this series HH identifies Hip Hop. The part follows the title and
    # key, so neither HH nor a word like Ride in Joy Ride names a stem.
    genre, title, part = match.groups()
    hip_hop = genre.lower() in ('hh', 'hh chill')
    if not part:
        if not hip_hop:
            return None
        # A few parts precede the key instead of following it.
        if title.endswith(' 808'):
            return 'bass', ('808',)
        if ' - ' not in title:
            return 'synth', ()
        part = title.rpartition(' - ')[2]
    lower = part.lower()
    if lower in ('full', 'with bass', 'no bass'):
        return 'other', ('Full Mix',)
    if lower == 'no drums':
        return 'synth', ('Melody',)
    if lower == 'drums w bass':
        return 'drums', ('Drums', 'Bass')
    if lower in ('tops', 'drum tops', 'top drums'):
        return 'drums', ('Drums', 'Top Loop')
    stem = _segment(part, True)
    if stem[0] in ('', 'melody'):
        return 'synth', ()
    return stem[0], stem[6]


def _stem_instrument(parts, segments):
    """Read part labels separately from the kit name and the title of a loop."""
    name = parts[-1]
    lower = name.lower()
    first = segments[0]
    category, labels = first[0], first[6]
    if lower.startswith('kshmr_song_starter_') and _KIT_ARRANGEMENT.fullmatch(name):
        return 'other', ('Full Mix',)
    if (category in ('', 'melody', 'fill') or labels == ('Stab',)) and re.search(r'(?<![a-z])full[ _-]+orchestra(?![a-z])', lower):
        return 'orchestra', ('Orchestra', *labels)
    if re.search(r'(?<![a-z])harmonium(?![a-z])', lower) and (category in ('', 'melody') or lower.startswith('kshmr harmonium ')):
        return 'keys', ('Harmonium', 'With Claps') if 'w claps' in lower else ('Harmonium',)
    if (len(parts) > 1 and parts[-2].casefold() in ('bass', 'guitar bass') and
            re.search(r'(?<![a-z0-9])(?:guitar|gtr)[ ._-]+bass(?![a-z0-9])', lower)):
        return 'bass', ('Bass Guitar', 'Bass')
    if re.search(r'(?<![a-z])truck[ _-]+horns?(?![a-z])', lower):
        return 'fx', ('Foley', 'Vehicle')
    if len(parts) > 1 and parts[-2].casefold() == 'color ir shots' and 'color ir ' in lower:
        return 'other', ('Impulse Response',)
    if category in ('', 'melody'):
        if lower.startswith('au5_trance_progression_'):
            return 'synth', ('Synth', 'Chord')
        if re.search(r'(?<![a-z])melodic[ _-]+loop[ _-]+trance[ _-]+mod(?![a-z])', lower):
            return 'synth', ('Synth', 'Melody')
    if _STARDUST_PREFIX.match(name):
        # Test Press / Crystal Skies / Stardust. An independent SD still
        # denotes a snare, even in this pack.
        name = _STARDUST_PREFIX.sub('', name)
        clean = _segment(name, True)
        category, labels = clean[0], clean[6]
        if category != 'fx' and re.match(r'^(?:\d+_)?fx_', name, re.I):
            return 'fx', ('FX', *labels)
        if category == 'fx' and re.match(r'^(?:\d+_)?synth_fill_', name, re.I):
            return 'synth', ('Synth', *labels)
    if 'drum' in lower:
        # Dropgun's drum_full and drum_top fields precede the title. An
        # actual top percussion part keeps its more specific instrument.
        if (match := _DS_DRUM.match(name)) and not (_NO_KICK.search(name) or _BEAT_PAIR.search(name)):
            if match[1].lower() == 'full' and category != 'drums':
                return 'drums', ('Drums', 'Full Loop')
            if match[1].lower() == 'top' and category not in _DRUMS:
                return 'drums', ('Drums', 'Top Loop')
        if 'ohne' in lower and (match := _DRUM_OMISSION.search(name)):
            # 'ohne BD' omits the kick. 'ohne Bass' retains the kick.
            if match[1].lower() in ('bd', 'kick') or (len(parts) > 1 and parts[-2].lower().endswith('loop elements')):
                return 'drums', ('Drums', 'Top Loop')
            return 'drums', ('Drums',)
        if 'Foley' in labels and re.search(r'\bfoley drum loop(?: \d+ - \d{2,3}\s*bpm)? - full$', lower):
            return 'drums', ('Drums', 'Full Loop', 'Foley')
        if category == 'bass':
            if re.search(r'\btop drum loop - .+ - \d{2,3}\s*bpm$', lower):
                return 'drums', ('Drums', 'Top Loop')
            if re.search(r'\bdrum loop - \d{2,3}_trap n bass$', lower):
                return 'drums', ('Drums',)
            if re.search(r'_drum_loop_.+_plus_808$', lower):
                return 'drums', ('Drums', '808')
        # In 'Drum Loop - Tops - 174BPM - Tunnel Bass', only the field
        # before the tempo identifies the part. Bass is a title word.
        if match := _DRUM_PART.search(name):
            part = match[1].lower()
            tag = 'Full Loop' if part == 'full' else 'Top Loop' if part.startswith('top') else ''
            return 'drums', ('Drums', tag) if tag else ('Drums',)
        if 'Spoken' in labels and re.search(r'(?<![a-z])talking[ _-]+drums?(?![a-z])', lower):
            return 'perc', ('Talking Drum', 'Percussion')
        if 'Glitch' in labels and re.search(r'(?<![a-z])glitchy[ _-]+drums?[ _-]+loop', lower):
            return 'drums', ('Drums', 'Glitch')
        if (labels == ('Lead',) and 'drumsloop' in lower and len(segments) > 1
                and segments[1][0] == 'drums' and not re.search(r'(?<![a-z])(?:ld|lead)(?![a-z])', lower)):
            return 'drums', ('Drums',)
    if category in ('', 'kick', 'drums', 'melody', 'fill'):
        # Never promote an omitted instrument into its own hit. A separately
        # named hat or shaker in the same file is still useful evidence.
        parent_omits = len(parts) > 1 and _NO_KICK.fullmatch(parts[-2])
        if ('kick' in lower or 'bd' in lower) and _NO_KICK.search(expanded := _CAMEL.sub(' ', name)):
            clean = _segment(_NO_KICK.sub(' ', expanded), True)
            if clean[0] and clean[0] not in ('drums', 'melody', 'fill', 'phrase'):
                return clean[0], clean[6]
            if (parent_omits or clean[0] == 'drums' or _KIT_PART.search(name)
                    or any(seg[1] == 'loop' for seg in segments[:3])):
                return 'drums', ('Drums', 'Top Loop')
        elif parent_omits and category in ('', 'drums'):
            return 'drums', ('Drums', 'Top Loop')
        if 'kick' in lower and (match := _BEAT_PAIR.search(name)):
            kind = next((s[1] for s in segments if s[1]), '')
            if kind == 'loop' or (not kind and (
                    _KIT_PART.search(name) or 'drum' in lower or _BPM.search(name)
                    or ('&' in match[0] and match[0] == name)
                    or any('Stem' in s[7] or 'songstarter' in p.lower()
                           for s, p in zip(segments[:5], reversed(parts))))):
                return 'drums', ('Drums', 'Kick', match[1].title())
        if re.search(r'(?<![a-z])hats?loops?(?![a-z])', lower):
            return 'hat', ('Hi-Hat',)
        if re.search(r'(?<![a-z])(?:(?:lofi)?percs?loops?|precussion)(?![a-z])', lower):
            return 'perc', ('Percussion',)
    if category == 'vocal' and 'Spoken' in labels:
        clean = re.sub(r'(?<![a-z])(?:to[ _-]+talk[ _-]+about|no[ _-]+talking)(?![a-z])', ' ', name, flags=re.I)
        if clean != name:
            instrument = _segment(clean, True)
            return instrument[0], instrument[6]
    if category in ('', 'melody'):
        if match := re.search(r'(?<![a-z])(sitar|tanpura|tumbi)(?![a-z])', lower):
            return 'guitar', (match[1].title(),)
        if (re.search(r'(?<![a-z])(?:santur|santoor)(?![a-z])', lower)
                and not any(s[0] == 'fx' for s in segments[1:5])):
            return 'strings', ('Santoor',)
        kit = _KIT_PART.search(name)
        if kit and not category and (_KIT_LOOP_FULL.search(name) or (
                len(parts) > 1 and lower.lstrip('_') == parts[-2].lower() and first[4] and (first[2] or first[3][1]))):
            return 'other', ('Full Mix',)
        if kit and re.search(r'(?<![a-z])chrds?(?![a-z])', lower):
            return 'synth', ('Chord',)
        if ('Chord' in first[7] or 'Melody' in first[7]) and (
                kit or any(_PART_FOLDER.fullmatch(part) for part in parts[-3:-1])):
            # A vocal pack can contain instrumental stems. Keep an explicit
            # piano, guitar or vocal subfolder ahead of the generic fallback.
            folder = next((i for i, s in enumerate(segments[1:], 1) if s[0] not in ('', 'melody', 'phrase', 'fill')), 0)
            if folder and segments[folder][0] == 'vocal' and (folder > 1 or segments[folder][8]):
                return 'synth', ()
    return category, labels


def _category_segments(parts, segments):
    """Resolve ambiguous instrument words without changing tempo, key or kind."""
    first = segments[0]
    if parts[-1].lower().startswith('kshmr ') and (match := _SONGSTARTER.fullmatch(parts[-1])):
        if stem := _songstarter_part(match):
            # An identically titled folder can leak the wrong instrument
            # back into the tags even after the file's part was resolved.
            rest = 2 if len(parts) > 1 and _SONGSTARTER.fullmatch(parts[-2]) else 1
            return [(stem[0], *first[1:6], stem[1], *first[7:]), *segments[rest:]]
    category, labels = _stem_instrument(parts, segments)
    if (category, labels) != (first[0], first[6]):
        first = (category, *first[1:6], labels, *first[7:])
        segments = [first, *segments[1:]]
    if first[0] == 'keys' and first[6] == ('Bell',) and _PACK_PREFIX.match(parts[-1]):
        # A repeated pack name can precede both a folder and a file. A real
        # bell, or an ambiguous stem with no local instrument, stays a bell.
        stem = _PACK_PREFIX.sub('', parts[-1])
        words = _WORD.findall(_CAMEL.sub(' ', stem).lower())
        if any(cat == 'keys' for cat, _ in _lookup(words, stem, _CATS)):
            return segments
        name = _segment(stem, True)
        if name[1] == 'loop' and re.match(r'^(?:drums?[ _-]+loops?|tops?)(?![a-z])', stem, re.I):
            labels = ('Drums', 'Top Loop') if words[0].startswith('top') else ('Drums',)
            return [('drums', *first[1:6], labels, *first[7:]), *segments[1:]]
        if len(segments) < 2:
            return segments
        folder = _segment(_PACK_PREFIX.sub('', parts[-2]), False)
        generic = ('', 'melody', 'phrase', 'fill')
        category = folder[0] if name[0] in generic else name[0]
        if category not in (*generic, 'keys') and (
                _PACK_PREFIX.match(parts[-2]) or name[0] == folder[0] == 'drums'):
            return [name, folder, *segments[2:]]
    if first[0] and first[0] != 'vocal' and first[1] != 'loop' and (
            any(_VOICE_PACK.search(p) for p in parts[:-1])
            or any(re.search(r'\bpre[ _-]?drop vocals?\b', p, re.I) for p in parts[-4:-1])):
        return [('vocal', *first[1:6], ('Vocal',), *first[7:]), *segments[1:]]
    # A crowd effect triggered on each kick can have a strong pulse without
    # containing a kick. Let the audio determine whether it really loops.
    if first[0] == 'kick' and _CROWD_PULSE.search(parts[-1]):
        return [('fx', *first[1:6], ('FX',), *first[7:]), *segments[1:]]
    if first[0] in ('fx', 'hat', 'kick') and re.search(r'vo[cx]', parts[-1], re.I):
        # In a named vocal phrase, "rise" and "ohh" can be lyrics. Keep the
        # instrument if an independent word such as "riser" or "hat" remains.
        tokens = _WORD.findall(_CAMEL.sub(' ', parts[-1]).lower())
        if _LYRIC_WORDS.intersection(tokens) and {'vocal', 'vocals', 'vox'}.intersection(tokens):
            words = [word for word in tokens if word not in _LYRIC_WORDS]
            if 'Hook' in first[7] and ' kicks in lead ' in (' ' + ' '.join(tokens) + ' '):
                # Lead is the singer's part after a lyric ending in “kicks in”.
                words.remove('lead')
            labels = set(_lookup(words, parts[-1], _CATS))
            if labels and all(cat == 'vocal' for cat, _ in labels) and (
                    {'Phrase', 'Harmony', 'Hook'}.intersection(first[7])
                    or ('ohh' in tokens and (first[1] == 'shot' or {'vowel', 'vowels'}.intersection(tokens)))
                    or any(tag in ('Shout', 'Adlib') for _, tag in labels)):
                vocal = _segment(' '.join(words), True)
                if vocal[0] == 'vocal':
                    return [(vocal[0], *first[1:6], vocal[6], *first[7:]), *segments[1:]]
    return segments


def _path_segments(path):
    parts = [p for p in os.fspath(path).replace('\\', '/').split('/')[-12:] if p and not p.endswith(':')] or ['']
    parts[-1] = os.path.splitext(parts[-1])[0]
    return parts, [_segment(part, i == 0) for i, part in enumerate(reversed(parts))]


def _named_key(segments):
    """Return the winning spelling and whether it carries a known mode."""
    pitches = (s for s in segments if s[4])
    chosen = next(pitches, None)
    if chosen is None:
        return None, False
    if chosen[9] == 'mode':
        return chosen[4], True
    # Parent folders may repeat a stem's major key. A different pitch, a
    # minor signature or a mapped octave cannot imply major on that stem.
    parent = next(pitches, None)
    return chosen[4], bool(chosen[9] == 'pitch' and parent and parent[4] == chosen[4] and parent[9] == 'mode')


def key_mode(path, key, source):
    if not key:
        return False
    if source == 'user':
        return True
    if source != 'name':
        return False
    named, explicit = _named_key(_path_segments(path)[1])
    return explicit and key == named


def _metadata(path):
    parts, segments = _path_segments(path)
    kind = next((seg[1] for seg in segments if seg[1]), '')
    bpm = next((seg[2] for seg in segments if seg[2]), None)
    multisample = (segments[0][0] in _TONAL and not segments[0][1] and _VELOCITY.search(parts[-1]))
    if multisample:
        # A mapped piano key is independent of the host project's tempo.
        kind, bpm = 'shot', segments[0][2]
    elif bpm is None:
        for seg in segments[:4]:
            weight, val = seg[3]
            if (weight == 3 and (kind != 'shot' or seg[5] >= 5 and seg[0] not in _DRUMS)
                or weight >= 1 and kind == 'loop'
                or weight == 2 and seg[0] in (_TONAL | {'vocal', 'drums'})):
                bpm = val
                break
    # A named note in a sample file takes precedence over its construction kit.
    key, _ = _named_key(segments)
    offset = '+' in parts[-1] and _HALF_SHARP.search(unicodedata.normalize('NFKC', parts[-1]))
    styles, _ = _resolve_styles(parts, segments)
    segments = _category_segments(parts, segments)
    category = next((seg[0] for seg in segments if seg[0] and seg[0] not in ('melody', 'phrase', 'fill')), '')
    tags = []
    if not category:
        fallback = next((seg[0] for seg in segments if seg[0]), '')
        category = {'melody': 'synth', 'phrase': 'synth', 'fill': 'drums'}.get(fallback, 'other')
        # Numbered exhaust effects are often copied out of FX folders.
        # A labelled kick, vocal, or full mix always takes precedence.
        if category == 'other' and _NUMBERED_EXHAUST.search(parts[-1]):
            category = 'fx'
            tags.append('FX')
        elif category == 'other' and 'Build Up' in segments[0][7]:
            category = 'fx'
    for i, seg in enumerate(segments):
        if seg[0] == category:
            tags.extend(seg[6])
        if i <= 2 or seg[0] == category:
            tags.extend(tag for tag in seg[7] if not i or tag not in ('Demo', 'Full Mix'))
    return dict(category=category, kind=kind or 'shot', bpm=bpm, key=key,
                bpm_source='name' if bpm else '', key_source='offset' if offset else 'name' if key else '',
                tags=list(dict.fromkeys(tags))[:8], styles=list(styles)), bool(kind)


def hints(path: str) -> dict:
    """Return fast path-based metadata without opening or statting the file."""
    return _metadata(path)[0]


def _decode(path):
    """Peak overview uses every channel. For long recordings sample each bin."""
    with open_read(path) as f:
        n, rate, ch = len(f), f.samplerate, f.channels
        if n <= 0 or not 1 <= ch <= 128 or not 1 <= rate <= 16_777_216:
            raise ValueError('空音频或无效的音频参数')
        count = min(n, 16 * rate, 1_280_000, 4_000_000 // ch)
        data = f.read(count, dtype='float32', always_2d=True)
        if not len(data):
            raise ValueError('音频文件没有可解码的数据')
        if f.subtype in ('FLOAT', 'DOUBLE', 'VORBIS', 'MPEG_LAYER_III') and not np.isfinite(data).all():
            np.nan_to_num(data, copy=False, nan=0, posinf=0, neginf=0)
        peaks = np.zeros(240, dtype=np.float32)
        if n <= len(data):
            edges = np.arange(240) * n // 240
            if n < 240:
                peaks[:] = np.abs(data).max(axis=1)[edges]
            else:
                peaks[:] = np.maximum.reduceat(np.abs(data.ravel()), edges * ch)
        else:
            edges = [i*n//240 for i in range(241)]
            for i, (lo, hi) in enumerate(zip(edges, edges[1:])):
                if hi <= len(data):
                    piece = data[lo:hi]
                else:
                    take = min(hi - lo, 16384, 262144 // ch)
                    start = lo + (hi - lo - take) // 2
                    if f.tell() != start:
                        f.seek(start)
                    piece = f.read(take, dtype='float32', always_2d=True)
                if len(piece):
                    peaks[i] = np.abs(piece).max()
            np.nan_to_num(peaks, copy=False, nan=0, posinf=0, neginf=0)
        top = float(peaks.max())
        if top > 0:
            peaks /= top
        # Select one real channel to preserve phase-inverted stereo signals.
        if ch == 1:
            mono = data[:, 0]
        else:
            levels = np.abs(data[::8]).max(axis=0)
            if not levels.max() and top > 0:
                levels = np.abs(data).max(axis=0)
            mono = data[:, int(np.argmax(levels))]
        return n / rate, rate, ch, np.rint(peaks * 255).astype('uint8').tolist(), mono.copy()


def _tempo(x, rate, duration, loop):
    if duration < 1.05:
        return None
    step = max(1, round(rate / 200))
    y = x[:len(x)//step*step].reshape(-1, step)
    env = np.sqrt(np.mean(y*y, axis=1))
    if len(env) < 100 or env.max() < 1e-5:
        return None
    # Compare adjacent 15 ms windows. A local baseline prevents the energy
    # floor in speech or steady noise from creating a spurious periodicity.
    env = np.convolve(env, [.33, .34, .33], mode='same')
    onset = np.maximum(0, env - np.pad(env[:-4], (4, 0)))
    onset = np.maximum(0, onset - np.convolve(onset, np.ones(25)/25, mode='same'))
    if onset.max() < env.max() * .08:
        return None
    onset[onset < onset.max() * .10] = 0
    idx = np.flatnonzero((onset >= onset.max() * .21) & (onset >= np.roll(onset, 1)) & (onset > np.roll(onset, -1)))
    if len(idx) < 3 or np.count_nonzero(np.diff(idx) > .065*rate/step) < 2:
        return None
    smooth = np.convolve(onset, [1.,2.,3.,4.,3.,2.,1.], mode='same')
    smooth -= smooth.mean()
    ac = np.correlate(smooth, smooth, 'full')[len(smooth)-1:]
    ac /= ac[0]
    lags = np.arange(round(60*rate/step/202), min(len(ac)//2, round(60*rate/step/62)))
    if len(lags) < 2:
        return None
    bpms = 60*rate/step/lags
    bars = np.log2(bpms * duration / 60)
    alignment = np.maximum(0, 1 - np.abs(bars - np.rint(bars)) * 30)
    scores = ac[lags] * (1 + alignment * (.65 if loop else .19))
    lag = int(lags[scores.argmax()])
    aligned = alignment[lag-lags[0]] > .65
    required = (.22 if aligned else .30) if loop else (.35 if aligned else .50)
    if ac[lag] < required or (not loop and ac[2*lag] < .16 and ac[lag] < .65):
        return None
    a, b, c = ac[lag-1:lag+2]
    delta = .5 * (a-c)/(a-2*b+c) if a+c < 2*b else 0
    tempo = 60 * rate / step / (lag + max(-.5, min(.5, delta)))
    grid = 60 * 2 ** round(math.log2(duration*tempo/60)) / duration
    if abs(grid - tempo) < max(1.2, tempo * .014):
        tempo = grid
        # Only resolve a half-time ambiguity when both pulse rates have
        # evidence. An isolated click track retains its original tempo.
        if loop and tempo < 85:
            alt = round(lag / 2)
            if ac[alt-1:alt+2].max() >= .12:
                tempo *= 2
    elif loop:
        # A synced loop marking plus whole bars and an exact integer tempo
        # can disambiguate a syncopated third or sixth subdivision.
        candidate = 60 * 2 ** round(math.log2(duration*120/60)) / duration
        alt = round(60*rate/step/candidate)
        if (abs(candidate-round(candidate)) < .04 and alt+1 < len(ac)
                and ac[alt-1:alt+2].max() > .12):
            tempo = candidate
    return int(round(tempo))


@lru_cache(maxsize=32)
def _window(size):
    return np.hanning(size).astype('float32')


def _downsample(x, rate, target):
    stride = max(1, rate//target)
    if stride == 1:
        return x, float(rate)
    return x[:len(x)//stride*stride].reshape(-1, stride).mean(axis=1), rate/stride


_NO_AUDIO_VOCAL = re.compile(
    r'(?<![a-z])(?:sound|cool|special|jam|rolling|sampler|synth|bass|water|rain|wind|bird|nature|'
    r'texture|ambient|hitech|crop|freeze|preset|serum|vital|massive|acid|pluck|pad|arp|chord|melod|'
    r'glitch|foley|noise|fx|sfx|loop|stem|kit|beat|perc|drum|guitar|piano|bell|string|flute)(?![a-z])'
    r'|流水|水声|雨声|风声|鸟鸣|自然|环境|氛围|纹理|合成|采样|效果|乐器|旋律|和弦', re.I)


def _infer_category(x, rate, filename, path=''):
    """Recognize a few strong acoustic signatures in otherwise unlabeled files."""
    if rate < 4000 or len(x) < rate*.04:
        return 'other', []
    y, fs = _downsample(x, rate, 8000)
    size = round(fs*.042)
    frames = y[:len(y)//size*size].reshape(-1, size)
    if not len(frames):
        return 'other', []
    energy = np.sum(frames*frames, axis=1)
    active = np.flatnonzero(energy > .012*energy.max())
    if not len(active):
        return 'other', []
    selected = active[np.linspace(0, len(active)-1, min(48, len(active)), dtype=int)]
    f = frames[selected].copy()
    f -= f.mean(axis=1, keepdims=True)
    n = 1 << math.ceil(math.log2(size*2))
    spec = np.abs(np.fft.rfft(f, n, axis=1))**2
    total = float(spec.sum())
    if total < 1e-7:
        return 'other', []
    low = float(spec[:, :round(n*88/fs)].sum())/total
    mid = float(spec[:, round(n*140/fs):round(n*3200/fs)].sum())/total
    bright = float(spec[:, round(n*2700/fs):].sum())/total
    span = (1+active[-1]-active[0])*size/fs
    if low > .70:
        if span < .42 and active[0] == 0 and energy.argmax() == 0 and energy[-1] < .08*energy.max():
            return 'kick', ['Kick']
        if span > .48:
            return 'bass', ['Sub Bass']
    if bright > .68 and span < .35 and active[0] == 0 and energy.argmax() <= 1 and energy[-1] < .03*energy.max():
        return 'hat', ['Hi-Hat']
    # Speech needs both articulated, changing pitch and limited sub-bass.
    # Never stamp instrumental/sound-design/nature folders as vocal from acoustics alone.
    check_text = path or filename
    if len(active) >= 8 and low < .05 and mid > .76 and not _NO_AUDIO_VOCAL.search(check_text):
        ac = np.fft.irfft(spec, axis=1)
        ac /= np.maximum(ac[:, :1], 1e-9)
        lo, hi = round(fs/420), round(fs/80)
        corr = ac[:, lo:hi]
        voiced = corr.max(axis=1) > .42
        ratio = voiced.mean()
        if .40 <= ratio < .88:
            pitch = fs / (lo + corr[voiced].argmax(axis=1))
            variation = pitch.std() / pitch.mean()
            if variation > .20 and np.median(pitch) < 310:
                return 'vocal', ['Vocal']
    return 'other', []


def _pitch(x, rate, category):
    if len(x) < rate * .12 or rate < 3000:
        return None
    y, fs = _downsample(x, rate, 10000)
    size = min(len(y), round(.36*fs))
    count = min(12, 1 + int(math.ceil((len(y)-size) / (.24*fs))))
    starts = np.linspace(0, len(y)-size, count, dtype=int)
    frames = np.stack([y[i:i+size] for i in starts])
    frames -= frames.mean(axis=1, keepdims=True)
    windowed = frames * _window(size)
    nfft = 1 << math.ceil(math.log2(size*2))
    mag = np.abs(np.fft.rfft(windowed, n=nfft, axis=1))
    mag[:, :math.ceil(nfft*29/fs)] = 0
    mag[:, round(nfft*1650/fs):] = 0
    if mag.max() < .01:
        return None
    chroma = np.zeros(12)
    valid = 0
    threshold = mag.max() * .16
    for m in mag:
        k = int(m.argmax())
        if m[k] < threshold:
            continue
        power = m*m
        if power[k] < power.sum() * (.043 if category in _TONAL else .073):
            continue
        a,b,c = m[k-1:k+2]
        delta = .5*(a-c)/(a-2*b+c) if 2*b > a+c else 0
        midi = 69 + 12*math.log2((k+delta)*fs/nfft/440)
        if abs(midi-round(midi)) > .35:
            continue
        chroma[round(midi)%12] += float(m[k])
        valid += 1
    if valid < max(1, math.ceil(count*.22)) or chroma.max() < .63 * chroma.sum():
        return None
    return _NOTES[int(chroma.argmax())]


def analyze(path: str, *, with_character=False) -> dict:
    """Analyze one audio file. I/O errors propagate to the scan job."""
    result, explicit_kind = _metadata(path)
    duration, rate, channels, wave, mono = _decode(path)
    if with_character:
        from character import describe
        result['character'] = describe(mono, rate, duration)
    result.update(duration=duration, rate=rate, channels=channels, wave=wave)
    category = result['category']
    peak = float(np.abs(mono).max())
    if peak < 1e-5 or rate > 768000:
        return result
    mono /= peak
    if category == 'other' and not {'Full Mix', 'Impulse Response'}.intersection(result['tags']):
        category, labels = _infer_category(mono, rate, os.path.basename(path), path)
        if category != 'other':
            result.update(category=category, tags=list(dict.fromkeys(labels + result['tags']))[:8])
    if not result['bpm'] and not explicit_kind and duration >= 1.5:
        # Confirm a bare tempo number in the filename when duration aligns cleanly to whole bars.
        _, segs = _path_segments(path)
        for seg in segs[:2]:
            cand = seg[3][1]
            if cand and 55 <= cand <= 210:
                beats = duration * cand / 60
                if beats >= 3.85 and abs(beats/4 - round(beats/4)) < .035:
                    result.update(bpm=cand, bpm_source='name', kind='loop')
                    break
    detect_pulse = category not in {'vocal', 'ambient', 'fx'} or (
        category == 'fx' and _CROWD_PULSE.search(os.path.basename(path)))
    if not result['bpm'] and (result['kind'] == 'loop' or not explicit_kind and detect_pulse):
        bpm = _tempo(mono, rate, duration, result['kind'] == 'loop')
        if bpm:
            result.update(bpm=bpm, bpm_source='audio')
    if not explicit_kind and result['bpm']:
        beats = duration * result['bpm'] / 60
        if beats >= 3.8 and abs(beats/4 - round(beats/4)) < .035:
            result['kind'] = 'loop'
    if not result['key'] and result['key_source'] != 'offset' and category not in _DRUMS | {'fx', 'ambient'}:
        if category != 'vocal' or result['kind'] == 'loop':
            note = _pitch(mono, rate, category)
            if note:
                result.update(key=note, key_source='audio')
    return result
