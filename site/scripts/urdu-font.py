"""Cuts Jameel Noori Nastaleeq down to what the site's Urdu text needs.

The full font is 13.8 MB, because it holds some 20,000 ready-made joined shapes.
This keeps the shapes the site's own words use, plus every plain joined letter.
Run it again after adding Urdu text: a new word can come out with letters missing.

    pip install fonttools brotli uharfbuzz
    npm run build
    python scripts/urdu-font.py "C:/Windows/Fonts/Jameel Noori Nastaleeq.ttf"

Writes public/fonts/jameel-noori-nastaleeq.woff2.
"""
import html, itertools, pathlib, re, sys

import uharfbuzz as hb
from fontTools import subset

SITE = pathlib.Path(__file__).resolve().parent.parent
OUT = SITE / 'public' / 'fonts' / 'jameel-noori-nastaleeq.woff2'
LETTERS = 'ءآأؤئابپتٹثجچحخدڈذرڑزژسشصضطظعغفقکگلمنںوہۂۃھیےكيىه'
EXTRA = '۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩،؛؟۔٪٫٬ـًٌٍَُِّْٰٔ'

source = sys.argv[1]
words = set()
for page in [*(SITE / 'src').rglob('*.html'), *(SITE / 'src').rglob('*.json'), SITE / 'build.mjs',
             *(SITE / 'dist').glob('*.html'), *(SITE / 'dist' / 'ur').glob('*.html')]:
    words.update(re.findall(r'[\u0600-\u06ff\u200c\u200d]+', html.unescape(page.read_text(encoding='utf-8'))))

face = hb.Face(hb.Blob.from_file_path(source))
font = hb.Font(face)


def glyphs(text, features, steps=False):
    buf = hb.Buffer()
    buf.add_str(text)
    buf.direction, buf.script, buf.language = 'rtl', 'Arab', 'ur'
    seen = set()
    if steps:
        # A joined shape is often reached through others that never show, and
        # without those the font cannot get to it.
        buf.set_message_func(lambda message: seen.update(g.codepoint for g in buf.glyph_infos) or True)
    hb.shape(font, buf, features)
    return seen | {g.codepoint for g in buf.glyph_infos}


keep = {0}
for word in words:
    keep |= glyphs(word, {}, steps=True)
used = len(keep)
for n in (1, 2, 3):
    for combo in itertools.product(LETTERS, repeat=n):
        keep |= glyphs(''.join(combo), {'rlig': False})
for mark in EXTRA:
    keep |= glyphs(mark, {}) | glyphs('ب' + mark, {'rlig': False})

options = subset.Options(flavor='woff2', hinting=False, layout_closure=False, layout_features=['*'], notdef_outline=True)
cut = subset.load_font(source, options)
names = cut.getGlyphOrder()
s = subset.Subsetter(options)
s.populate(glyphs=[names[g] for g in keep], unicodes=[ord(c) for c in LETTERS + EXTRA + '\u200c\u200d'])
s.subset(cut)
OUT.parent.mkdir(parents=True, exist_ok=True)
subset.save_font(cut, str(OUT), options)

# The cut font must draw every word on the site exactly as the full one does.
from fontTools.ttLib import TTFont

small = TTFont(OUT)
small.flavor = None
tmp = OUT.with_suffix('.tmp.ttf')
small.save(tmp)
cut_font = hb.Font(hb.Face(hb.Blob(tmp.read_bytes())))
tmp.unlink()


def drawn(f, text):
    buf = hb.Buffer()
    buf.add_str(text)
    buf.direction, buf.script, buf.language = 'rtl', 'Arab', 'ur'
    hb.shape(f, buf, {})
    return [(f.glyph_to_string(i.codepoint), p.x_advance, p.x_offset, p.y_offset) for i, p in zip(buf.glyph_infos, buf.glyph_positions)]


shape = lambda f, t: [g[1:] for g in drawn(f, t)]
wrong = [w for w in words if shape(font, w) != shape(cut_font, w)]
print(f'{len(words)} words, {used} shapes used, {len(keep)} kept, {OUT.stat().st_size // 1024} KB, {len(wrong)} drawn differently', *wrong[:10])
sys.exit(bool(wrong))
