"""Trims Noto Serif SC to the Chinese serif the iPhone app carries.

pip install fonttools, then: python trim-song.py 'NotoSerifSC[wght].ttf' Moondog/MoondogSong-Regular.ttf
Then: python halve-song.py Moondog/MoondogSong-Regular.ttf
The source is github.com/google/fonts, ofl/notoserifsc, under the SIL Open Font License (Moondog/MoondogSong-OFL.txt).
It keeps GB 2312 and the common half of Big5, so song names in traditional characters are whole too. Rarer
characters fall back to the system's own. Latin letters are left out: the system's serif has them.
"""
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


def coded(codec, rows, cells):
    found = set()
    for row in rows:
        for cell in cells:
            try:
                found.add(ord(bytes([row, cell]).decode(codec)))
            except (UnicodeDecodeError, TypeError):
                pass
    return found


source, target = sys.argv[1:]
font = TTFont(source)
instantiateVariableFont(font, {"wght": 400}, inplace=True)

characters = coded("gb2312", range(0xA1, 0xF8), range(0xA1, 0xFF))
characters |= coded("big5", range(0xA4, 0xC7), [*range(0x40, 0x7F), *range(0xA1, 0xFF)])
characters = {each for each in characters if each >= 0x2E80}
characters |= set(range(0x3000, 0x3020)) | set(range(0xFF01, 0xFF5F))

options = subset.Options()
options.hinting = False
options.layout_features = ["ccmp", "locl", "vert"]
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=characters)
subsetter.subset(font)

# A name of its own, so it never stands in for a full Noto Serif SC.
names = {1: "Moondog Song", 2: "Regular", 3: "Moondog Song Regular", 4: "Moondog Song Regular", 6: "MoondogSong-Regular"}
for record in font["name"].names:
    if record.nameID in names:
        record.string = names[record.nameID]
# As tall as the system's serif, so a line with Chinese in it stands no further from the next.
font["hhea"].ascent, font["hhea"].descent, font["hhea"].lineGap = 950, -250, 0
font["OS/2"].sTypoAscender, font["OS/2"].sTypoDescender, font["OS/2"].sTypoLineGap = 950, -250, 0
font.save(target)
print(f"{len(font.getBestCmap())} characters")
