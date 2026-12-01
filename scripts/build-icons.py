"""Regenerate the Windows artwork from the three pixel drawings in source.svg.

Requires Pillow. Run from any directory with: python scripts/build-icons.py
"""
from io import BytesIO
from math import ceil, floor
from pathlib import Path
import struct
import xml.etree.ElementTree as ET

from PIL import Image, ImageColor, ImageFilter


ICONS = Path(__file__).resolve().parents[1] / "src-tauri" / "icons"
SVG = "{http://www.w3.org/2000/svg}"
FROST = "#FCFAF8"
FRAMES = (16, 20, 24, 28, 32, 40, 48, 64, 96, 128, 256)


def layer(group, grid):
    color = ImageColor.getrgb(group.attrib["fill"])
    mask = Image.new("L", (grid, grid))
    # Pixel coverage preserves the half-pixel, centered stem in the 16 px drawing.
    for rect in group.findall(SVG + "rect"):
        x, y, w, h = (float(rect.attrib[k]) for k in ("x", "y", "width", "height"))
        for j in range(floor(y), ceil(y + h)):
            dy = min(j + 1, y + h) - max(j, y)
            for i in range(floor(x), ceil(x + w)):
                dx = min(i + 1, x + w) - max(i, x)
                mask.putpixel((i, j), max(mask.getpixel((i, j)), round(255 * dx * dy)))
    return color, mask


def draw_mark(master, size):
    grid = 16 if size == 16 else 24 if size < 32 else 33
    drawing = master.find(f".//{SVG}g[@id='switchback-{grid}']")
    mark = Image.new("RGBA", (size, size))
    for group in drawing.findall(SVG + "g"):
        color, original = layer(group, grid)
        mask = original.resize(mark.size, Image.Resampling.NEAREST)
        if size == 32 and group is drawing[-1]:
            # 33 → 32 nearest-neighbor sampling skips the entire middle column.
            # Give the one-cell stem half coverage on each side of the true axis.
            for y in range(size):
                source_y = (2 * y + 1) * grid // (2 * size)
                if original.getpixel((16, source_y)) and not mask.getpixel((15, y)):
                    mask.putpixel((15, y), 128)
                    mask.putpixel((16, y), 128)
        fill = Image.new("RGBA", mark.size, color)
        fill.putalpha(mask)
        mark.alpha_composite(fill)

    return mark


def windows_icon(mark):
    # A stepped outer rim supplies contrast on dark shell surfaces. The actual
    # mark retains its original colors and outside the rim the padding is clear.
    radius = max(1, round(mark.width / 33))
    rim = mark.getchannel("A").filter(ImageFilter.MaxFilter(2 * radius + 1))
    shell = Image.new("RGBA", mark.size, FROST)
    shell.putalpha(rim)
    shell.alpha_composite(mark)
    return shell


def png_bytes(image):
    with BytesIO() as stream:
        image.save(stream, format="PNG")
        return stream.getvalue()


def write_asset(name, data):
    path = ICONS / name
    if not path.exists() or path.read_bytes() != data:
        path.write_bytes(data)


def write_ico(frames):
    # Supply each PNG frame directly. ICO thumbnail generators otherwise
    # resample the biggest image and discard the two hand-drawn small variants.
    entries, payloads = [], []
    offset = 6 + 16 * len(FRAMES)
    for size in FRAMES:
        data = frames[size]
        entries.append(struct.pack("<4B2H2I", size % 256, size % 256,
                                   0, 0, 1, 32, len(data), offset))
        payloads.append(data)
        offset += len(data)
    header = struct.pack("<3H", 0, 1, len(entries))
    write_asset("icon.ico", header + b"".join(entries + payloads))


if __name__ == "__main__":
    master = ET.parse(ICONS / "source.svg").getroot()
    write_asset("icon.png", png_bytes(draw_mark(master, 512)))
    frames = {n: png_bytes(windows_icon(draw_mark(master, n))) for n in FRAMES}
    for n, data in frames.items():
        name = "128x128@2x.png" if n == 256 else f"{n}x{n}.png"
        write_asset(name, data)
    write_ico(frames)
