"""Gives the trimmed Song face half-width punctuation, after trim-song.py.

python halve-song.py Moondog/MoondogSong-Regular.ttf
On a phone in Chinese, iOS sets punctuation half as wide and then adds the space a line needs. It takes the
half-width shapes from the font's hwid feature; without them the space comes on top of a full-width mark, and
every comma is one and a half characters wide. The new glyphs point at the marks already there.
Needs only Python. Running it twice changes nothing.
"""
import math
import struct
import sys

MARKS = "、。，．：；！？（）《》〈〉「」『』【】〔〕［］｛｝〖〗〘〙"


def u16(data, at):
    return struct.unpack_from(">H", data, at)[0]


def checksum(data):
    data += b"\0" * (-len(data) % 4)
    return sum(struct.unpack(f">{len(data) // 4}I", data)) & 0xFFFFFFFF


def characters(cmap):
    """Character to glyph, from the format 4 table."""
    found = {}
    for record in range(u16(cmap, 2)):
        at = struct.unpack_from(">I", cmap, 8 + record * 8)[0]
        if u16(cmap, at) != 4:
            continue
        count = u16(cmap, at + 6) // 2
        ends, starts = at + 14, at + 16 + count * 2
        deltas, offsets = starts + count * 2, starts + count * 4
        for n in range(count):
            start, delta, offset = u16(cmap, starts + n * 2), u16(cmap, deltas + n * 2), u16(cmap, offsets + n * 2)
            for code in range(start, min(u16(cmap, ends + n * 2), 0xFFFE) + 1):
                glyph = code if offset == 0 else u16(cmap, offsets + n * 2 + offset + (code - start) * 2)
                if offset == 0 or glyph:
                    found[code] = (glyph + delta) & 0xFFFF
    return found


def single_substitutions(gsub, wanted):
    """Glyph to glyph, from the single substitutions of one feature."""
    features, lookups, found = u16(gsub, 6), u16(gsub, 8), {}
    for n in range(u16(gsub, features)):
        record = features + 2 + n * 6
        if gsub[record:record + 4] != wanted:
            continue
        feature = features + u16(gsub, record + 4)
        for index in range(u16(gsub, feature + 2)):
            lookup = lookups + u16(gsub, lookups + 2 + u16(gsub, feature + 4 + index * 2) * 2)
            for part in range(u16(gsub, lookup + 4)):
                table = lookup + u16(gsub, lookup + 6 + part * 2)
                kind = u16(gsub, lookup)
                if kind == 7:
                    kind, table = u16(gsub, table + 2), table + struct.unpack_from(">I", gsub, table + 4)[0]
                assert kind == 1, "only single substitutions are expected"
                coverage = table + u16(gsub, table + 2)
                if u16(gsub, coverage) == 1:
                    covered = [u16(gsub, coverage + 4 + i * 2) for i in range(u16(gsub, coverage + 2))]
                else:
                    ranges = [struct.unpack_from(">HH", gsub, coverage + 4 + i * 6) for i in range(u16(gsub, coverage + 2))]
                    covered = [glyph for first, last in ranges for glyph in range(first, last + 1)]
                for i, glyph in enumerate(covered):
                    one = u16(gsub, table) == 1
                    found[glyph] = (glyph + u16(gsub, table + 4)) & 0xFFFF if one else u16(gsub, table + 6 + i * 2)
    return found


def substitution_table(features):
    """A GSUB with the same single substitutions for every script."""
    scripts, tags = [b"DFLT", b"cyrl", b"grek", b"hani", b"kana", b"latn"], sorted(features)
    script = struct.pack(">HHHHH", 4, 0, 0, 0xFFFF, len(tags)) + b"".join(struct.pack(">H", n) for n in range(len(tags)))
    script_list = struct.pack(">H", len(scripts)) + b"".join(struct.pack(">4sH", tag, 2 + 6 * len(scripts)) for tag in scripts) + script
    feature_list = struct.pack(">H", len(tags)) + b"".join(struct.pack(">4sH", tag, 2 + 6 * len(tags) + 6 * n) for n, tag in enumerate(tags))
    feature_list += b"".join(struct.pack(">HHH", 0, 1, n) for n in range(len(tags)))
    lookups = []
    for tag in tags:
        pairs = sorted(features[tag].items())
        coverage = struct.pack(">HH", 1, len(pairs)) + b"".join(struct.pack(">H", glyph) for glyph, _ in pairs)
        change = struct.pack(">HHH", 2, 6 + 2 * len(pairs), len(pairs)) + b"".join(struct.pack(">H", other) for _, other in pairs)
        lookups.append(struct.pack(">HHHH", 1, 0, 1, 8) + change + coverage)
    lookup_list, at = struct.pack(">H", len(lookups)), 2 + 2 * len(lookups)
    for lookup in lookups:
        lookup_list += struct.pack(">H", at)
        at += len(lookup)
    lookup_list += b"".join(lookups)
    first = 10 + len(script_list)
    return struct.pack(">HHHHH", 1, 0, 10, first, first + len(feature_list)) + script_list + feature_list + lookup_list


def measures(table, header, count):
    """Every glyph's own advance and bearing; the trimmed font writes an advance they share only once."""
    told = u16(header, 34)
    last, rest = table[told * 4 - 4:told * 4 - 2], table[told * 4:]
    return table[:told * 4] + b"".join(last + rest[n * 2:n * 2 + 2] for n in range(count - told))


path = sys.argv[1]
font = open(path, "rb").read()
tables = {}
for n in range(u16(font, 4)):
    tag, _, at, length = struct.unpack_from(">4sIII", font, 12 + n * 16)
    tables[tag] = font[at:at + length]

vertical = single_substitutions(tables[b"GSUB"], b"vert")
if single_substitutions(tables[b"GSUB"], b"hwid"):
    sys.exit("It has half-width punctuation already.")

count, em = u16(tables[b"maxp"], 4), u16(tables[b"head"], 18)
assert u16(tables[b"head"], 50) == 1, "long glyph offsets are expected"
glyphs, places = tables[b"glyf"], list(struct.unpack(f">{count + 1}I", tables[b"loca"]))
across, down = measures(tables[b"hmtx"], tables[b"hhea"], count), measures(tables[b"vmtx"], tables[b"vhea"], count)
half = {}
cmap, most_points, most_contours = characters(tables[b"cmap"]), 0, 0
for mark in MARKS:
    glyph = cmap[ord(mark)]
    at = places[glyph]
    contours, left, bottom, right, top = struct.unpack_from(">5h", glyphs, at)
    assert contours > 0 and u16(across, glyph * 4) == em
    shift = 0 if right <= em // 2 else -(em // 2)
    assert left + shift >= 0 and right + shift <= em // 2, f"{mark} is wider than half"
    most_contours = max(most_contours, contours)
    most_points = max(most_points, u16(glyphs, at + 10 + contours * 2 - 2) + 1)
    half[glyph] = count + len(half)
    # One component, the mark itself, moved by whole units (flags: words, x and y, round).
    glyphs += struct.pack(">5hHHhh", -1, left + shift, bottom, right + shift, top, 0x0007, glyph, shift, 0)
    glyphs += b"\0" * (-len(glyphs) % 4)
    places.append(len(glyphs))
    across += struct.pack(">Hh", em // 2, left + shift)
    down += down[glyph * 4:glyph * 4 + 4]

total = count + len(half)
maxp = bytearray(tables[b"maxp"])
struct.pack_into(">H", maxp, 4, total)
for at, value in ((10, most_points), (12, most_contours), (28, 1), (30, 1)):
    struct.pack_into(">H", maxp, at, max(value, u16(maxp, at)))
tables |= {b"maxp": bytes(maxp), b"glyf": glyphs, b"loca": struct.pack(f">{total + 1}I", *places), b"hmtx": across, b"vmtx": down}
for tag in (b"hhea", b"vhea"):
    tables[tag] = tables[tag][:34] + struct.pack(">H", total)
tables[b"GSUB"] = substitution_table({b"vert": vertical, b"hwid": half})
tables[b"head"] = tables[b"head"][:8] + b"\0\0\0\0" + tables[b"head"][12:]

tags = sorted(tables)
power = int(math.log2(len(tags)))
at, directory, body = 12 + 16 * len(tags), b"", b""
for tag in tags:
    if tag == b"head":
        head = at + len(body)
    directory += struct.pack(">4sIII", tag, checksum(tables[tag]), at + len(body), len(tables[tag]))
    body += tables[tag] + b"\0" * (-len(tables[tag]) % 4)
font = bytearray(font[:4] + struct.pack(">HHHH", len(tags), 16 << power, power, 16 * len(tags) - (16 << power)) + directory + body)
struct.pack_into(">I", font, head + 8, (0xB1B0AFBA - checksum(bytes(font))) & 0xFFFFFFFF)
open(path, "wb").write(font)
print(f"{len(half)} half-width marks")
