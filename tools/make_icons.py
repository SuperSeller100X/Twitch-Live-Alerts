#!/usr/bin/env python3
"""Generate PWA icons for Twitch Live Alerts (no external assets needed).

Design: dark rounded square (#171a21) with a muted Twitch-purple bell glyph.
Outputs: icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon.png, badge-72.png
"""
from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "frontend", "public", "icons")
os.makedirs(OUT, exist_ok=True)

BG = (23, 26, 33, 255)        # #171a21
PURPLE = (145, 71, 255, 255)  # Twitch purple, muted usage
PURPLE_LIGHT = (201, 166, 255, 255)
WHITE = (232, 234, 240, 255)


def rounded_rect(draw, box, radius, fill):
    draw.rounded_rectangle(box, radius=radius, fill=fill)


def draw_bell(size, maskable=False):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Background
    if maskable:
        d.rectangle([0, 0, size, size], fill=BG)
    else:
        rounded_rect(d, [0, 0, size - 1, size - 1], int(size * 0.22), BG)
    # Subtle border
    d.rounded_rectangle([1, 1, size - 2, size - 2], radius=int(size * 0.22), outline=(42, 47, 61, 255), width=max(2, size // 128))

    # Bell glyph centered, occupying ~52% of the icon
    cx, cy = size / 2, size / 2
    bell_w = size * 0.34
    bell_h = size * 0.36
    top = cy - bell_h / 2
    left, right = cx - bell_w / 2, cx + bell_w / 2
    bottom = top + bell_h

    # Bell dome (arc + body)
    d.pieslice([left, top, right, top + bell_w], start=180, end=360, fill=PURPLE)
    d.rectangle([left, top + bell_w / 2, right, bottom - size * 0.05], fill=PURPLE)
    # Bell skirt
    skirt_y = bottom - size * 0.05
    d.rounded_rectangle([left - size * 0.03, skirt_y, right + size * 0.03, skirt_y + size * 0.05], radius=int(size * 0.025), fill=PURPLE)
    # Clapper
    clapper_r = size * 0.045
    d.ellipse([cx - clapper_r, skirt_y + size * 0.05, cx + clapper_r, skirt_y + size * 0.05 + clapper_r * 2], fill=PURPLE_LIGHT)
    # Top knob
    knob_r = size * 0.035
    d.ellipse([cx - knob_r, top - knob_r * 0.6, cx + knob_r, top + knob_r * 1.2], fill=PURPLE_LIGHT)
    # Play triangle cutout (dark) to hint at streaming
    tri = size * 0.09
    tx, ty = cx - tri * 0.4, cy - tri * 0.55
    d.polygon([(tx, ty), (tx, ty + tri * 1.1), (tx + tri * 0.95, ty + tri * 0.55)], fill=BG)
    return img


def draw_badge(size):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([2, 2, size - 3, size - 3], fill=BG, outline=(154, 163, 181, 255), width=3)
    # Mini bell
    cx, cy = size / 2, size / 2 - size * 0.04
    bw = size * 0.42
    left, right = cx - bw / 2, cx + bw / 2
    top = cy - size * 0.18
    d.pieslice([left, top, right, top + bw], start=180, end=360, fill=WHITE)
    d.rectangle([left, top + bw / 2, right, top + bw * 0.85], fill=WHITE)
    d.ellipse([cx - size * 0.06, top + bw * 0.85, cx + size * 0.06, top + bw * 0.85 + size * 0.12], fill=WHITE)
    return img


draw_bell(192).save(os.path.join(OUT, "icon-192.png"))
draw_bell(512).save(os.path.join(OUT, "icon-512.png"))
draw_bell(512, maskable=True).save(os.path.join(OUT, "maskable-512.png"))
draw_bell(180).save(os.path.join(OUT, "apple-touch-icon.png"))
draw_badge(72).save(os.path.join(OUT, "badge-72.png"))
print("Icons written to", OUT)
for f in sorted(os.listdir(OUT)):
    print(" -", f)
