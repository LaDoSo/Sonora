"""Arrangement-aware & intent-aware suggestions. All ranking happens on the local catalogue.

Exact results are credited only to the selected style. Smart mode may opt in
via supplement=True to fill remaining places with disclosed related genres
or unlabelled sounds. Acoustic resemblance affects rank, never a genre label.
"""
from collections import Counter, defaultdict
import heapq
from dataclasses import dataclass, field, replace
from functools import lru_cache
import json
import math
import os
import random
import re
import stat
import unicodedata

import arrangement as timeline
import nature
import palette
from catalog import SOUND_PLURALS, _compact_filters, _parse_search, electric_piano, filemeta
from character import shape
from guidance import details, kick_layer
from parts import FX_PARTS, DRUM_PARTS, match_part, normalize_part, part_sql
from sonic import _CATS, _GENRES, _TAGS
from stretch import RATE, _timing, semitones

GROUPS = {
    'drums': ('kick', 'snare', 'clap', 'hat', 'cymbal', 'perc', 'drums'),
    'bass': ('bass',),
    'melody': ('synth', 'keys', 'guitar', 'strings', 'brass', 'orchestra'),
    'vocal': ('vocal',), 'fx': ('ambient', 'fx'), 'other': ('other',),
}
ROLES = {
    'drums': ('groove', 'top', 'hit', 'fill', 'transition'),
    'bass': ('low', 'mid', 'fill'), 'melody': ('chords', 'arp', 'line', 'fill'),
    'vocal': ('chop', 'vox', 'voice'), 'fx': ('transition', 'accent', 'bed'),
    'other': ('unknown',),
}
TONAL = frozenset(('bass', 'melody', 'vocal'))
_NOTES = ('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B')


def _style_token(value):
    raw = unicodedata.normalize('NFKC', str(value or '')).casefold()
    if re.fullmatch(r'd[\s_-]*&[\s_-]*b', raw):
        return 'dnb'
    return ''.join(ch for ch in raw if ch.isalnum())


# Manual labels in origins retain their spelling, including on existing catalogues.
_STYLE_ALIASES = {}
_STYLE_FORMS = {}
_STYLE_PHRASES = set()
_EXTRA_DNB = dict.fromkeys(('d & b', '鼓打贝斯', '鼓贝斯', "d'n'b", "drum'n'bass"), ('Drum & Bass',))
for _table in (*_GENRES[:2], _EXTRA_DNB, {'heavy bass': ('Heavy Bass',)}):
    for _token, _labels in _table.items():
        _canonical = _labels[0].casefold()
        _forms = _STYLE_FORMS.setdefault(_canonical, set())
        for _form in (_token.replace('_', ' '), _canonical):
            _STYLE_PHRASES.add(_form)
            _STYLE_ALIASES[_style_token(_form)] = _canonical
            _forms.update(_form.replace(' ', sep) for sep in (' ', '', '-', '_'))


def _canonical_style(value):
    raw = str(value or '').strip()
    return _STYLE_ALIASES.get(_style_token(raw), raw.casefold()) if raw else ''


def _forms(labels):
    return sorted({form for label in labels for form in _STYLE_FORMS.get(label, (label,))})


# Use the same spellings as catalogue origins. Resolve longer phrases first
# and leave ambiguous instrument, nature and mood words to the normal parser.
_STYLE_PHRASES.difference_update(('ambient', 'jungle', 'chill', 'lofi', 'lo-fi', 'lo fi', 'breakbeat', 'breakbeats'))
_PROMPT_STYLES = re.compile('|'.join(
    r'(?<![a-z0-9])' + re.escape(form).replace(r'\ ', r'[\s_-]*') + r'(?![a-z0-9])'
    if form.isascii() else re.escape(form)
    for form in sorted(_STYLE_PHRASES, key=lambda s: (-len(s), s))))

# These mid-bass timbres are preferences. Unlike precise concepts such as
# rain, a sparse catalogue can still offer other sounds of the same role.
_MID_TONES = {
    tag: tuple(word for table in _CATS[:2] for word, labels in table.items()
               if labels == ('bass', tag))
    for tag in ('Growl', 'Wobble')
}
_MID_TONES['Neuro'] = ('neuro',)
_TONE_TERMS = tuple(t for terms in _MID_TONES.values() for t in terms)


# Producer natural-language intent rules (Chinese + English).
_NAME_TERMS = {phrase.replace(' ', ''): pattern for phrase, pattern in nature.NAME_PHRASES.items()
               if not phrase.endswith('s')}
_LOOP_EXCLUSIONS = {'toploop': 'top', 'drumloop': 'groove', '上层节奏': 'top', '鼓循环': 'groove'}
_INTENT_CATS = (
    ('keys', ('钢琴', '电钢', '键盘', '八音盒', '音乐盒', '风铃', '铃铛', '钟琴', '木琴', '马林巴',
              'piano', 'rhodes', 'wurli', 'keys', 'epiano', 'bell', 'bells', 'chime', 'windchime', 'musicbox', 'celesta', 'kalimba', 'mallet', 'organ', 'felt')),
    ('guitar', ('吉他', '木吉他', '电吉他', '尤克里里', 'guitar', 'gtr', 'acoustic guitar', 'ukulele')),
    ('strings', ('弦乐', '小提琴', '大提琴', '竖琴', '古筝', '二胡', '琵琶', '古琴', 'strings', 'violin', 'cello', 'harp', 'koto')),
    ('brass', ('管乐', '萨克斯', '小号', '长笛', '笛子', '铜管', '木管', 'brass', 'sax', 'trumpet', 'horn', 'flute')),
    ('synth', ('合成器', '铺底音色', '音垫', '主音', '拨弦', '琶音', '锯齿', 'synth', 'pad', 'lead', 'pluck', 'arp', 'supersaw')),
    ('bass', ('贝斯', '贝司', '低音', '808', '重低音', 'reese', 'bass', 'sub', *_TONE_TERMS)),
    ('vocal', ('人声', '女声', '男声', '歌声', '人声切片', '合唱', '对白', 'vocal', 'vox', 'voice', 'female', 'male', 'choir', 'acapella', 'chop', 'adlib', 'vocalchop')),
    ('ambient', ('氛围', '环境音', '环境声', '自然', '纹理', '质感', '黑胶', '篝火',
                 'ambient', 'ambience', 'atmo', 'atmosphere', 'texture', 'soundscape', 'drone', 'nature', 'vinyl', *nature.ALIASES)),
    ('fx', ('音效', '特效', '上升', '下落', '下降', '冲击', '撞击', '扫频', '转场', '故障', '噪声', '噪音', '倒放', '激光',
            'fx', 'sfx', 'riser', 'downlifter', 'impact', 'sweep', 'whoosh', 'transition', 'glitch', 'noise', 'reverse', 'laser')),
)
_INTENT_PARTS = (
    ('kick', ('底鼓', '大鼓', '踢鼓', 'kick', 'bd', 'junglekick')),
    ('snare', ('军鼓', '小鼓', 'snare', 'sd')),
    ('clap', ('拍手', '掌声', 'clap')),
    ('snap', ('响指', 'snap')),
    ('rim', ('边击', '鼓边', 'rim', 'rimshot')),
    ('openhat', ('开镲', '开踩镲', '开镲音', '开放踩镲', '开放式踩镲', 'openhat', 'open hat', 'open hi-hat', 'open hi hat', 'open hihat', 'ohh')),
    ('closedhat', ('闭镲', '闭踩镲', '闭合踩镲', '闭合式踩镲', 'closedhat', 'closed hat', 'closed hi-hat', 'closed hi hat', 'closed hihat', 'chh')),
    ('hat', ('踩镲', '踩钹', 'hihat', 'hi-hat', 'hi hat', 'hat', 'hh')),
    ('shaker', ('沙锤', '沙槌', 'shaker')),
    ('tambourine', ('铃鼓', 'tambourine', 'tamb')),
    ('crash', ('吊镲', 'crash')),
    ('ride', ('叮叮镲', 'ride')),
    ('cymbal', ('镲片', '铜钹', 'cymbal')),
    ('tom', ('通鼓', '桶鼓', 'tom')),
    ('perc', ('打击乐', '打击音', '手鼓', 'perc', 'percussion')),
    ('top', ('高频节奏', '上层节奏', '无底鼓', 'top loop', 'toploop', 'nokick', 'kickless')),
    ('groove', ('完整鼓组', '鼓循环', '鼓组', '鼓点', 'drum loop', 'drumloop', 'full drum', 'groove', 'breakbeat')),
    ('fill', ('加花', '过门', '滚奏', 'fill', 'roll')),
    ('foley', ('拟音', '拟声', 'foley')),
    ('texture', ('纹理', '质感', 'texture')),
    ('ambient', ('氛围', '环境音', '环境声', '自然', 'ambient', 'ambience', 'atmosphere', 'atmo',
                 'soundscape', 'drone', 'nature', *nature.ALIASES)),
)
# Specific sub-concepts expand to bilingual search terms and enforce sub-concept priority!
_INTENT_CONCEPTS = (
    (('风铃', '铃铛', '钟琴', '八音盒', '音乐盒', 'bell', 'bells', 'chime', 'chimes', 'windchime', 'glock', 'celesta', 'musicbox'),
     ('bell', 'chime', 'windchime', 'glock', 'celesta', 'musicbox', 'music box', '风铃', '铃铛', '钟琴', '八音盒')),
    (('钢琴', 'piano', 'felt'), ('piano', 'pianoforte', 'felt', '钢琴')),
    (('电钢', 'rhodes', 'epiano', 'wurli'), ('rhodes', 'epiano', 'electric piano', 'wurli', '电钢')),
    *(((key,), (key,)) for key in (*nature.ALIASES, *_NAME_TERMS)),
    (('自然', 'nature'), ('forest', 'nature', 'jungle', 'woods', '森林', '自然')),
    (('黑胶', 'vinyl', 'crackle'), ('vinyl', 'crackle', '黑胶')),
    (('808',), ('808',)),
    (('reese',), ('reese',)),
    (('上升', '铺垫', 'riser', 'uplift', 'upsweep'), ('riser', 'rise', 'uplift', 'upsweep', 'sweep up', '上升')),
    (('下落', '下降', 'downlifter', 'downsweep'), ('downlifter', 'downlift', 'downsweep', 'downer', '下落', '下降')),
    (('撞击', '冲击', 'impact', 'boom', 'slam'), ('impact', 'boom', 'slam', 'hitfx', '撞击', '冲击')),
    (('倒放', '反转', 'reverse', 'reversed'), ('reverse', 'reversed', 'rev', '倒放', '反转')),
    (('拨弦', 'pluck', 'plucked'), ('pluck', 'plucked', 'plucky', '拨弦')),
    (('锯齿', 'supersaw', 'saw'), ('supersaw', 'saw', 'sawtooth', '锯齿')),
    (('音垫', 'pad', 'pads'), ('pad', 'pads', '铺底', '音垫')),
    (('女声', 'female'), ('female', 'woman', 'girl', '女声')),
    (('男声', 'male'), ('male', 'man', 'boy', '男声')),
    (('合唱', 'choir', 'choral'), ('choir', 'choral', '合唱')),
    (('小提琴', 'violin'), ('violin', '小提琴')),
    (('大提琴', 'cello'), ('cello', '大提琴')),
    (('竖琴', 'harp'), ('harp', '竖琴')),
    (('古筝', 'guzheng'), ('guzheng', '古筝')),
    (('笛子', '长笛', 'flute'), ('flute', 'dizi', 'shakuhachi', '笛')),
    (('萨克斯', 'sax'), ('sax', 'saxophone', '萨克斯')),
)
_MOOD_POSITIVE = {
    'atmospheric': ('ambient', 'atmos', 'ethereal', 'dreamy', 'airy', 'lush', 'spacey', '氛围', '空灵'),
    'warm': ('warm', 'soft', 'gentle', 'mellow', 'lush', 'dreamy', 'analog', 'tape', 'acoustic', '温暖', '柔和'),
    'bright': ('bright', 'crisp', 'clean', 'airy', 'high', 'sparkle', 'shimmer', 'glass', 'clear', 'thin', '清脆', '明亮', '干净'),
    'heavy': ('heavy', 'punch', 'punchy', 'deep', 'fat', 'thick', 'hard', 'sub', 'thump', 'tight', '厚重', '重'),
    'dark': ('dark', 'moody', 'deep', 'eerie', 'minor', 'evil', 'ominous', '阴暗', '暗'),
    'dirty': ('dirty', 'distort', 'fuzz', 'crunch', 'grit', 'crush', 'lofi', 'vinyl', 'tape', 'noisy', '失真'),
    'glitch': ('glitch', 'granular', 'stutter', 'chop', 'micro', 'scatter', '故障', '颗粒'),
    'short': ('short', 'dry', 'tight', 'snap', 'thin', 'click', '短', '干'),
    'long': ('long', 'wet', 'reverb', 'wash', 'tail', 'pad', 'ambien', 'drone', '长', '湿'),
}
_MOOD_CONFLICT = {
    'warm': ('harsh', 'aggressive', 'brutal', 'scream', 'screech', 'distort', 'dirty', 'evil', 'heavy', 'metal'),
    'bright': ('low', 'dark', 'dirty', 'muddy', 'muffled', 'dull', 'sub', 'distort', 'fuzzy', 'lofi'),
    'heavy': ('thin', 'tiny', 'weak', 'whisper', 'soft', 'gentle'),
    'short': ('long', 'pad', 'drone', 'ambient', 'wash', 'reverb'),
}
_INTENT_ROLES = (
    ('chords', ('和弦', '铺底', '音垫', 'chord', 'chords', 'pad', 'pads', 'harmony')),
    ('arp', ('琶音', '序列', 'arp', 'arpeggio', 'sequence')),
    ('line', ('主旋律', '旋律', '主音', '独奏', 'melody', 'lead', 'riff', 'hook', 'solo', 'pluck')),
    ('low', ('重低音', '次低音', '808', 'sub', 'reese', 'low bass')),
    ('mid', ('中频贝斯', 'mid bass', 'midbass', *_TONE_TERMS)),
    ('chop', ('人声切片', '切片', 'chop', 'chops', 'vocalchop')),
    ('voice', ('对白', '台词', '说话', '耳语', 'spoken', 'speech', 'dialogue', 'whisper', 'shout')),
    ('transition', ('转场', '过渡', '上升', '下落', '下降', '冲击', '撞击', '扫频', 'riser', 'downlifter', 'impact', 'sweep', 'transition', 'buildup', 'build up')),
    ('bed', ('铺底', '氛围', '纹理', '环境', 'bed', 'ambient', 'ambience', 'atmosphere', 'texture', 'drone', 'noise')),
    ('fill', ('加花', '过门', '滚奏', 'fill', 'roll')),
)
_INTENT_MOODS = {
    'warm': ('温暖', '柔和', '轻柔', '暖', '柔软', '温柔', '舒缓', '梦幻', '治愈', 'warm', 'soft', 'gentle', 'mellow', 'dreamy', 'lush', 'chill', 'calm'),
    'bright': ('清脆', '明亮', '清亮', '清晰', '通透', '空气感', '闪烁', '干净', 'bright', 'crisp', 'airy', 'clean', 'sparkle', 'shimmer', 'glassy', 'crystalline'),
    'heavy': ('厚重', '有力', '猛', '炸', '重', '强劲', '有冲击力', '紧凑', '饱满', 'punchy', 'heavy', 'hard', 'deep', 'fat', 'thick', 'tight', 'powerful'),
    'dark': ('暗', '阴暗', '深沉', '压抑', '神秘', 'dark', 'moody', 'eerie', 'haunting'),
    'dirty': ('失真', '脏', '粗犷', '颗粒感', '复古', '磁带', '黑胶', 'distorted', 'dirty', 'grit', 'crunch', 'tape', 'vinyl', 'lofi', 'lo-fi', 'analog'),
    'glitch': ('颗粒', '故障', '碎拍', '碎片', '切碎', 'granular', 'glitch', 'glitchy', 'stutter', 'chopped', 'micro'),
    'short': ('短', '短促', '干声', '利落', 'short', 'dry', 'tight', 'snappy', 'punch'),
    'long': ('长', '湿', '湿声', '混响', '长尾', '绵长', 'long', 'wet', 'reverb', 'tail', 'wash'),
}


def _has_term(text, words, term):
    if term.isascii():
        if ' ' in term or '-' in term:
            return bool(re.search(r'(?<![a-z])' + re.escape(term) + r's?(?![a-z])', text))
        return term in words or term + 's' in words
    return term in text


@dataclass
class Intent:
    raw: str = ''
    style: str = ''
    tones: tuple = ()
    group: str = ''
    category: str = ''
    part: str = ''
    role: str = ''
    kind: str = ''
    moods: set = field(default_factory=set)
    concepts: list = field(default_factory=list)
    exclude_terms: list = field(default_factory=list)
    keywords: list = field(default_factory=list)
    native_bpm: float = 0.
    prompt_tags: tuple = ()

    @property
    def require_word(self):
        return bool(self.raw and self.keywords and not (
            self.part or self.category or self.role or self.moods or self.kind or self.concepts))


_PROMPT_BPM = re.compile(r'(?<![0-9.])(?:(?:每分钟\s*|速度\s*[:=为是]?\s*)?([0-4]?[0-9]{2}(?:\.[0-9]+)?)\s*(?:bpm|拍(?!手))'
                         r'|(?:bpm|速度)\s*[:=为是]?\s*([0-9]{2,3}(?:\.[0-9]+)?))')


def _tempo_words(text, intent):
    # Confirm a single positive tempo in a complete catalogue phrase. Leave
    # ranges, quoted filenames, unknown words and bare numbers alone.
    if any(ch in text for ch in '"“”'):
        return text
    phrase = re.sub(r'[,，、]', ' ', text)
    m = _PROMPT_BPM.search(phrase)
    if not m or len(phrase.split()) > 14:
        return text
    number = m[1] or m[2]
    before, after = phrase[:m.start()], phrase[m.end():]
    if not (intent.part or intent.category or intent.role or intent.kind or intent.concepts) and (
            before + after).strip() not in ('', 'drum', 'drums'):
        return text
    word = number + 'bpm'
    terms, _ = _parse_search(before + word + after)
    if (sum(field == 'bpm' for _, field, _, _ in terms) != 1 or not 20 <= float(number) <= 400 or
            any(neg or field == 'literal' and not any(value in _INTENT_MOODS.get(mood, ()) for mood in intent.moods)
                for neg, field, value, _ in terms)):
        return text
    intent.native_bpm = float(number)
    if not intent.tones:
        intent.prompt_tags = tuple(v for _, field, v, _ in terms if field == 'tags')
    return before + ' ' + word + ' ' + after


_KICKLESS_RE = re.compile(r'无\s*底鼓|(?<![a-z])(?:no|without)[ _-]*kicks?(?![a-z])')
# Canonicalise only complete phrases, before parsing minus signs and lists.
# A space followed by a minus begins a new term, e.g. "water -drop".
_HAT_PHRASE = re.compile(r'(?<![a-z])(open|closed)(?:\s+|[_-])?(?:hi(?:\s+|[_-])?)?hats?(?![a-z])')
_LOOP_PHRASE = re.compile(r'(?<![a-z])(top|drum)(?:\s+|[_-])?loops?(?![a-z])')
_ELECTRIC_PIANO = re.compile(r'电钢琴|(?<![a-z])(?:(?:electric|e)(?:\s+|[_-])?pianos?|wurlitzer)(?![a-z])')
_HARD_TONE = re.compile(r'(?<![a-z])hard(?![a-z])')
# Match multiword exclusions as one target without rewriting positive
# requests or consuming the minus in 'one -shot'.
_NEG_PHRASES = {
    '电吉他': re.compile(r'electric(?:\s+|[_-])guitars?(?![a-z0-9_-])'),
    '木吉他': re.compile(r'acoustic(?:\s+|[_-])guitars?(?![a-z0-9_-])'),
    'shot': re.compile(r'one(?:\s+|[_-])?shots?(?![a-z0-9_-])'),
    'hat': re.compile(r'hi(?:\s+|[_-])?hats?(?![a-z0-9_-])'),
    'vocalchop': re.compile(r'vocal(?:\s+|[_-])?chops?(?![a-z0-9_-])'),
}
_NEG_PHRASE = '|'.join(p.pattern for p in _NEG_PHRASES.values())
_NEG_RE = re.compile(r'(?:(?:不要|不含|排除|去掉|无)\s*|(?<!\w)-)(' + _NEG_PHRASE + r'|[a-z0-9\u4e00-\u9fff]+(?:-[a-z0-9\u4e00-\u9fff]+)*)')
# Share the analyser's spellings. Excluding distortion should match a
# Distorted tag, without also excluding unrelated warm or gritty sounds.
_TAKE_TAGS = ('Dry', 'Wet', 'Distorted', 'Soft', 'Clean')
_GUITAR_TAGS = ('Acoustic', 'Electric')
_TAG_FORMS = {tag: tuple(word for table in _TAGS[:2] for word, labels in table.items()
                         if labels == (tag,)) for tag in _TAKE_TAGS + _GUITAR_TAGS}
_SOUND_NEG = {word: _TAG_FORMS[tag] for tag in _TAKE_TAGS if tag != 'Wet' for word in _TAG_FORMS[tag]}
_OPPOSITE_TAKE = {'dry': 'wet', 'wet': 'dry', 'clean': 'distorted', 'distorted': 'clean'}
_NEG_TARGETS = {t for _, terms in (*_INTENT_PARTS, *_INTENT_CATS) for t in terms if not t.isascii()}
_NEG_TARGETS.update(t for terms, _ in _INTENT_CONCEPTS for t in terms if not t.isascii())
_NEG_TARGETS.update(t for forms in _TAG_FORMS.values() for t in forms if not t.isascii())
_NEG_TARGETS.update(('鼓', '混响', '湿声', '单次', '单发', '循环', '太亮', '太硬', '明亮', '刺耳'))
# Only complete, known words participate in a list. A second exclusion
# such as vocals in "without drums or vocals" must not select that group.
_NEG_EN = {t for _, names in (*_INTENT_PARTS, *_INTENT_CATS) for t in names if t.isascii() and t.isalnum()}
_NEG_EN.update(('drum', 'drums', 'loop', 'loops', 'shot', 'shots', 'vocalchop', 'reverb', 'wet', 'bright', 'hard'))
_NEG_EN.update(t for t in _SOUND_NEG if t.isascii())
_NEG_EN.update(_NAME_TERMS)
_NEG_EN.update(p for p, word in SOUND_PLURALS.items() if word in _NEG_EN and '_' not in p)
# Put longer targets first, e.g. 鼓组 before 鼓 and 人声切片 before 人声.
_NEG_TARGET = ('(?:' + '|'.join(map(re.escape, sorted(_NEG_TARGETS, key=len, reverse=True))) +
               '|' + nature.NEG_TARGET + '|' + _NEG_PHRASE + '|(?:' + '|'.join(sorted(_NEG_EN)) + r')(?![a-z0-9_-]))')
_NEG_JOIN = r'\s*(?:和|或|以及|、|(?<![a-z])(?:and|or)(?![a-z]))\s*'
# Keep an explicit genre such as Bass House or Drum & Bass intact.
_NEG_MORE = re.compile(_NEG_JOIN + '(?!' + _PROMPT_STYLES.pattern + ')' + _NEG_TARGET)
# Only split a conjunction before another target. The last character of
# 柔和 belongs to the word even in lists like 柔和和失真.
_NEG_SPLIT = re.compile(_NEG_JOIN + '(?=' + _NEG_TARGET + ')')
_JOINED_NEG = re.compile(r'(?:不要|不含|排除|去掉|无)(' + _NEG_TARGET + '(?:' + _NEG_MORE.pattern + ')*)')
_ATMOSPHERIC = re.compile(r'氛围感?的?|(?<![a-z])(?:ambient|atmospheric|atmosphere)(?![a-z])')
_INSTRUMENT_TERMS = tuple(t for key, terms in (*_INTENT_CATS, *_INTENT_PARTS)
                          if key not in FX_PARTS and key != 'fx' for t in terms)
_INSTRUMENT_TERMS += ('鼓', 'drum', '冲击', '下降', *dict(_INTENT_ROLES)['transition'])


def _sound_tags(text, words, intent):
    # Rank a labelled take ahead of a broad mood match. Preserve more
    # specific bass timbres, explicit tempos and literal filenames.
    if (intent.tones or intent.native_bpm
            or (intent.category not in ('vocal', 'guitar', 'keys', 'bass') and intent.part not in ('kick', 'snare'))
            or re.search(r'[."“”/\\]', text)):
        return ()
    if intent.category in ('vocal', 'guitar'):
        text = re.sub(r'([干湿])(?=\s*(?:的\s*)?(?:[人男女歌]声|[木电]?吉他))', r'\1声', text)
    if intent.part in ('kick', 'snare'):
        text = re.sub(r'软(?=\s*(?:的\s*)?(?:底鼓|大鼓|踢鼓|军鼓|小鼓))', '柔和', text)
    tags = [tag.casefold() for tag in _TAKE_TAGS
            if any(_has_term(text, words, word) for word in _TAG_FORMS[tag])]
    if len(tags) > 1:
        return ()
    if intent.category == 'guitar' and ('吉他' in text or words.intersection(('guitar', 'guitars', 'gtr'))):
        source = [tag.casefold() for tag in _GUITAR_TAGS
                  if any(_has_term(text, words, word) for word in _TAG_FORMS[tag])]
        if len(source) > 1:
            return ()
        tags = source + tags
    elif tags and intent.category == 'vocal' and intent.role == 'chop':
        tags.insert(0, 'vocal chop')
    return tuple(tags)


def _parse_intent(raw):
    text = unicodedata.normalize('NFKC', str(raw or '').strip()[:120]).casefold()
    if not text:
        return Intent()
    intent = Intent(raw=str(raw or '').strip()[:80])
    # "无底鼓" / "no kick" name a top loop. "不要底鼓" / "-kick" just exclude kicks.
    text = _KICKLESS_RE.sub(lambda m: m[0] if _NEG_MORE.match(text, m.end()) else ' nokick ', text)
    text = _HAT_PHRASE.sub(r'\1hat', text)
    text = _LOOP_PHRASE.sub(r'\1loop', text)
    text = _ELECTRIC_PIANO.sub('电钢', text)
    text = re.sub(r'(?<![a-z])water(?:\s+|[_-])drops?(?![a-z])', 'waterdrop', text)
    for name, pattern in _NAME_TERMS.items():
        text = pattern.sub(name, text)
    text = re.sub(r'(?<![a-z])wind[ _-]*(?:chimes?|bells?)(?![a-z])', 'windchime', text)
    text = re.sub(r'(?<![a-z])wind[ _-]+(?:instruments?|sections?)(?![a-z])', '管乐', text)
    text = re.sub(r'(?<![a-z])rain[ _-]+forest(?![a-z])', 'rainforest', text)
    text = text.replace('冲击力', '有力度').replace('混响少', '干声')
    # Keep the requested sound after a negative modifier, e.g. 不带人声的雨声 or 无鼓氛围.
    text = re.sub(r'不想要|不需要|没有|不带', '不要', text.replace('有没有', ' '))
    text = re.sub(r'(不要|不含|排除|去掉|无)\s*(?:任何|带有|带|有)?\s*', r'\1', text)
    text = re.sub(r'(不要|不含|排除|去掉|无)([^ ，,、。]+?)(?:的|(?=不要|不含|排除|去掉|想要|只要|换成|来点|给我|要))', r'\1\2 ', text)
    # Parse both languages before splitting a list, so "without water and
    # birds" does not turn the second excluded sound into a requirement.
    text = re.sub(r'(?<![a-z])(?:without|exclude|no)\s+', ' 不要', text)
    # The separator in Drum-&-Bass or D-&-B is not a negative modifier.
    text = re.sub(r'&-+(?=b(?:ass)?(?![a-z0-9]))', '& ', text)
    text = _JOINED_NEG.sub(lambda m: ''.join('不要' + word + ' ' for word in _NEG_SPLIT.split(m[1])), text)
    neg_hits = []
    def _eat_neg(m):
        neg_hits.append(m.group(1))
        return ' '
    clean_text = _NEG_RE.sub(_eat_neg, text)
    # Restore space-separated positive keywords for the existing scorer.
    clean_text = _HAT_PHRASE.sub(r'\1 hat', clean_text)
    clean_text = _LOOP_PHRASE.sub(r'\1 loop', clean_text)
    # A complete genre phrase is not an instrument. Removing only that span
    # preserves the second 'bass' in 'Future Bass bass' and 'DnB sub bass'.
    def _eat_style(m):
        intent.style = intent.style or _canonical_style(m[0])
        return ' '
    clean_text = nature.normalize_request(_PROMPT_STYLES.sub(_eat_style, clean_text))
    for tok in neg_hits:
        if tok in nature.KEYS:
            intent.exclude_terms.append((nature.KEYS[tok],))
            continue
        original = tok
        tok = next((key for key, phrase in _NEG_PHRASES.items() if phrase.fullmatch(tok)), tok)
        if SOUND_PLURALS.get(tok) in _NEG_EN:
            tok = SOUND_PLURALS[tok]
        if tok in ('单发', '单次', 'shots'):
            tok = 'shot'
        if tok in ('人声切片', 'vocalchop'):
            intent.exclude_terms.append(('vocalchop', '人声切片'))
            continue
        expanded = [tok, original]
        # Excluding one nature sound (e.g. birds) must leave rain and surf available.
        concept = next((syns for triggers, syns in _INTENT_CONCEPTS if tok in triggers), None)
        if not concept:
            concept = next((terms for terms in _MID_TONES.values() if tok in terms), None)
        if concept:
            expanded.extend(concept)
        else:
            for part, names in _INTENT_PARTS:
                if tok in names or tok == part or tok == part + 's':
                    expanded.extend((part, *names))
        if tok in ('人声', 'vocal', 'vocals', 'vox', 'voice'):
            expanded.extend(('vocal', 'vox', 'voice', '人声', '男声', '女声', '歌声', 'acapella', 'choir'))
        if tok in ('鼓', '鼓组', 'drum', 'drums'):
            expanded.extend(('drum', '鼓', *GROUPS['drums']))
        for cat, names in _INTENT_CATS:
            if tok in names and tok in (cat, '贝斯', '贝司', '吉他', '合成器', '弦乐', '管乐', '键盘', '音效', '氛围'):
                expanded.extend((cat, *names))
        expanded.extend(_SOUND_NEG.get(tok, ()))
        if tok in ('混响', '湿声', 'wet', 'reverb'):
            expanded.extend(('wet', 'reverb', '混响', '湿声'))
        if tok in ('太亮', '明亮', '刺耳', 'bright'):
            expanded.extend(('bright', 'harsh', 'piercing', '明亮', '刺耳'))
        if tok in ('太硬', '硬', 'hard'):
            expanded.extend(('hard', 'harsh', 'aggressive', '硬'))
        if tok in ('循环', 'loop', 'loops'):
            expanded.extend(('loop', '循环'))
        intent.exclude_terms.append(tuple(dict.fromkeys(expanded)))
    words = set(re.findall(r'[a-z0-9]+', clean_text))
    intent.tones = tuple(t for terms in _MID_TONES.values()
                         if any(_has_term(clean_text, words, w) for w in terms) for t in terms)
    # With an explicit instrument, atmosphere describes its sound. On its own
    # it still means an environmental bed. Keep specific nature terms intact.
    if _ATMOSPHERIC.search(clean_text) and any(_has_term(clean_text, words, t) for t in _INSTRUMENT_TERMS):
        clean_text = _ATMOSPHERIC.sub(' ', clean_text)
        words = set(re.findall(r'[a-z0-9]+', clean_text))
        intent.moods.add('atmospheric')
    if any(_has_term(clean_text, words, t) for t in ('循环', 'loop', 'loops')):
        intent.kind = 'loop'
    elif any(_has_term(clean_text, words, t) for t in ('单次', '单发', 'shot', 'oneshot', 'one shot')):
        intent.kind = 'shot'
    for part, terms in _INTENT_PARTS:
        if any(_has_term(clean_text, words, t) for t in terms):
            intent.part = part
            intent.group = 'fx' if part in FX_PARTS else 'drums'
            break
    if intent.part == 'groove' and any('kick' in terms for terms in intent.exclude_terms):
        intent.part = 'top'
    for cat, terms in _INTENT_CATS:
        if any(_has_term(clean_text, words, t) for t in terms):
            if not intent.part or cat in ('ambient', 'fx'):
                intent.category = cat
                for g, cats in GROUPS.items():
                    if cat in cats:
                        intent.group = g
                        break
            break
    for role, terms in _INTENT_ROLES:
        if any(_has_term(clean_text, words, t) for t in terms):
            intent.role = role
            if not intent.group:
                if role in ('chords', 'arp', 'line'):
                    intent.group = 'melody'
                elif role in ('low', 'mid'):
                    intent.group = 'bass'
                elif role in ('chop', 'voice'):
                    intent.group = 'vocal'
                elif role in ('transition', 'bed'):
                    intent.group = 'fx'
                elif role == 'fill':
                    intent.group = 'drums'
            break
    if not intent.group and words.intersection(_NAME_TERMS):
        intent.group = 'fx'
    if not intent.group and re.search(r'鼓|(?<![a-z])drums?(?![a-z])', clean_text):
        intent.group = 'drums'
    if intent.part == 'ambient' and intent.role == 'transition':
        # A water riser must pass the FX transition filter, not a bed filter.
        intent.part, intent.category = '', 'fx'
    elif intent.part in FX_PARTS:
        intent.role = 'bed' if intent.part != 'foley' else ''
    if intent.category == 'ambient' and intent.role == 'chords':
        intent.role = 'bed'
    if intent.category in ('keys', 'guitar', 'strings', 'brass') and '铺底' in clean_text:
        intent.role = ''
    for mood, terms in _INTENT_MOODS.items():
        if any(_has_term(clean_text, words, t) for t in terms):
            intent.moods.add(mood)
    for triggers, syns in _INTENT_CONCEPTS:
        # Generic nature describes the named sound. Explicit forests still
        # use their own filter, e.g. "forest water" requires both sounds.
        if 'nature' in triggers and words.intersection(nature.ALIASES):
            continue
        if any(_has_term(clean_text, words, t) for t in triggers):
            intent.concepts.append(syns)
    # “氛围 Pad” is a pad request. A plain atmospheric bed need not be a synth.
    if intent.part == 'ambient' and any('pad' in c for c in intent.concepts):
        intent.part, intent.category, intent.group, intent.role = '', 'synth', 'melody', 'chords'
    if intent.category == 'keys' and any('rhodes' in c for c in intent.concepts):
        intent.concepts = [c for c in intent.concepts if 'piano' not in c]
    if '干净' in clean_text and '干声' not in clean_text and '短' not in clean_text:
        intent.moods.discard('short')
    stop = {'的', '了', '一个', '一些', '想要', '需要', '找', '来点', '来个', '推荐', '风格', '采样', '声音', '音色',
            'loop', 'loops', 'shot', 'oneshot', 'one', 'sample', 'samples', 'sound', 'sounds', '循环', '单次', '单发'}
    # The concept already scores a hit. Do not bonus a particular language.
    stop.update(nature.ALIASES)
    # Use the library's compact-word grammar for scoring only. Keep the user's
    # spelling (including tempo) and let the usual stop words remove the kind.
    if ((intent.part or intent.category or intent.role or intent.concepts)
            and not neg_hits and not re.search(r'\s', text)):
        for field, _, forms in _compact_filters(text) or ():
            if field in ('category', 'tags', 'drumloop'):
                sound = max((s for s in forms if not s.isascii() and s in clean_text), key=len, default='')
                # A part may span the boundary (e.g. 鼓循环 inside 康加鼓循环).
                if sound and (not intent.part or any(t in sound for t in dict(_INTENT_PARTS)[intent.part])):
                    clean_text = clean_text.replace(sound, ' ' + sound + ' ', 1)
                break
    if not neg_hits and ('bpm' in clean_text or '速度' in clean_text or '拍' in clean_text):
        clean_text = _tempo_words(clean_text, intent)
    if not intent.prompt_tags:
        intent.prompt_tags = _sound_tags(clean_text, words, intent)
    tokens = [tok for tok in re.split(r'[\s,，、/+]+', clean_text) if tok and tok not in stop]
    intent.keywords = tokens[:6]
    if intent.group == 'drums' and not intent.part and not intent.category:
        intent.keywords = [t for t in intent.keywords if '鼓' not in t and t not in ('drum', 'drums')]
    return intent


def _keys(value):
    value = str(value or '').strip().replace('♭', 'b').replace('♯', '#')
    m = re.fullmatch(r'([A-Ga-g])([#b]?)\s*(m|maj|major|min|minor|大调|小调)?', value, re.I)
    if not m:
        return '', '', ''
    letter, acc, mode = m.groups()
    root = 'C D EF G A B'.index(letter.upper()) + (1 if acc == '#' else -1 if acc else 0)
    minor = mode == 'm' or (mode or '').lower() in ('min', 'minor', '小调')
    tonic = _NOTES[root % 12]
    relative = _NOTES[(root + (3 if minor else -3)) % 12]
    return tonic + ('m' if minor else ''), relative + ('' if minor else 'm'), tonic


def _integer(value, default, name):
    if value is None or value == '':
        return default
    try:
        n = int(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f'{name}必须为整数') from None
    if isinstance(value, bool) or isinstance(value, float) and value != n:
        raise ValueError(f'{name}必须为整数')
    return n


def _shift(value, pitch):
    key, _, root = _keys(value)
    if not key:
        return ''
    return _NOTES[(_NOTES.index(root) + pitch) % 12] + key[len(root):]


@lru_cache(maxsize=1024)
def _fit_key(value, mode, reference):
    """Transpose within a mode. A bare pitch has no major/minor evidence."""
    key, _, root = _keys(value)
    if not key:
        return 0, ''
    tonic, relative, target_root = _keys(reference)
    if mode:
        target = tonic if key.endswith('m') == tonic.endswith('m') else relative
    else:
        target = target_root
    delta = _NOTES.index(target.rstrip('m')) - _NOTES.index(root)
    return (delta + 6) % 12 - 6, target


@lru_cache(maxsize=256)
def _unchanged_key_bonus(note, mode, reference):
    """Auto mode leaves drums at their recorded pitch. Reward only supported matches."""
    tonic, relative, root = _keys(reference)
    if mode:
        return 26 if note == tonic else 9 if note == relative else 0
    return 4 if note == root else 0


_TAKE = re.compile(r'(?<![a-z])(dry|wet)(?![a-z])', re.I)


def _alternate(pack, name):
    m = _TAKE.search(name or '')
    if not m:
        return None
    label = re.sub(r'[\W_]+', ' ', _TAKE.sub(' ', name.casefold())).strip()
    if len(label) < 6:
        return None
    return (pack, label, m[1].casefold())


def _partner(take):
    if take:
        return (*take[:2], 'dry' if take[2] == 'wet' else 'wet')


def _signature(row):
    return row['ident'], round(row['seconds'] or 0, 6), row['wave']


def _ids(values):
    return {int(v) for v in values if isinstance(v, (int, str)) and str(v).isdigit()
            and len(str(v)) <= 18 and int(v) > 0}


_COMBINED_CHORDS = re.compile(r"(?<![a-z])(?:bass[ _.'-]*(?:and|n|&|\+)[ _.'-]*chords?|chords?[ _.'-]*(?:and|n|&|\+)[ _.'-]*bass)(?![a-z])", re.I)
_BASS_DIR = re.compile(r'bass[ ._-]*loops?', re.I)
_BASS_KICK = re.compile(r'(?<![a-z])bass[ ._-]*loops?(?![a-z]).*?(?<![a-z])kicks?(?![a-z])', re.I)
_SUB = re.compile(r'(?<![a-z])sub(?![a-z])', re.I)
_DRUMS_WITH_BASS = re.compile(
    r'(?<![a-z])(?:drums[ ._-]*(?:w(?:ith)?|and|&|\+)|drum[ ._-]+(?:w|with))[ ._-]*bass(?![a-z])', re.I)
_SYNTH_LOOP = re.compile(r'(?<![a-z])synth[ ._-]*loops?(?![a-z])', re.I)
_PUMP = re.compile(r'(?<![a-z])(?:duck(?:ed|ing)?|side[ ._-]*chain(?:ed|ing)?)(?![a-z])', re.I)


def _drums_with_bass(row, name):
    return (row['category'] == 'drums' and row['kind'] == 'loop' and row['role'] == 'groove'
            and bool(_DRUMS_WITH_BASS.search(name or '')))


def _pitched_layer(row, name, path):
    if (row['kind'] != 'loop' or not row['mode'] or not _SYNTH_LOOP.search(name or '')
            or not _SYNTH_LOOP.fullmatch(os.path.basename(os.path.dirname(path)))):
        return False
    sig = shape(row['data'])
    return bool(sig and sig.narrow >= .45)


def _pulsing_noise(name, wave):
    if not _PUMP.search(name or '') or not wave or len(wave) != 240:
        return False
    profile = [sum(wave[i::60]) / 4 for i in range(60)]
    if max(profile) <= 0 or min(profile) > .5 * max(profile):
        return False
    mean = sum(wave) / 240
    total = sum((v - mean) ** 2 for v in wave)
    return total > 0 and 4 * sum((v - mean) ** 2 for v in profile) >= .9 * total


def _kick_bass(row, name, path):
    if (row['category'] != 'kick' or row['kind'] != 'loop' or row['role'] != 'hit'
            or (row['seconds'] or 0) < 2 or not path or not _BASS_KICK.search(name or '')
            or not _BASS_DIR.fullmatch(os.path.basename(os.path.dirname(path)))):
        return ''
    sig = shape(row['data'])
    if not sig or sig.low < .52:
        return ''
    return 'sub' if _SUB.search(name) and sig.low >= .80 and sig.high < .02 else 'hybrid'


@dataclass
class Context:
    categories: set = field(default_factory=set)
    roles: set = field(default_factory=set)
    notes: set = field(default_factory=set)
    exclude: set = field(default_factory=set)
    paths: set = field(default_factory=set)
    signatures: set = field(default_factory=set)
    alternate_takes: set = field(default_factory=set)
    key: str = ''
    key_mode: str = 'match'
    part: str = ''
    wide: bool = False
    conflict: bool = False
    automatic_drums: bool = False
    intent: Intent = field(default_factory=Intent)
    profiles: dict = field(default_factory=dict)
    tracks: list = field(default_factory=list)
    counts: Counter = field(default_factory=Counter)
    smart: bool = True
    explicit_role: bool = False
    reference: str = ''
    family: tuple = ()
    scene: object = None
    cancelled: object = None


def _context(db, q):
    ctx = Context(key=_keys(q.get('key'))[0], key_mode=q.get('keyMode') or 'match',
                  part=normalize_part(q.get('part') or ''), wide=q.get('mode') == 'wide',
                  smart=(q.get('mode') or 'smart') == 'smart',
                  intent=_parse_intent(q.get('intent') or ''))
    tempo, length = float(q.get('bpm') or 120), 4 * int(q.get('bars') or 4)
    audible = [v for v in q.get('active') or [] if isinstance(v, dict)][:32]
    ctx.exclude = _ids(q.get('exclude') or []) | _ids(t.get('id') for t in audible)
    ctx.paths = {os.path.normcase(p) for p in q.get('paths') or [] if p}
    indexed = {}
    for r in db.execute('''SELECT s.*, c.wave, c.path, c.pack, c.name, c.size, c.stamp, c.state, c.error
            FROM signals s JOIN clips c USING(id)
            WHERE s.id IN (SELECT value FROM json_each(?))''', (json.dumps(sorted(ctx.exclude)),)):
        ctx.signatures.add(_signature(r))
        if take := _alternate(r['pack'], r['name']):
            ctx.alternate_takes.add(_partner(take))
        indexed[str(r['id'])] = dict(r)
    first_key = ''
    for t in audible:
        pitch = semitones(t.get('pitch', 0))
        entry = indexed.get(str(t.get('id')), {})
        if entry and t.get('path') and os.path.normcase(t['path']) != os.path.normcase(entry['path']):
            entry = {}
        category = entry.get('category') or t.get('category')
        role = entry.get('role') or t.get('role')
        if not role and category == 'drums' and t.get('kind') == 'loop':
            role = 'groove'
        if not role and category == 'bass':
            role = 'low'
        if t.get('path'):
            ctx.paths.add(os.path.normcase(t['path']))
        # Only a matching catalogue entry can supply a decoder path. Retain
        # exclusion IDs even when a track isn't audible in this arrangement.
        indexed_audio = entry if entry.get('state') == 1 and not entry.get('error') else {}
        source = _effective_tempo(entry.get('tempo'), tempo)[0]
        track = timeline.track(t, indexed_audio, tempo, length, source, pitch, role, category)
        if track is None:
            continue
        ctx.tracks.append(track)
        ctx.counts[role] += 1
        # A kick roll or snare fill can be audible without covering the main beat.
        if category not in ('kick', 'snare', 'clap') or role not in ('fill', 'transition'):
            ctx.categories.add(category)
        ctx.roles.add(role)
        if ((entry and _kick_bass(entry, entry['name'], entry['path'])) or
                _drums_with_bass(dict(category=category, kind=entry.get('kind') or t.get('kind'), role=role),
                                 entry.get('name') or t.get('name'))):
            ctx.roles.add('low')
        if category == 'bass' and _COMBINED_CHORDS.search(entry.get('name') or t.get('name') or ''):
            ctx.roles.add('chords')
        if (category in GROUPS['melody'] + ('bass', 'vocal') and role != 'voice'
                and entry.get('mode', t.get('key_mode'))):
            key = _shift(entry.get('note', t.get('key')), pitch)
            if key:
                ctx.notes.add(key)
                first_key = first_key or key
    if not ctx.key and first_key and ctx.notes.issubset(_keys(first_key)[:2]):
        ctx.key = first_key
    ctx.conflict = any(k not in _keys(ctx.key)[:2] for k in ctx.notes)
    return ctx


def _allowed(ctx, group, only, role):
    """Keep complementary roles accessible; rely on smart scoring instead of hard lockouts."""
    cats, roles = set(GROUPS.get(group, ())), set(ROLES.get(group, ()))
    if only:
        cats.intersection_update((only,))
    if role:
        roles.intersection_update((role,))
    else:
        roles.difference_update(('voice',))
        if group != 'fx':
            roles.discard('transition')
        if group != 'drums':
            roles.discard('fill')
        elif not (ctx.categories or ctx.roles):
            # Don't lead an empty drum rack with a fill.
            roles.discard('fill')
    return sorted(cats), sorted(roles)


def _join(values):
    return ','.join('?' for _ in values)


def _tone_ids(db, source, args, ctx):
    """Check names and tags before sampling IDs or loading analysis blobs."""
    matches = {}
    tags_needed = set(ctx.intent.prompt_tags)
    source_tag = ctx.intent.prompt_tags[0] if len(tags_needed) > 1 and not ctx.intent.native_bpm else ''
    sql = f'SELECT c.id,c.name,c.tags FROM ({source}) eligible CROSS JOIN clips c USING(id)'
    if tags_needed and not ctx.intent.native_bpm:
        # Full and source-only matches both need the first tag. Limit Python
        # decoding to those rows without changing fallback eligibility.
        sql += " WHERE instr(lower('|' || c.tags || '|'), ?) > 0"
        args = [*args, '|' + ctx.intent.prompt_tags[0] + '|']
    for n, (clip_id, name, tags) in enumerate(db.execute(sql, args)):
        if not n % 128 and ctx.cancelled and ctx.cancelled():
            break
        if tags_needed:
            labels = (tags or '').casefold().split('|')
            if tags_needed.issubset(labels):
                matches[clip_id] = 2
            elif source_tag and source_tag in labels:
                matches[clip_id] = 1
            continue
        labels = unicodedata.normalize('NFKC', (name or '') + ' ' + (tags or '')).casefold()
        if _concept_hit(ctx.intent.tones, labels) and _concept_hit(
                ctx.intent.tones, labels, set(re.findall(r'[a-z]+|[0-9]+', labels))):
            matches[clip_id] = 1
    return matches


def _pool(db, ctx, group, cats, roles, style, mode, kind, tempo, length, seed, *, loose_tempo=False):
    """Read the small signals table first. Load paths and waves only for finalists."""
    forms = _forms(ctx.family if mode == 'related' else (style,))
    if mode == 'flex':
        source = "SELECT s.*, 'flex' AS match FROM flexible s WHERE 1"
        args = []
        if style:
            source += f' AND EXISTS (SELECT 1 FROM origins o WHERE o.id=s.id AND o.style IN ({_join(forms)}))'
            args.extend(forms)
    elif mode == 'compatible':
        source = "SELECT s.*, 'compatible' AS match FROM signals s WHERE s.source='none'"
        args = []
    elif mode == 'related':
        source = f"SELECT s.*, 'related' AS match FROM origins o CROSS JOIN signals s USING(id) WHERE o.style IN ({_join(forms)})"
        args = forms
    elif style:
        join = 'CROSS JOIN' if ctx.smart else 'JOIN'
        source = f"SELECT s.*, 'exact' AS match FROM origins o {join} signals s USING(id) WHERE o.style IN ({_join(forms)})"
        args = forms
    else:
        source = "SELECT s.*, 'open' AS match FROM signals s WHERE 1"
        args = []
    filters = ['s.seconds BETWEEN .018 AND 120', 's.data IS NOT NULL']
    if ctx.part:
        condition, values = part_sql(ctx.part)
        filters.extend(("s.role<>'skip'", f'({condition})'))
        params = list(values)
    else:
        filters.extend((f's.category IN ({_join(cats)})', f's.role IN ({_join(roles)})'))
        params = [*cats, *roles]
    offline = [row[0] for row in db.execute('SELECT id,path FROM roots')
               if row[1] and not os.path.isdir(row[1])]
    if offline:
        filters.append(f'NOT EXISTS (SELECT 1 FROM clips c WHERE c.id=s.id AND c.root IN ({_join(offline)}))')
        params.extend(offline)
    if kind:
        filters.append('s.kind=?')
        params.append(kind)
    if ctx.smart and ctx.reference and not ctx.profiles.get('_ready'):
        where = ' AND '.join(filters)
        refs = palette.references(db, _forms((ctx.reference,)), where, params, tempo, ctx.cancelled)
        if ctx.family:
            wider = palette.references(db, _forms(ctx.family), where, params, tempo, ctx.cancelled)
            for k, profile in wider.items():
                refs.setdefault(k, profile)
        ctx.profiles.update(refs)
        ctx.profiles['_ready'] = True
    if ctx.intent.native_bpm and ctx.intent.require_word:
        # A tempo alone replaces the literal search with its numeric field.
        filters.append('s.tempo=?')
        params.append(ctx.intent.native_bpm)
    is_atmo = group == 'fx' or ctx.part in FX_PARTS
    if ctx.wide:
        ratio = 1.50
        shot_length = {'drums': 5, 'fx': 75, 'vocal': 35}.get(group, 25)
        max_beats = 128
    elif loose_tempo:
        ratio = 1.30
        shot_length = 65 if is_atmo else min(max(length * 60 / tempo, 12), {'drums': 4.5, 'vocal': 16}.get(group, 18))
        max_beats = min(128 if ctx.smart and group in TONAL else 64, max(32, length * 2))
    else:
        ratio = {'drums': 1.16, 'fx': 1.22, 'vocal': 1.12}.get(group, 1.14)
        # Never discard ambient/texture/foley beds just because they are longer than 4 bars.
        shot_length = 65 if is_atmo else min(max(length * 60 / tempo, 8), {'drums': 4, 'vocal': 14}.get(group, 14))
        max_beats = min(64, max(16, length * 2))
    # Allow direct tempo match PLUS half-time / double-time loop compatibility.
    lo1, hi1 = max(20, tempo / ratio), min(400, tempo * ratio)
    lo_half, hi_half = max(20, (tempo * 0.5) / ratio), min(400, (tempo * 0.5) * ratio)
    lo_dbl, hi_dbl = max(20, (tempo * 2.0) / ratio), min(400, (tempo * 2.0) * ratio)
    if is_atmo:
        # Ambient/FX loops without detected tempo are still useful atmospheric beds.
        filters.append("""((s.kind='shot' AND s.seconds<=?) OR
                 (s.kind='loop' AND (s.tempo IS NULL AND s.category='ambient' AND s.seconds<=65
                  OR ((s.tempo BETWEEN ? AND ? OR s.tempo BETWEEN ? AND ? OR s.tempo BETWEEN ? AND ?)
                      AND s.seconds*s.tempo/60.0<=?))))""")
    else:
        filters.append("""((s.kind='shot' AND s.seconds<=?) OR
                 (s.kind='loop' AND (s.tempo BETWEEN ? AND ? OR s.tempo BETWEEN ? AND ? OR s.tempo BETWEEN ? AND ?)
                  AND s.seconds*s.tempo/60.0<=?))""")
    # Source metadata may count twice as many beats as a half-time rendition.
    # Keep this prefilter conservative and enforce the limit on aligned beats.
    params.extend((shot_length, lo1, hi1, lo_half, hi_half, lo_dbl, hi_dbl, 2 * (max_beats + .33)))
    if ctx.exclude:
        filters.append('s.id NOT IN (SELECT value FROM json_each(?))')
        params.append(json.dumps(sorted(ctx.exclude)))
    if ctx.key and ctx.key_mode == 'auto':
        if group in TONAL:
            filters.append("(coalesce(s.note,'')<>'' OR s.role='voice')")
        # For fx/ambient in auto mode, allow BOTH unpitched AND any pitched (which will be auto-transposed).
    elif ctx.key:
        tonic, relative, root = _keys(ctx.key)
        compatible = '((s.mode AND s.note IN (?,?)) OR (NOT s.mode AND s.note=?))'
        if group not in TONAL:
            compatible = '(' + compatible + " OR coalesce(s.note,'')='')"
        elif 'voice' in roles:
            compatible = '(' + compatible + " OR (s.role='voice' AND coalesce(s.note,'')=''))"
        filters.append(compatible)
        params.extend((tonic, relative, root))
    condition = ' AND ' + ' AND '.join(filters)
    stripe_source = source
    source += condition
    if ctx.smart and style:
        # The style index is selective. Bind the seed to a stable iteration
        # order, even after a rescan changes the SQLite query plan.
        source += ' ORDER BY o.style, o.id'
    args += params
    rng = random.Random(seed)
    seen = set()
    # Interleave packs by id instead of taking the first N files on disk. Always
    # visit the remaining rows if there are not enough usable, unique results.
    # A narrow text request searches the entire scope to avoid hiding rare hits.
    striped = (not style and mode not in ('flex', 'related') and not ctx.intent.concepts and
               not (ctx.intent.keywords and not (ctx.intent.moods or ctx.intent.category or ctx.intent.part)))
    size = 32 if not ctx.part and len(cats) > 2 else 8
    stripe = (seed * 2654435761) % size
    chunks = []
    if ctx.intent.style and not style and mode in ('smart', 'wide'):
        # An unselected prompt genre is a preference, not a filter. The
        # indexed origins pass and the regular fallback both remain open.
        hints = _forms((ctx.intent.style,))
        hint_sql = ("SELECT s.*, 'open' AS match FROM origins o CROSS JOIN signals s USING(id) "
                    f'WHERE o.style IN ({_join(hints)})' + condition + ' ORDER BY o.style, o.id')
        chunks.append((hint_sql, [*hints, *params], True))
    # A part or concept still needs a separate pass for rare timbres.
    prefer_tags = ctx.intent.prompt_tags and (not ctx.intent.native_bpm or not (ctx.part or ctx.intent.concepts))
    tones = _tone_ids(db, source, args, ctx) if ctx.intent.tones or prefer_tags else {}
    if striped:
        if tones:
            # Rare timbres may be absent from the first random stripe. Rank
            # them first, keeping the regular sampler for same-tier fallback.
            chunks.append((source + ' AND s.id IN (SELECT value FROM json_each(?))',
                           [*args, json.dumps(sorted(tones))], False))
        # The unstyled source has no placeholders. Test the primary key
        # before SQLite loads the larger signal fields for the other filters.
        for op in ('=', '<>'):
            test, values = f'(s.id % {size}){op}?', [stripe]
            if ctx.intent.native_bpm and op == '=':
                # Include rare native matches alongside the regular sample.
                test = f'({test} OR s.tempo=?)'
                values.append(ctx.intent.native_bpm)
            chunks.append((stripe_source + ' AND ' + test + condition, [*values, *params], False))
    else:
        chunks.append((source, args, False))
    for sql, values, hinted in chunks:
        if ctx.cancelled and ctx.cancelled():
            return
        buckets = defaultdict(list)
        for n, r in enumerate(db.execute(sql, values)):
            if not n % 128 and ctx.cancelled and ctx.cancelled():
                return
            if r['id'] in seen:
                continue
            seen.add(r['id'])
            sig = shape(r['data'])
            if not sig or sig.peak < -48 or sig.end <= sig.lead or sig.crest < 1:
                continue
            row = _score(r, sig, ctx, group, tempo, length, rng, loose_tempo=loose_tempo)
            if row and (row['beats'] is None or row['beats'] <= max_beats):
                if ctx.intent.native_bpm:
                    row['tempo_hit'] = r['tempo'] == ctx.intent.native_bpm
                if hinted:
                    row['style_hit'] = True
                if r['id'] in tones:
                    row['tone_hit'] = tones[r['id']]
                buckets[(r['category'], r['kind'], r['role'])].append(row)
        for entries in buckets.values():
            if tones or ctx.intent.native_bpm:
                entries.sort(key=lambda a: (-a.get('tone_hit', 0), not a.get('tempo_hit'), -a['score']))
            else:
                entries.sort(key=lambda a: -a['score'])
        # A narrow filter can leave a single bucket dominated by one pack.
        # Pack and favourite scores arrive in _files. Let them compete over
        # up to the first two original batches, with a shared 192-row budget
        # for narrow pools. Broad searches retain their 48 rows per bucket.
        lo, batch = 0, max(48, 192 // max(1, len(buckets)))
        while buckets:
            hi = lo + batch
            page = [r for entries in buckets.values() for r in entries[lo:hi]]
            if not page or (ctx.cancelled and ctx.cancelled()):
                break
            yield page
            lo, batch = hi, min(512, batch * 3)


def _compatibility(row, sig, ctx, tempo):
    score = 0
    reasons = []
    if row['kind'] == 'loop' and row['tempo']:
        effective, mult = _effective_tempo(row['tempo'], tempo)
        if abs(effective / tempo - 1) < .04:
            score += 8
            reasons.append('节拍接近' if mult == 1 else '倍速节拍吻合')
    elif row['role'] in ('hit', 'top') and row['category'] not in ('cymbal', 'drums'):
        if sig.attack - sig.lead <= 50 and sig.end - sig.lead <= 90000 / tempo:
            score += 10
            reasons.append('起音快、尾音短')
    if row['role'] == 'bed' and row['seconds'] >= 240 / tempo and sig.low < .22:
        score += 15 if ctx.roles & {'low', 'groove'} or 'kick' in ctx.categories else 9
        reasons.append('铺底避开低频')
    if 'low' in ctx.roles and row['role'] in ('bed', 'chords', 'top') and sig.low >= .40:
        score -= 14
    return score, ' · '.join(reasons[:2])


_effective_tempo = palette.effective_tempo


def _mood_bonus(moods, sig, dur):
    if not moods or not sig:
        return 0.0
    bonus = 0.0
    span = max(0, sig.end - sig.lead)
    if 'warm' in moods:
        bonus += 10 if sig.high < .22 else -6 if sig.high > .48 else 0
    if 'bright' in moods:
        bonus += 10 if sig.high >= .24 else -6 if sig.high < .08 else 0
    if 'heavy' in moods:
        bonus += (8 if sig.low >= .35 else 0) + (5 if sig.crest >= 6 else 0)
    if 'dark' in moods:
        bonus += 9 if sig.high < .18 and sig.low >= .18 else 0
    if 'short' in moods:
        bonus += 11 if span <= 380 and dur <= 1.2 else -8 if dur > 4.0 else 0
    if 'long' in moods:
        bonus += 11 if dur >= 3.0 else -6 if dur < 0.8 else 0
    return bonus


def _score(r, s, ctx, group, tempo, length, rng, *, loose_tempo=False):
    role, cat, loop = r['role'], r['category'], r['kind'] == 'loop'
    if role in ('hit', 'top') and not loop and (s.lead > 85 or r['seconds'] > 2.8):
        return
    if role in ('groove', 'top') and loop and s.lead > 120000 / tempo:
        return
    if not ctx.smart and role == 'mid' and 'low' in ctx.roles and s.low >= .34:
        return
    if role == 'top' and ('groove' in ctx.roles or 'kick' in ctx.categories) and s.low > .26:
        return
    score = rng.random() * (4 if ctx.smart else 8)
    score += {'user': 12, 'filename': 6, 'folder': 3}.get(r['source'], 0) if r['match'] == 'exact' else 0
    if r['flex'] == 'user':
        score += 10

    # Smart arrangement-aware role & complementarity scoring (boost missing parts instead of locking out!)
    reason = ''
    if group == 'drums':
        has_groove = 'groove' in ctx.roles
        has_kick = 'kick' in ctx.categories
        has_top = 'top' in ctx.roles
        has_back = bool(ctx.categories & {'snare', 'clap'})
        if ctx.part:
            score += 10
        elif role == 'fill':
            # A named drum in a fill is not a missing foundation or backbeat.
            reason = '补过渡加花'
            if has_groove:
                score += 10
            elif has_kick and has_back:
                score += 12
        elif has_groove:
            if (role == 'top' or cat in ('hat', 'perc', 'cymbal')) and not (ctx.smart and has_top):
                score += 24; reason = '补高频节奏'
            elif cat in ('clap', 'snare') and not has_back:
                score += 14; reason = '叠拍手/军鼓'
            elif role == 'groove':
                score -= 10
        elif has_top and not has_kick:
            if cat == 'kick':
                score += 30; reason = '补底鼓低频'
                if not loop and s.low >= .45 and s.attack - s.lead <= 120:
                    score += 14
                elif s.low < .20:
                    score -= 14
            elif cat in ('snare', 'clap') and not has_back:
                score += 16; reason = '补反拍军鼓'
            elif role == 'groove':
                score -= 14
        elif has_kick and has_back:
            if (role == 'top' or cat in ('hat', 'perc')) and not (ctx.smart and has_top):
                score += 24; reason = '补高频节奏'
            elif cat in ('kick', 'snare', 'clap'):
                score -= 12
        elif has_kick:
            if cat in ('snare', 'clap'):
                score += 24; reason = '补军鼓/拍手'
            elif role == 'top' or cat in ('hat', 'perc'):
                score += 20; reason = '补高频节奏'
            elif role == 'groove':
                score -= 14
        else:
            score += {'groove': 22, 'top': 14, 'hit': 10}.get(role, 0)
            score += {'kick': 10, 'snare': 7, 'hat': 5, 'clap': 5}.get(cat, 0)
            reason = '建立主鼓律动' if role == 'groove' else '节奏骨架' if cat in ('kick', 'snare') else '高频律动'
    elif group == 'bass':
        if 'low' in ctx.roles:
            if role == 'mid' and not (ctx.smart and 'mid' in ctx.roles):
                score += 22; reason = '补中频贝斯'
                if ctx.smart:
                    score -= max(0., s.low - .24) * 36
            elif ctx.smart and role == 'fill':
                score += 6; reason = '贝斯过门'
            else:
                score -= 6; reason = '中频备选' if role == 'mid' else '低频备选'
        else:
            if role == 'low':
                score += 22; reason = '补低频根基'
            else:
                score += 8; reason = '中频贝斯'
    elif group == 'melody':
        if 'chords' in ctx.roles:
            if role == 'arp' and not (ctx.smart and role in ctx.roles):
                score += 22; reason = '补琶音层次'
            elif role == 'line' and not (ctx.smart and role in ctx.roles):
                score += 18; reason = '补主旋律线'
            elif role == 'chords' and cat not in ctx.categories:
                score += 12; reason = '叠不同乐器和弦'
            else:
                score -= 10
        else:
            if role == 'chords':
                score += 20; reason = '立和弦骨架'
            elif role == 'arp':
                score += 12; reason = '补琶音织体'
            else:
                score += 10; reason = '旋律声部'
        if cat not in ctx.categories:
            score += 6
    elif group == 'vocal':
        score += {'chop': 14, 'vox': 12}.get(role, 0)
        reason = '人声切片点缀' if role == 'chop' else '人声旋律层'
    elif group == 'fx':
        has_bed = 'bed' in ctx.roles or 'ambient' in ctx.categories
        if ctx.part in FX_PARTS:
            score += 18 if role == 'bed' else 8
            reason = '同风格氛围' if r['match'] == 'exact' else '氛围铺底'
        elif not has_bed:
            if role == 'bed' or cat == 'ambient':
                score += 22; reason = '补空间氛围'
            elif role == 'transition':
                score += 14; reason = '补段落过渡'
            else:
                score += 8; reason = '细节音效'
        else:
            if role == 'transition':
                score += 20; reason = '补段落转场'
            elif role == 'accent':
                score += 16; reason = '补颗粒点缀'
            else:
                score += 8; reason = '叠加氛围层'

    if ctx.smart and ctx.counts[role] and not ctx.explicit_role:
        layers = ctx.scene.layers.get(role) if ctx.scene else None
        count = ctx.counts[role] if layers is None else min(ctx.counts[role], 1.8 * layers)
        if role in ('low', 'mid', 'groove', 'arp', 'line', 'chords', 'vox', 'chop', 'bed', 'top'):
            score -= min(27, 15 * count)
        elif role in ('transition', 'fill', 'accent'):
            score -= min(14, 7 * count)
    if ctx.intent.moods:
        score += _mood_bonus(ctx.intent.moods, s, r['seconds'] or 0)
    if ctx.intent.category and cat == ctx.intent.category:
        score += 14
    if ctx.intent.role and role == ctx.intent.role:
        score += 14

    beats, eff_tempo = None, None
    if loop:
        if r['tempo']:
            eff_tempo, mult = _effective_tempo(r['tempo'], tempo)
            if not 20 <= eff_tempo <= 400:
                return
            try:
                beats = _timing(round(r['seconds'] * RATE), eff_tempo, tempo)[0]
            except (ValueError, OverflowError):
                return
            if beats < 1 or not beats.is_integer():
                return
            if ctx.wide or loose_tempo:
                if not ctx.wide and beats > 64 and (beats % 4 or role in ('transition', 'fill')):
                    return
                if beats > length or length % beats:
                    score -= 8
            elif beats > length:
                if beats != length * 2 or role in ('transition', 'fill'):
                    return
                score -= 7
            elif role not in ('fill', 'transition') and length % beats:
                return
            if role == 'groove' and (beats < 4 or beats % 4):
                return
            if group in TONAL and beats < 2:
                return
            score += (16 if beats % 4 == 0 else 7) + (4 if beats == length else 0)
            score += 16 - 140 * abs(math.log(eff_tempo / tempo))
            if mult != 1.0:
                score -= 6
        elif cat == 'ambient':
            # Unmeasured ambient loop acts like a continuous bed.
            beats = None
            score += 8
        else:
            return
    elif r['tempo'] and r['seconds'] > 60 / tempo and abs(r['tempo'] / tempo - 1) > .08 and not (ctx.wide or loose_tempo or group == 'fx'):
        return

    pitch, target = 0, r['note'] or ''
    if target:
        if ctx.key:
            can_auto = ctx.key_mode == 'auto' and (group in TONAL or group == 'fx' or ctx.part in FX_PARTS) and role != 'voice'
            if can_auto:
                pitch, target = _fit_key(target, r['mode'], ctx.key)
                if not target:
                    return
                score += (22 if target == ctx.key else 16) if r['mode'] else 8
                score -= abs(pitch) * 2.5
            elif role != 'voice':
                bonus = _unchanged_key_bonus(target, r['mode'], ctx.key)
                # An exact key label on a drum stem is weaker than a missing kit part.
                if ctx.smart and ctx.automatic_drums and not ctx.part and ctx.key_mode == 'auto':
                    bonus = min(12, bonus)
                score += bonus
        elif group in TONAL:
            score += 6 if r['mode'] else 3

    if r['match'] == 'flex' and r['flex'] not in ('air', 'user'):
        floor = {'snare': 96, 'clap': 96, 'hat': 60}.get(cat, 0)
        score += max(0, 6 - max(s.end, floor) / 50)
    profile = ctx.profiles.get((cat, r['kind'], role))
    proximity = None
    if profile:
        proximity = profile.proximity(s, r['seconds'], eff_tempo)
        score += proximity * (1.6 if r['match'] in ('compatible', 'open') else 1.)
    if r['match'] == 'compatible':
        bonus, why = _compatibility(r, s, ctx, tempo)
        score += bonus
        reason = why or reason or '同类采样'
    return {'id': r['id'], 'effectiveTempo': eff_tempo, 'score': score, 'match': r['match'], 'role': role, 'flex': r['flex'],
            'category': cat, 'kind': r['kind'], 'mode': bool(r['mode']), 'source': r['source'],
            'pitch': pitch, 'targetKey': target, 'note': r['note'], 'tempo': r['tempo'],
            'ident': r['ident'], 'seconds': r['seconds'], 'beats': beats, 'data': r['data'],
            'proximity': proximity, 'reason': reason}


_MOOD_TAGS = {
    'atmospheric': {'Atmosphere', 'Ambient', 'Airy', 'Pad', 'Reverb'},
    'warm': {'Soft', 'Acoustic', 'Pad', 'Atmosphere', 'Analog'},
    'bright': {'Bright', 'Clean', 'Bell', 'Arp', 'Hi-Hat'},
    'heavy': {'Heavy', 'Punchy', 'Deep', 'Sub Bass', '808', 'Impact'},
    'dark': {'Dark', 'Deep', 'Reese', 'Growl'},
    'dirty': {'Distorted', 'Analog', 'Noise', 'Growl', 'Processed'},
    'glitch': {'Glitch', 'Granular', 'Chop', 'Vocal Chop', 'Stutter'},
    'short': {'Short', 'Dry', 'Punchy'},
    'long': {'Long', 'Wet', 'Pad', 'Atmosphere', 'Texture'},
}


def _clip_labels(f):
    # The index includes parent paths and every category synonym (e.g. 钢琴
    # for all keys). Use only the clip's own labels for precise requests.
    labels = ' '.join(((f['name'] or '').casefold(), f['tags'] or '', f['category'] or '', f['kind'] or ''))
    return _KICKLESS_RE.sub(' nokick ', unicodedata.normalize('NFKC', labels).casefold())


def _concept_hit(terms, labels, words=None):
    if len(terms) == 1 and terms[0] in nature.ALIASES:
        return nature.matches(terms[0], labels)
    if terms and terms[0] in _NAME_TERMS:
        if _NAME_TERMS[terms[0]].search(labels):
            return True
    if 'vocalchop' in terms and re.search(r'(?<![a-z])vocal(?:\s+|[_-])?chops?(?![a-z])', labels):
        return True
    if 'rhodes' in terms and electric_piano(labels):
        return True
    if 'openhat' in terms or 'closedhat' in terms:
        if any(m[1] + 'hat' in terms for m in _HAT_PHRASE.finditer(labels)):
            return True
    if words is None:
        return any(t in labels for t in terms)
    return any(_has_term(labels, words, t) for t in terms)


def _files(db, pool, ctx):
    candidates = {r['id']: r for r in pool}
    need_kick = 'top' in ctx.roles and 'groove' not in ctx.roles and 'kick' not in ctx.categories
    intent = ctx.intent
    if any(terms[0] == 'shot' for terms in intent.exclude_terms):
        candidates = {i: row for i, row in candidates.items() if row['kind'] != 'shot'}
        if not candidates:
            return []
    if intent.concepts and len(candidates) >= 256:
        # A literal occurrence is required for every exact term check below.
        # Avoid fetching waveform and search data for obvious mismatches.
        for f in db.execute('''SELECT id,name,tags,category,kind FROM clips
                               WHERE id IN (SELECT value FROM json_each(?))''',
                            (json.dumps(list(candidates)),)):
            labels = _clip_labels(f)
            if any(not _concept_hit(terms, labels) for terms in intent.concepts):
                del candidates[f['id']]
        if not candidates:
            return []
    # A guitar exclusion must not remove electric pianos or acoustic drums.
    denied_guitar = [_TAG_FORMS[tag] for tag in _GUITAR_TAGS
                     if any(terms[0] in _TAG_FORMS[tag] for terms in intent.exclude_terms)]
    denied_main = {part for part, names in _INTENT_PARTS
                   if part in ('kick', 'snare', 'clap', 'hat', 'openhat', 'closedhat', 'cymbal', 'groove')
                   and any(term in terms for terms in intent.exclude_terms for term in (part, *names))}
    # A top loop may itself be named "Drum Loop No Kick". Use the loop's
    # classified role to exclude a part without excluding the opposite part.
    denied_loops = {_LOOP_EXCLUSIONS[terms[0]] for terms in intent.exclude_terms if terms[0] in _LOOP_EXCLUSIONS}
    denied_chop = any(terms[0] == 'vocalchop' for terms in intent.exclude_terms)
    denied_labels = [terms for terms in intent.exclude_terms if terms[0] not in _LOOP_EXCLUSIONS]
    out = []
    query = '''SELECT id,path,category,kind,pack,stamp,size,name,wave,state,fav,error,bpm_source,
                   key_source,tags,search,styles,manual FROM clips WHERE id IN (SELECT value FROM json_each(?))'''
    args = [json.dumps(list(candidates))]
    # Keep scoring and page boundaries identical, avoiding waveform/path
    # reads for rows that would be rejected by the keyword test below.
    require_word = intent.require_word and not intent.native_bpm
    if require_word:
        words = [w for w in intent.keywords if w not in intent.tones]
        if not words:
            return []
        query += ' AND (' + ' OR '.join('instr(search,?)>0' for _ in words) + ')'
        args.extend(words)
    for f in db.execute(query, args):
        r = candidates[f['id']]
        if (f['size'] is None or f['size'] <= 0 or f['state'] != 1 or f['error'] or
                f['category'] != r['category'] or f['kind'] != r['kind'] or
                not f['path'] or os.path.normcase(f['path']) in ctx.paths):
            continue
        if r['match'] == 'compatible' and (f['styles'] or '').strip('|'):
            continue
        if r['match'] in ('compatible', 'related') and json.loads(f['manual'] or '{}').get('usage') == 'special':
            continue
        if ctx.key and f['key_source'] == 'offset':
            continue
        r.update(f)
        if ctx.family and r['match'] in ('related', 'open'):
            actual = {_canonical_style(s) for s in (f['styles'] or '').strip('|').split('|')}
            family = next((s for s in ctx.family if s in actual), '')
            if r['match'] == 'related' and not family:
                continue
            if family:
                r['score'] += {'heavy dubstep': 13, 'tearout': 10, 'riddim': 7, 'dubstep': 3}[family]
                if r['match'] == 'open':
                    r['score'] += 12
            if r['category'] in ('bass', 'drums', 'kick'):
                sig = shape(r['data'])
                # Strong but articulated low end. Avoid rewarding a continuous
                # sub when another one is already present.
                if 'low' not in ctx.roles:
                    r['score'] += 8 * min(1, sig.low / .42)
                if sig.hits >= 2 and sig.crest > 5:
                    r['score'] += 4
        profile = ctx.profiles.get((r['category'], r['kind'], r['role']))
        if profile:
            accent = profile.rhythm(r)
            r['score'] += accent
            r['evidence'] = {'timbrePoints': round(r['proximity'], 2)}
            if accent:
                r['evidence']['accentPoints'] = round(accent, 2)
            if r['proximity'] > 4 or accent > 2.5:
                r['fit'] = '重音接近参考' if accent > 2.5 else '音色接近参考'
        if ctx.part and not match_part(r, ctx.part):
            continue
        if r['match'] == 'flex' and r['flex'] == 'air' and _pulsing_noise(f['name'], f['wave']):
            continue
        if ctx.automatic_drums and r['flex'] != 'user':
            if 'low' in ctx.roles and _drums_with_bass(r, f['name']):
                continue
            if _pitched_layer(r, f['name'], f['path']):
                continue
        if 'chords' in ctx.roles and (r['role'] in ('chop', 'vox', 'line', 'arp') and '|Chord|' in (f['tags'] or '')
                                     or r['category'] == 'bass' and _COMBINED_CHORDS.search(f['name'])):
            continue
        if (need_kick and r['category'] == 'kick' and r['kind'] == 'shot' and r['flex'] != 'user'
                and kick_layer(f['name'], os.path.basename(os.path.dirname(f['path'])), shape(r['data']))):
            continue
        if ctx.automatic_drums and (need_kick or 'low' in ctx.roles) and r['flex'] != 'user':
            bass_layer = _kick_bass(r, f['name'], f['path'])
            if bass_layer and 'low' in ctx.roles:
                continue
            if bass_layer == 'sub' and need_kick:
                r['score'] -= 26
        if (ctx.automatic_drums and 'kick' in ctx.categories and r['category'] == 'drums'
                and r['role'] == 'hit' and r['kind'] == 'shot' and r['seconds'] >= 1
                and re.search(r'beats?(?![a-z])|节拍', f['name'], re.I)):
            sig = shape(r['data'])
            if sig.hits >= 4 and sig.low > .45:
                continue
        r['take'] = _alternate(r['pack'], r['name'])
        if r['take'] in ctx.alternate_takes or _signature(r) in ctx.signatures:
            continue
        # Score natural-language intent concepts, moods, negations, & literal keyword hits
        r['intent_hit'] = 0
        if intent.raw:
            search_text = f['search'] or ''
            name_low = (f['name'] or '').casefold()
            tag_set = set((f['tags'] or '').strip('|').split('|'))
            concept_hits = 0
            if intent.exclude_terms or intent.concepts:
                labels = _clip_labels(f)
                label_words = set(re.findall(r'[a-z]+|[0-9]+', labels))
                if r['category'] == 'guitar' and any(_concept_hit(t, labels, label_words) for t in denied_guitar):
                    continue
                if denied_chop and r['category'] == 'vocal' and r['role'] == 'chop':
                    continue
                if r['kind'] == 'loop' and r['category'] == 'drums' and r['role'] in denied_loops:
                    continue
                if any(_concept_hit(terms, labels, label_words) for terms in denied_labels):
                    continue
                kickless = bool(re.search(r'(?<![a-z])(?:nokick|kickless|top loop)(?![a-z])|无底鼓', labels))
                if denied_main and r['role'] == 'groove' and not kickless:
                    continue
                for syns in intent.concepts:
                    if _concept_hit(syns, labels, label_words):
                        concept_hits += 1
                        r['score'] += 34
                        # Keep the analyser's dedicated electric piano tag ahead
                        # of legacy candidates inferred from separate labels.
                        if 'rhodes' in syns and 'Rhodes' in tag_set:
                            r['score'] += 6
            if intent.concepts and concept_hits != len(intent.concepts):
                continue  # A request for rain must not be padded out with unrelated beds.
            matched_kw = 0
            # A word in a filename is often copied to tags and search text.
            # Credit a mood once, even when it appears in all three places.
            tone_words = {w for m in intent.moods for w in _MOOD_POSITIVE.get(m, ())} if ctx.smart else set()
            literal_bpm = False
            for kw in intent.keywords:
                if intent.native_bpm and kw.endswith('bpm'):
                    if not r['tempo'] and re.search(r'(?<![0-9.])' + re.escape(kw) + r'(?![a-z0-9])', name_low):
                        literal_bpm = True
                        r['score'] += 18
                    continue
                if kw in intent.tones:
                    continue  # A parent folder cannot establish a timbre.
                if kw in search_text:
                    matched_kw += 1
                    if kw not in tone_words:
                        r['score'] += 18
            for mood in intent.moods:
                positive = _MOOD_POSITIVE.get(mood, ())
                tag_points = (24 if mood == 'glitch' else 14) if tag_set & _MOOD_TAGS.get(mood, set()) else 0
                name_points = 18 if any(w in name_low for w in positive) else 0
                if ctx.smart:
                    text_points = 12 if any(kw in positive and kw in search_text for kw in intent.keywords) else 0
                    r['score'] += max(tag_points, name_points, text_points)
                else:
                    r['score'] += tag_points + name_points
                if ((mood == 'warm' and _HARD_TONE.search(name_low)) or
                        any(w in name_low for w in _MOOD_CONFLICT.get(mood, ()))):
                    r['score'] -= 24
            # A part keyword alone does not confirm the requested genre, and
            # generic bass clips must not claim the requested timbre.
            style_hit = r.get('style_hit', False)
            if intent.tones:
                hit = r.get('tone_hit', False)
            else:
                hit = bool(concept_hits or matched_kw or
                           any(tag_set & _MOOD_TAGS.get(m, set()) for m in intent.moods))
            if intent.prompt_tags:
                clip_tags = {t.casefold() for t in tag_set}
                if not intent.native_bpm and _OPPOSITE_TAKE.get(intent.prompt_tags[-1]) in clip_tags:
                    continue
                hit = set(intent.prompt_tags).issubset(clip_tags)
            r['intent_hit'] = 2 * style_hit + int(hit)
            if not intent.native_bpm and len(intent.prompt_tags) > 1:
                # If the precise take runs out, prefer the requested source
                # (e.g. acoustic guitar) before trying other timbres.
                r['intent_hit'] = 2 * r['intent_hit'] + int(intent.prompt_tags[0] in clip_tags)
            if intent.native_bpm:
                # Within equal genre and sound matches prefer the native BPM,
                # never the half/double-time playback rate or a stale filename.
                r['intent_hit'] = 2 * r['intent_hit'] + int(r['tempo_hit'])
                hit = (hit or intent.require_word) and (r['tempo_hit'] or literal_bpm)
            genre_ok = (not intent.style or style_hit or
                        (r['match'] == 'exact' and ctx.reference == intent.style))
            if genre_ok and hit:
                r['reason'] = '匹配「' + intent.raw[:12] + '」'
            elif style_hit:
                r['reason'] = '曲风标签一致 · ' + r['reason']
            if require_word and not matched_kw:
                continue
        if f['fav']:
            r['score'] += 5
        if f['bpm_source'] == 'audio' and r['kind'] == 'loop':
            r['score'] -= 8
        if r['role'] == 'groove' and ('|Full Loop|' in (f['tags'] or '') or re.search(r'(?<![a-z])full(?![a-z])', f['name'], re.I)):
            r['score'] += 9
        out.append(r)
    return out


def _usable(row):
    try:
        info = os.stat(row['path'])
        return (stat.S_ISREG(info.st_mode) and info.st_size == row['size'] and
                (row['stamp'] is None or info.st_mtime_ns == row['stamp']))
    except (OSError, ValueError):
        return False


_TIER = {'exact': 3, 'related': 2, 'compatible': 1, 'flex': 1, 'open': 1}
_SHORTLIST = 8


def _select(pool, limit):
    # Scores in a (category, kind, role, pack) bucket always receive exactly
    # the same diversity penalty. Keep only its best member in the heap.
    buckets = defaultdict(list)
    for r in pool:
        if r.get('available', True):
            buckets[r['category'], r['kind'], r['role'], r['pack']].append(r)
    categories, kinds, roles, packs = Counter(), Counter(), Counter(), Counter()
    seen, alternates, chosen, queue = set(), set(), [], []

    def priority(r):
        score = r['score'] - 10 * categories[r['category']] - 6 * packs[r['pack']]
        score -= 10 * roles[r['role']] + 8 * max(0, kinds[r['kind']] - 3)
        return -_TIER[r['match']], -r.get('intent_hit', 0), -score, r['id']

    for k, rows in buckets.items():
        rows.sort(key=priority, reverse=True)
        heapq.heappush(queue, (priority(rows[-1]), k))
    while queue and len(chosen) < limit:
        old, key = heapq.heappop(queue)
        rows = buckets[key]
        r = rows[-1]
        rank = priority(r)
        if rank != old:
            # Penalties only grow, so an old priority is an optimistic bound.
            heapq.heappush(queue, (rank, key))
            continue
        rows.pop()
        if r['take'] not in alternates and _signature(r) not in seen:
            if 'available' not in r:
                r['available'] = _usable(r)
            if r['available']:
                seen.add(_signature(r))
                if r['take']:
                    alternates.add(_partner(r['take']))
                chosen.append(r)
                for counts, field in zip((categories, kinds, roles, packs), key):
                    counts[field] += 1
        if rows:
            heapq.heappush(queue, (priority(rows[-1]), key))
    return chosen


def _refine(rows, ctx):
    """Reorder only an equal-budget shortlist, keeping provenance tiers.

    Unexamined items outside it cannot benefit from escaping a penalty.
    Preselection already removed alternate takes and missing files.
    """
    scene = ctx.scene
    if not rows or not scene or not scene._pending:
        return rows
    top = rows[:_SHORTLIST]
    scene.analyse(ctx.cancelled)
    for row, (delta, hints, metrics) in zip(top, scene.comparisons(top, ctx.cancelled)):
        if ctx.cancelled and ctx.cancelled():
            return []
        row['score'] += delta
        if metrics:
            row.setdefault('evidence', {}).update(metrics)
        if hints:
            row['fit'] = ' · '.join(hints[:2])
    return _select(top, len(top)) + rows[len(top):]


def _annotate(row, item, ctx, style):
    match = row['match']
    label = ''
    if match == 'exact':
        label = next((s for s in item['styles'] if _canonical_style(s) == style), '')
    elif match == 'related':
        label = next((s for s in item['styles'] if _canonical_style(s) in ctx.family), '')
    elif match == 'open' and row['source'] in ('filename', 'folder', 'user'):
        label = next((s for s in item['styles'] if row.get('style_hit') and
                      _canonical_style(s) == ctx.intent.style), next(iter(item['styles']), ''))
    key = row['targetKey']
    harmony = ('unmarked' if not key else 'pitch' if not row['mode'] else
               'tonic' if key == ctx.key else 'relative' if key == _keys(ctx.key)[1] else 'known')
    item.update(role=row['role'], flex=row['flex'], style_source=row['source'],
                key_mode=row['mode'], match=match, matchStyle=label,
                pitch=row['pitch'], targetKey=key, reason=row.get('reason', ''),
                fit=row.get('fit', ''), evidence=row.get('evidence', {}),
                beats=row['beats'], effectiveBpm=row['effectiveTempo'], harmony=harmony, measure=details(row['data']))
    return item


def recommend(cat, q, cancelled=None):
    """Rank usable recordings, checking one extra result for pagination."""
    def interrupted():
        return dict(cancelled=True, items=[], matched=0, compatibleCount=0, hasMore=False)

    if cancelled and cancelled():
        return interrupted()
    group = q.get('group') or 'drums'
    role, kind = q.get('role') or '', q.get('kind') or ''
    category = q.get('category') or ''
    style = _canonical_style(q.get('style'))
    mode = q.get('mode') or 'smart'
    if '|' in style or len(style) > 80:
        raise ValueError('请选择一个参考曲风')
    if mode not in ('smart', 'strict', 'flex', 'wide') or kind not in ('', 'shot', 'loop'):
        raise ValueError('未知的推荐筛选条件')
    if (q.get('keyMode') or 'match') not in ('auto', 'match', 'any'):
        raise ValueError('未知的调性筛选方式')
    limit = min(48, max(1, _integer(q.get('limit'), 24, '推荐数量')))
    if mode == 'wide':
        style = ''
    tempo, bars = float(q.get('bpm') or 120), int(q.get('bars') or 4)
    if not math.isfinite(tempo) or not 20 <= tempo <= 400 or not 1 <= bars <= 16:
        raise ValueError('请检查工程速度和小节数')
    if q.get('key') and not _keys(q['key'])[0]:
        raise ValueError('请选择有效调性')
    seed = int(q.get('seed') or 0)
    db = cat.db
    db.execute('SAVEPOINT workbench_recommend')
    try:
        arrangement = _context(db, q)
        ctx = replace(arrangement, cancelled=cancelled)
        # Apply natural-language intent overrides while keeping style/BPM/key/arrangement intact!
        intent = ctx.intent
        if intent.raw:
            if intent.part:
                ctx.part = intent.part
                category = ''
                role = intent.role or ''
                group = 'fx' if intent.part in FX_PARTS else 'drums'
            elif intent.category:
                ctx.part = ''
                category = intent.category
                role = intent.role or ''
                if intent.group:
                    group = intent.group
            elif intent.role or intent.group:
                if intent.group and intent.group != group:
                    category = ''
                ctx.part = ''
                role = intent.role
                if intent.group:
                    group = intent.group
            if intent.kind:
                kind = intent.kind
        if ctx.part:
            group = 'fx' if ctx.part in FX_PARTS else 'drums'
        if ctx.wide:
            ctx.categories, ctx.roles = set(), set()
        if ctx.key_mode == 'any':
            ctx.key = ''
        if ctx.smart:
            ctx.explicit_role = bool(role or ctx.part)
            prompt_family = (not style and group == 'bass' and _canonical_style(intent.raw) == 'heavy bass')
            ctx.reference = style or ('heavy bass' if prompt_family else '')
            if prompt_family or q.get('supplement') is True:
                ctx.family = palette.FAMILIES.get(ctx.reference, ())
            if ctx.tracks:
                ctx.scene = timeline.Scene(ctx.tracks, tempo, 4 * bars, group, _usable, cancelled)
        ctx.automatic_drums = group == 'drums' and (bool(ctx.part) or not (category or role))
        cats, roles = _allowed(ctx, group, category, role) if not ctx.part else ([], [])
        selected = []
        has_more = False
        if ((ctx.part or (cats and roles)) and (style or mode != 'strict') and
                not (ctx.key_mode != 'any' and ctx.conflict and not ctx.key and group in TONAL)):
            files = []
            passes = [(style, mode, False)]
            if style and mode == 'smart':
                passes.append((style, mode, True))
                if q.get('supplement') is True:
                    if ctx.family:
                        passes.extend(((style, 'related', False), (style, 'related', True)))
                    passes.append(('', 'compatible', False))
                    # An explicit sound can be rare. If nothing qualifies, try
                    # the smart tempo range on unlabelled loops only. Keep all
                    # instrument, style, keyword, harmony and exclusion checks.
                    if intent.concepts and kind != 'shot':
                        passes.append(('', 'compatible', True))
            for requested, search_mode, loose in passes:
                # Probe a fixed window for every Smart page size. In particular
                # a small limit must not suppress a same-style tempo pass that
                # would change the first choice with a larger limit.
                window = 49 if ctx.smart else limit + 1
                if search_mode in ('related', 'compatible') and not loose and len(selected) >= max(limit + 1, _SHORTLIST):
                    break
                rescue = search_mode == 'compatible' and loose
                if rescue and len(selected) > limit:
                    break
                search = replace(ctx, exclude=ctx.exclude | {r['id'] for r in files})
                # The next page can use a relaxed loop only once normal matches
                # run out. Check for one usable, distinct recording without
                # mixing it into this page or changing the refinement shortlist.
                probe = rescue and bool(selected)
                if probe:
                    search.signatures = ctx.signatures | {_signature(r) for r in selected}
                    search.alternate_takes = ctx.alternate_takes | {
                        _partner(r['take']) for r in selected if r['take']}
                for page in _pool(db, search, group, cats, roles, requested, search_mode,
                                  'loop' if rescue else kind, tempo, bars * 4, seed, loose_tempo=loose):
                    if cancelled and cancelled():
                        return interrupted()
                    added = _files(db, page, search)
                    if not added:
                        continue
                    if probe:
                        if _select(added, 1):
                            has_more = True
                            break
                        continue
                    if rescue:
                        for row in added:
                            row['reason'] = '放宽速度和长度 · ' + row['reason']
                    files.extend(added)
                    selected = _select(files, window)
                    if len(selected) >= window:
                        break
                    files = [r for r in files if r.get('available', True)]
                # _pool can stop between pages without yielding another result.
                if cancelled and cancelled():
                    return interrupted()
                if len(selected) >= window:
                    break
        selected = _refine(selected, ctx)
        has_more = has_more or len(selected) > limit
        selected = selected[:limit]
        for r in selected:
            if r['flex'] and r['match'] != 'flex' and not db.execute(
                    'SELECT 1 FROM flexible WHERE id=?', (r['id'],)).fetchone():
                r['flex'] = ''
        items = [_annotate(r, filemeta(db.execute('SELECT * FROM clips WHERE id=?', (r['id'],)).fetchone()),
                           ctx, style) for r in selected]
        if cancelled and cancelled():
            return interrupted()
        return dict(items=items, hasMore=has_more,
                    matched=sum(r['match'] == 'exact' for r in selected),
                    compatibleCount=sum(r['match'] == 'compatible' for r in selected),
                    relatedCount=sum(r['match'] == 'related' for r in selected),
                    advice=ctx.scene.advice() if ctx.scene else '',
                    intent=intent.raw,
                    intentGroup=group if intent.raw else '',
                    inferredKey=arrangement.key if not q.get('key') else '', conflict=arrangement.conflict,
                    hasGroove='groove' in arrangement.roles, hasLow='low' in arrangement.roles,
                    hasKick='kick' in arrangement.categories, hasTop='top' in arrangement.roles,
                    hasBackbeat=bool({'snare', 'clap'} & arrangement.categories),
                    hasChords='chords' in arrangement.roles)
    finally:
        db.execute('RELEASE workbench_recommend')
