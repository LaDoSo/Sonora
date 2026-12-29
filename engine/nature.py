"""Local sound-name vocabulary shared by catalogue search and audition suggestions.

Match the clip name and its tags. A parent pack, generic Atmosphere label or
the word 'wave' in a synth name is not evidence of a particular recording.
"""
import re


ALIASES = {
    'water': '水 水声 水音 流水 水流 溪流 溪水 河水 水花 瀑布 水泡 水龙头 water waters stream river bubble aqua waterfall',
    'waterdrop': '水滴 滴水 waterdrop waterdrops',
    'rain': '雨 下雨 雨声 雨滴 雨天 雷雨 小雨 大雨 暴雨 细雨 雨水 rain rainfall rainstorm drizzle raindrops',
    'wind': '风 风声 微风 大风 狂风 海风 wind breeze',
    'thunder': '雷 雷声 打雷 thunder thunderstorm',
    'bird': '鸟 鸟声 鸟鸣 鸟叫 小鸟 bird birds birdsong birdcall',
    'ocean': '海 海浪 海边 大海 海岸 海滩 海水 海声 ocean sea waves shore beach seaside',
    'forest': '森林 树林 林间 雨林 热带雨林 丛林 forest woods rainforest woodland jungle',
}
KEYS = {word: key for key, words in ALIASES.items() for word in words.split()}
KEYS.update(dict.fromkeys(('rain forest', 'rain-forest', 'rain_forest'), 'forest'))
KEYS.update({'water' + sep + suffix: 'waterdrop'
             for sep in (' ', '-', '_') for suffix in ('drop', 'drops')})

# Recognise these names before individual weather words. Preserve explicit
# negative terms ("wind -up") and require boundaries on the complete name.
NAME_PHRASES = {
    name: re.compile(r'(?<![a-z])' + name.replace(' ', r'(?!\s+-[a-z0-9])[\s_.-]+') +
                     (r's?' if name.startswith(('sea ', 'jungle ')) else '') + r'(?![a-z])')
    for name in ('wind up', 'wind forward', 'sea lion', 'sea siren', 'jungle kick', 'jungle gym')
}
NAME_PHRASES.update({name + 's': pattern for name, pattern in NAME_PHRASES.items()
                     if pattern.fullmatch(name + 's')})


def _pattern(english, chinese):
    return re.compile(r'(?<![a-z])(?:' + english + r')(?![a-z])|' + chinese)


# Treat digits, underscores and punctuation as word separators in sample names.
# Allow named compounds (WaterDrop, RainStorm), but not arbitrary prefixes
# (watermark, train, rewind) or one-character fragments of unrelated words.
_MATCH = {
    # Do not cross a packed tag delimiter between unrelated Water and Drop.
    'waterdrop': _pattern(r'water[\s_.-]*(?:drops?|drips?)', r'水滴|滴水'),
    'water': _pattern(r'waters?|water(?:falls?|drops?|drips?|splashes|splash|stream|flow|foley|bubbles?|sounds?)|'
                      r'underwater|streams?|rivers?|aqua|bubbles?|drips?|dripping',
                      r'水[声音滴泡流花面波池潭柱管泵底下中]|水龙头|[滴河溪泉湖海倒泼洒溅落潜开]水|流水(?!线)|溪流|瀑布|(?<![一-鿿])水(?![一-鿿])'),
    'rain': _pattern(r'rain(?![ _-]+forest(?![a-z]))|rains|rainfall|rainstorms?|raindrops?|raining|rainy|drizzle|drizzling|heavyrain|lightrain',
                     r'雨[声滴天点水]|[下雷小大暴细骤阵]雨(?!林)|(?<![一-鿿])雨(?![一-鿿])'),
    'wind': _pattern(r'wind(?![\s_.-]+(?:up|forward)(?![a-z]))s?'
                     r'(?![\W_]*(?:chimes?|bells?|instruments?|sections?)(?![a-z]))|windy|windstorm|breezes?|gusts?',
                     r'风[声吹噪]|[微大狂寒阵台暴海]风(?![铃琴格])|(?<![一-鿿])风(?![一-鿿])'),
    'thunder': _pattern(r'thunder|thunderstorms?|thunderclaps?|thundering',
                        r'雷[声鸣雨电]|[打响闷]雷|(?<![一-鿿])雷(?![一-鿿])'),
    'bird': _pattern(r'birds?|birdsongs?|birdcalls?|birdies|seagulls?|gulls?|seabirds?|chirping',
                     r'鸟[声鸣叫]|小鸟|海鸥|(?<![一-鿿])鸟(?![一-鿿])'),
    'ocean': _pattern(r'oceans?|seas?(?![\W_]*(?:lion|siren)s?(?![a-z]))|shores?|beaches|beach|seaside|'
                      r'seashore|coast|oceanwaves?|seawaves?', r'海[浪边岸滩水声潮]|大海|(?<![一-鿿])海(?![一-鿿])'),
    'forest': _pattern(r'forests?|rainforest|woods|woodland|jungle(?![\s_.-]+(?:kicks?|gyms?)(?![a-z]))',
                       r'森林|树林|林间|丛林|雨林'),
}
_WAVES = _pattern(r'waves?', r'波浪')
_SURF = _pattern(r'water|seagulls?|underwater|tides?|surf', r'海鸥')


# Cheap required fragments for cold scans of pre-existing catalogues. The
# precise patterns still enforce word boundaries and reject unrelated sounds.
_FRAGMENTS = {
    'waterdrop': ('water', '水'),
    'water': ('water', 'stream', 'river', 'aqua', 'bubble', 'drip', '水', '溪', '瀑'),
    'rain': ('rain', 'drizz', '雨'),
    'wind': ('wind', 'breeze', 'gust', '风'),
    'thunder': ('thunder', '雷'),
    'bird': ('bird', 'gull', 'chirp', '鸟', '海鸥'),
    'ocean': ('ocean', 'sea', 'shore', 'beach', 'coast', 'wave', '海', '波'),
    'forest': ('forest', 'woods', 'woodland', 'jungle', '林'),
}


def matches(key, labels):
    if not any(map(labels.__contains__, _FRAGMENTS[key])):
        return False
    return bool(_MATCH[key].search(labels) or
                (key == 'ocean' and _WAVES.search(labels) and _SURF.search(labels)))


def _terms(ascii_only):
    terms = (w for w in KEYS if w.isascii() == ascii_only and len(w) > 1)
    return '|'.join(map(re.escape, sorted(terms, key=len, reverse=True)))


# Also accept short phrases like 我想要水的声音 or 不要水和鸟, without
# splitting unrelated words such as 水晶、风格 or 雷鬼.
_SINGLE = r'[水雨风雷鸟海](?=$|[^一-鿿]|[的和或吗么呢吧啊呀]|以及|上升|下落|下降|冲击|撞击|氛围|环境|拟音|采样|素材|循环|不要|不含|排除|去掉)'
_PREFIX = r'(?:(?<![一-鿿])|(?<=[找要听有带加点些配像给的和或种段个])|(?<=以及|给我|播放|推荐|氛围|自然|环境)|(?<=环境音|环境声))'
# Keep compounds intact on both sides of a negation. A bell or a rain
# forest can still be recognized after skipping the preceding adjective.
_MULTI = (r'(?<![a-z])(?:' + _terms(True) + r')(?![a-z])|'
          r'(?!(?:流水线|[微大狂海]风[铃琴格]|[小大暴细下雷]雨林))(?:' + _terms(False) + ')')
NEG_TARGET = '(?:' + _MULTI + '|' + _SINGLE + ')'
_REQUEST = re.compile(_MULTI + '|' + _PREFIX + _SINGLE)


def normalize_request(text):
    """Canonicalize an already casefolded, positive intent after parsing negation."""
    return _REQUEST.sub(lambda m: ' ' + KEYS[m[0]] + ' ', text)
