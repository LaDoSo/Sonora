"""Repair path-derived instrument evidence without decoding source samples."""
import os
import unicodedata

import guidance
import sonic


# Filter before materialising waveforms and measurement data. The parser is
# authoritative: these substrings alone are not enough to change a label.
_CANDIDATES = """
SELECT c.*, s.data FROM clips c JOIN signals s USING(id)
WHERE c.state=1 AND (
    (c.category='other' AND c.name LIKE '%exhaust%')
    OR c.name GLOB '*[Ａ-Ｚａ-ｚ]*'
    OR (c.category='cymbal' AND (c.name LIKE '%hat%' OR c.name LIKE '%踩镲%'
                               OR c.name LIKE '%ハイハット%'))
    OR (c.tags NOT LIKE '%|Pad|%' AND (c.name LIKE '%pad%' OR c.name LIKE '%音垫%'
                                      OR c.name LIKE '%铺底%'))
    OR (c.category='synth' AND c.tags LIKE '%|Pad|%'
        AND (c.path LIKE '%padé%' OR c.path LIKE '%padÉ%'))
)"""


def _repair(values):
    edits = values['manual']
    if 'category' in edits:
        return False
    path = values['path']
    old, tags = values['category'], values['tags']
    parsed = sonic.hints(path)
    new, labels = parsed['category'], parsed['tags']
    obsolete = None
    if old == 'cymbal' and new == 'hat' and 'Hi-Hat' in labels:
        obsolete = 'Cymbal'
    elif old == 'other' and new == 'fx' and sonic._NUMBERED_EXHAUST.search(os.path.basename(path)):
        pass
    elif (old == 'synth' and 'Pad' in tags and 'Pad' not in labels
          and 'padé' in unicodedata.normalize('NFKC', path).casefold()):
        obsolete = 'Pad'
    elif old != new or 'Pad' not in labels or 'Pad' in tags:
        return False
    values['category'] = new
    if 'tags' not in edits:
        kept = [tag for tag in tags if tag != obsolete]
        values['tags'] = list(dict.fromkeys([*labels, *kept]))[:8]
    return (old, tags) != (values['category'], values['tags'])


def repair_classifications(db, filemeta, metadata):
    """Refresh changed clips and their evidence. Caller owns the transaction and version."""
    changed = 0
    for row in db.execute(_CANDIDATES).fetchall():
        values = filemeta(row)
        if not _repair(values):
            continue
        fields = metadata(row['path'], values)
        db.execute('UPDATE clips SET category=?,tags=?,search=? WHERE id=?',
                   (fields[0], fields[4], fields[-1], row['id']))
        guidance.store(db, row['id'], row['path'], row['pack'], values, values['manual'], row['data'])
        changed += 1
    return changed
