"""Part requests refine the existing signals index without changing the library.

Category/role are coarse hints. A drum stem must name one instrument, and
neither the other labels nor its measured spectrum should contradict it.
The measurements alone never assign an instrument, style, or musical key.
"""
import re
import unicodedata

from character import shape


# Narrow categories by their existing index before reading the names of finalists.
_FAMILIES = {
    'kick': ('kick',), 'snare': ('snare', 'rim'), 'clap': ('clap', 'snap'),
    'hat': ('hat', 'openhat', 'closedhat'), 'cymbal': ('cymbal', 'ride', 'crash'),
    'perc': ('perc', 'shaker', 'tambourine', 'tom', 'conga', 'bongo', 'cowbell'),
    'drums': ('groove', 'top', 'fill'),
}
_CATEGORY = {p: c for c, parts in _FAMILIES.items() for p in parts}
DRUM_PARTS = frozenset(_CATEGORY)
FX_PARTS = frozenset(('ambient', 'texture', 'foley'))
PARTS = DRUM_PARTS | FX_PARTS

# The same short names serve search input and clip labels. Underscores,
# hyphens, case and consecutive spaces in user input are insignificant.
_NAMES = {
    'kick': 'kicks kickdrum kickdrums bassdrum bd bds kik 底鼓 大鼓 踢鼓 キック',
    'snare': 'snares snr snrs sd 军鼓 小鼓 斯内尔 スネア',
    'clap': 'claps handclap handclaps 拍手 掌声 クラップ',
    'snap': 'snaps fingersnap fingersnaps 响指',
    'rim': 'rims rimshot rimshots sidestick crossstick 边击 鼓边 边鼓',
    'hat': 'hats hihat hihats hhat hhats highhat highhats hh 踩镲 踩钹 ハイハット',
    'openhat': 'openhats openhihat openhihats hatopen hatsopen hihatopen hihatsopen ohh ophh 开镲 开踩镲 开钹',
    'closedhat': 'closedhats closedhihat closedhihats closehat closehihat hatclosed hatsclosed hihatclosed hihatsclosed hatclose hihatclose chh clhh 闭镲 闭踩镲 闭钹',
    'shaker': 'shakers shake shakes shkr maraca maracas 沙锤 沙槌 沙蛋 蛋沙 砂锤 砂槌 シェイカー',
    'tambourine': 'tambourines tamb tambs tamborine tamborines 铃鼓 手铃鼓',
    'ride': 'rides ridecymbal 叮叮镲 节奏镲', 'crash': 'crashes crashs crashcymbal 吊镲 强音镲',
    'cymbal': 'cymbals cym cyms cymb splash splashes 镲片 铜钹 钹 シンバル',
    'tom': 'toms tomtom tomtoms 通鼓 嗵鼓 桶鼓', 'conga': 'congas 康加鼓 康佳鼓',
    'bongo': 'bongos 邦戈鼓 邦戈', 'cowbell': 'cowbells 牛铃',
    'perc': 'percussion percussions percussionloop percs percus 打击乐 打击音',
    'top': 'tops toploop toploops drumtop drumtops nokick kickless 无底鼓 上层节奏',
    'groove': 'drums drumloop drumloops fulldrums fullbeat 完整鼓组 鼓组 鼓循环 鼓点',
    'fill': 'fills drumfill drumfills roll rolls 加花 过门 过门鼓 滚奏',
    'ambient': 'ambience ambiences ambiance ambiances atmo atmos atmosphere atmospheres atmospheric soundscape soundscapes drone drones nature forest rain rainfall rainstorm drizzle water stream river wind breeze bird birdsong ocean sea wave waves shore beach seaside seagull underwater tide surf 氛围 氛围音 环境音 环境声 自然 森林 雨声 下雨 雨滴 雷雨 水声 流水 风声 鸟鸣 海浪 海边 大海 海岸 海滩',
    'texture': 'textures beds fieldrecording fieldrecordings vinylcrackle 纹理 质感 水滴 黑胶',
    'foley': 'foleys 拟音 拟声音效',
}
_ALIAS = {word: part for part, names in _NAMES.items() for word in (part, *names.split())}


def normalize_part(value):
    if value is None or isinstance(value, str) and not value.strip():
        return ''
    if isinstance(value, str):
        key = re.sub(r'[\s_-]+', '', unicodedata.normalize('NFKC', value).casefold())
        if key in _ALIAS:
            return _ALIAS[key]
    raise ValueError('未知的部件筛选条件')


def part_sql(part, alias='s'):
    """Compose with the caller's tempo, kind, style, and availability filters."""
    part = normalize_part(part)
    if not part:
        return '1', []
    if not re.fullmatch('[A-Za-z_][A-Za-z_0-9]*', alias):
        raise ValueError('无效的数据表别名')
    if part == 'fill':
        categories, roles = tuple(_FAMILIES), ('fill',)
    elif part in ('top', 'groove'):
        categories, roles = ('drums',), (part,)
    elif part == 'shaker':
        # Older catalogues put Shake and Shkr in Drums or Other. Confirm
        # the actual instrument from the clip labels before returning it.
        categories = ('perc', 'drums', 'other', 'cymbal')
        roles = ('top', 'hit', 'unknown', 'groove')
    elif part == 'foley':
        categories, roles = ('perc', 'fx', 'ambient'), ('top', 'bed', 'accent')
    elif part in FX_PARTS:
        categories, roles = ('ambient', 'fx'), ('bed', 'accent')
    else:
        categories, roles = (_CATEGORY[part],), ('top', 'hit')
    where = [f"{alias}.category IN ({','.join('?' for _ in categories)})",
             f"{alias}.role IN ({','.join('?' for _ in roles)})"]
    if part in ('top', 'groove'):
        where.append(f"{alias}.kind='loop'")
    return '(' + ' AND '.join(where) + ')', [*categories, *roles]


# A genre, pack abbreviation, or omitted instrument can look like a stem.
_CLEAN = re.compile(
    r'\b(?:kshmr hh ss|tsp cs sd|(?:future|melodic|color|colour|drum(?: and| n)?|drumn) bass|bass house)\b')
_SPLIT = re.compile(r'(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])')
_SEPARATORS = re.compile('[^a-z\u3040-\u30ff\u3400-\u9fff]+')
_COMPOUND = re.compile(
    r'\b(?:bass drums?|hand claps?|finger snaps?|cow bells?|rim shots?|'
    r'(?:side|cross) sticks?|field recordings?|(?:open|closed?) (?:hi )?hats?|'
    r'(?:hi ?)?hats? (?:open|closed?)|hi(?:gh)? hats?|(?:op|cl) hh)\b')
_OMISSION = re.compile(
    r'\b(?:(?:no|without|ohne|w o) ?(?:bd|kicks?|snares?|claps?|(?:hi)?hats?|shaker?s?|percs?|drums?)|'
    r'(?:kick|drum) ?less)\b|(?:去掉|去除|不含|无|没有)(?:底鼓|踢鼓|军鼓|拍手|踩镲|沙锤|打击乐|鼓组)')
_NON_DRUM = re.compile(
    r'\b(?:bass(?:line)?|sub|synths?|guitars?|piano|chords?|vocals?|voices?|vox|chant|crowd|'
    r'beatbox|pads?|arps?|melody|melodic|lead|effects?|sfx|song ?starter|demo|preview|mixdown|'
    r'scratch loops?|reverb ?fx)\b'
    r'|人声|和弦|旋律|贝斯|吉他|钢琴|试听曲')
_COMBINED = re.compile(
    r'\b(?:kns|kick(?:n|and)?(?:snare|clap|bass|hat)s?|full(?: drums?| beat| mix| kit| loop)?|'
    r'combos?|combined|breakbeats?|tops? (?:loops?|w|with|and|plus)|drums? tops?|no ?kick|kick ?less|'
    r'(?:percs?|percussion) (?:with|and|plus|w)|(?:with|and|plus|w) (?:percs?|percussion|bass|hats?|foley))\b'
    r'|整套鼓|全鼓|组合鼓|混合鼓')
_OTHER_PERC = re.compile(r'\b(?:claves?|djembe|cajon|woodblocks?|timbales?|tabla|timpani|guiro)\b|木鱼')
_PARTIAL = re.compile(r'\b(?:kns|kick(?:n|and)?(?:snare|clap)s?|no ?tops?|topper|tops? loops?)\b')
_SHAKE_TITLE = re.compile(r'\b(?:milk shake|shake (?:it|the|and|down|your|that))\b')
_FOLEY_SHAKE = re.compile(r'\bshake the (?:bag|tool ?box)$')
_FULL_OPEN = re.compile(r'\bfull open(?:(?:hi)?hats?)?(?=(?: (?:dry|wet|bpm))*$)')
_WITH_DRUMS = re.compile(r'\b(?:(?:with|and|plus|(?<= )w) drums?|drums? (?:with|and|plus|w))\b')
# _words joins adjacent labels in either order (e.g. "hatsopen n close").
_HAT_WORD = r'(?:(?:hi)?hats?)?'
_MIXED_HAT = re.compile(
    rf'\b{_HAT_WORD}(?:open{_HAT_WORD} (?:and |n )?closed?|closed?{_HAT_WORD} (?:and |n )?open){_HAT_WORD}\b')
_MELODIC_FX = re.compile(
    r'\b(?:song ?starter|full mix|riser|sweep|transition|impact|drums?|vox|vocals?|'
    r'leads?|arps?|arpeggios?|melod(?:y|ies)|chords?|riffs?)\b|主旋律|琶音|和弦|人声')
_MIX_808 = re.compile(r'(?<![a-z])(?:kicks?[\W_]*(?:[+&]|and|with|plus)[\W_]*808|'
                      r'808[\W_]*(?:[+&]|and|with|plus)[\W_]*kicks?)', re.I)
_REJECT_TAGS = {'Demo', 'Full Mix', 'Impulse Response', 'Wavetable', 'Beatbox', 'Vocal', 'Adlib', 'Spoken'}
_SOLO = DRUM_PARTS - {'groove', 'fill', 'top'}
_NON_LATIN = re.compile('|'.join(sorted((k for k in _ALIAS if not k.isascii()), key=len, reverse=True)))


def _words(value):
    value = unicodedata.normalize('NFKC', value or '')
    if value.casefold() in _ALIAS:
        return value.casefold()
    value = value.replace('&', ' and ').replace('+', ' and ')
    value = _SEPARATORS.sub(' ', _SPLIT.sub(' ', value).casefold()).strip()
    value = _CLEAN.sub(' ', value)
    return _COMPOUND.sub(lambda m: m.group().replace(' ', ''), value)


def _labels(words):
    names = set(words.split()) | set(_NON_LATIN.findall(words))
    for label in tuple(names):
        if label.endswith(('loop', 'loops')):
            names.add(label.removesuffix('s').removesuffix('loop'))
    return {_ALIAS[k] for k in names if k in _ALIAS}


def _tags(value):
    if isinstance(value, str):
        return set(value.strip('|').split('|'))
    return set(value or ())


def _audible(sig, part, loop):
    """Use broad vetoes only. Low-end labels on drums often describe mixed beats."""
    if not sig:
        return True
    if part == 'kick':
        return sig.low >= (.28 if loop else .13) and sig.high < .22
    if part in ('hat', 'openhat', 'closedhat', 'shaker', 'tambourine', 'ride', 'crash', 'cymbal'):
        return sig.low < .08 and sig.high >= (.24 if loop else .1)
    if part in ('clap', 'rim', 'snap'):
        return sig.low < (.22 if loop else .35)
    if part == 'snare':
        return sig.low < (.57 if loop else .7)
    return True


def match_part(row, part):
    """Filter a signals candidate enriched with name, path and tags from clips."""
    if not isinstance(part, str) or part not in PARTS:
        part = normalize_part(part)
    if not part:
        return True
    if not isinstance(row, dict):
        row = dict(row)
    role, cat, loop = row.get('role'), row.get('category'), row.get('kind') == 'loop'
    tags = _tags(row.get('tags'))
    if role in ('skip', 'transition') or tags & _REJECT_TAGS:
        return False
    if part == 'fill':
        return role == 'fill' and cat in _FAMILIES
    if role == 'fill':
        return False
    name = _words(row.get('name'))
    sig = shape(row.get('data'))
    named = _labels(name)
    tagged = {_ALIAS[t.casefold().replace('-', '').replace(' ', '')] for t in tags
              if t.casefold().replace('-', '').replace(' ', '') in _ALIAS}
    if part in ('top', 'groove'):
        if not loop or role != part or cat != 'drums':
            return False
        if part == 'top':
            return 'Full Loop' not in tags and (not sig or sig.low < .4)
        return (not tags & {'Top Loop', 'Solo'} and not _OMISSION.search(name)
                and not _PARTIAL.search(name) and not (named | tagged) & {'kick', 'snare', 'clap'}
                and (not sig or sig.low > .08))
    if part in FX_PARTS:
        if part == 'foley':
            # Only remove the action phrase, preserving other instrument labels.
            if _FOLEY_SHAKE.search(name):
                if _COMBINED.search(name) or tagged & (_SOLO - {'perc'}) or _MELODIC_FX.search(name):
                    return False
                named = _labels(_FOLEY_SHAKE.sub('', name))
            return ('foley' in (named | tagged) and not named & (_SOLO - {'perc'})
                    and 'Full Loop' not in tags and not re.search(r'\b(?:with foley|songstarter|wavetable)\b', name))
        return (part in (named | tagged) and not named & _SOLO
                and not tags & {'Drums', 'Full Loop', 'Top Loop', 'Impact', 'Riser', 'Sweep',
                                'Melody', 'Chord', 'Arp', 'Lead', 'Riff'}
                and not _MELODIC_FX.search(name))
    if cat == 'hat':
        if _WITH_DRUMS.search(name):
            return False
        if _MIXED_HAT.search(name):
            named.update(('openhat', 'closedhat'))
        # "Full Open" is an articulation, but a separate full-kit label still vetoes it.
        if (_FULL_OPEN.search(name) and (named | tagged) & {'hat', 'openhat'}
                and not (named | tagged) & {'groove', 'top', 'fill'}):
            name = _FULL_OPEN.sub('openhat', name)
            named.add('openhat')
    if (tags & {'Full Loop', 'Top Loop', 'Bass', 'Sub Bass', 'Melody', 'Chord', 'Drum Fill'}
            or _NON_DRUM.search(name) or _OMISSION.search(name) or _COMBINED.search(name)):
        return False
    if loop and sig and sig.hits < 2 and part not in ('crash', 'cymbal'):
        return False
    if not _audible(sig, part, loop):
        return False
    if part == 'kick' and _MIX_808.search(row.get('name') or ''):
        return False
    if part == 'openhat' and re.search(r'\bopen (?:house|up)\b', name):
        return False
    if part == 'shaker' and re.search(r'\bshake\b', name):
        # "Shake the bag" describes a sound effect. Explicit shaker
        # recordings may also have a Foley tag from a shared collection.
        if 'foley' in (named | tagged) or _SHAKE_TITLE.search(name):
            return False
    specific = (named | tagged) & _SOLO
    if not named & (_SOLO - {'perc'}):
        # A mixed family folder (e.g. Kick & Snare) does not identify a
        # numbered take. A file explicitly labelled Snare in that folder can.
        folders = (row.get('path') or '').replace(chr(92), '/').rsplit('/', 3)
        for parent in reversed(folders[-3:-1]):
            folder = _words(parent)
            if _OMISSION.search(folder) or _COMBINED.search(folder):
                return False
            if part == 'shaker' and _SHAKE_TITLE.search(folder):
                return False
            specific |= _labels(folder) & _SOLO
            if not re.fullmatch(r'(?:one ?shots?|loops?|bpm|dry|wet|wav)?', folder):
                break
    if specific & {'openhat', 'closedhat'}:
        specific.discard('hat')
    if specific & {'ride', 'crash'}:
        specific.discard('cymbal')
    if specific & {'tom', 'conga', 'bongo', 'cowbell', 'shaker', 'tambourine'}:
        specific.discard('perc')
    if part == 'perc':
        return cat == 'perc' and not specific - {'perc'} and 'foley' not in (named | tagged)
    if _OTHER_PERC.search(name):
        return False
    if part == 'hat':
        return bool(specific) and specific <= {'hat', 'openhat', 'closedhat'}
    return specific == {part}
