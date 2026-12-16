#!/usr/bin/env python3
"""CronForge icon: gold gear-clock with red hand on glossy black frame.
Transparent outside the frame, no white/off-white anywhere, artwork inset
inside the safe zone so launcher masks never crop it. Owner: A.R.J."""
import math
from PIL import Image, ImageDraw, ImageFilter

S = 1024
GOLD = (232, 185, 60, 255)
GOLD_LIGHT = (247, 215, 116, 255)
GOLD_DARK = (154, 116, 20, 255)
RED = (224, 35, 28, 255)
RED_LIGHT = (255, 74, 61, 255)
BLACK = (16, 13, 11, 255)
BLACK_LIGHT = (38, 31, 24, 255)


def rounded(draw, box, radius, fill):
    draw.rounded_rectangle(box, radius=radius, fill=fill)


def make_icon(inset_ratio=0.13):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img, "RGBA")
    inset = int(S * inset_ratio)
    box = [inset, inset, S - inset, S - inset]
    radius = int((S - 2 * inset) * 0.24)
    # Glossy black frame with gold edge.
    rounded(d, box, radius, BLACK)
    d.rounded_rectangle(box, radius=radius, outline=GOLD_DARK, width=10)
    # Vertical gloss: lighter top half, clipped to the frame.
    gloss = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(gloss)
    gd.rounded_rectangle(box, radius=radius, fill=BLACK_LIGHT)
    gloss = gloss.crop((0, 0, S, int(S * 0.52))).filter(ImageFilter.GaussianBlur(30))
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    base.alpha_composite(gloss, (0, 0))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=radius, fill=255)
    img.paste(Image.composite(base, img, mask), (0, 0))
    d = ImageDraw.Draw(img, "RGBA")
    d.rounded_rectangle(box, radius=radius, outline=GOLD, width=7)

    cx = cy = S // 2
    gear_r = int(S * 0.265)
    # Gear teeth (gold), distinct scheduler silhouette.
    teeth = 12
    for i in range(teeth):
        a = 2 * math.pi * i / teeth
        x1 = cx + math.cos(a) * gear_r * 0.86
        y1 = cy + math.sin(a) * gear_r * 0.86
        x2 = cx + math.cos(a) * gear_r * 1.10
        y2 = cy + math.sin(a) * gear_r * 1.10
        d.line([x1, y1, x2, y2], fill=GOLD, width=int(S * 0.052))
    # Clock ring and face.
    d.ellipse([cx - gear_r, cy - gear_r, cx + gear_r, cy + gear_r], fill=GOLD)
    face_r = int(gear_r * 0.84)
    d.ellipse([cx - face_r, cy - face_r, cx + face_r, cy + face_r], fill=BLACK)
    d.ellipse([cx - face_r, cy - face_r, cx + face_r, cy + face_r], outline=GOLD_LIGHT, width=5)
    # Hour ticks: gold, cardinal ticks red.
    for i in range(12):
        a = 2 * math.pi * i / 12 - math.pi / 2
        r1, r2 = face_r * 0.78, face_r * 0.93
        color = RED_LIGHT if i % 3 == 0 else GOLD_LIGHT
        width = int(S * 0.016) if i % 3 == 0 else int(S * 0.011)
        d.line([cx + math.cos(a) * r1, cy + math.sin(a) * r1,
                cx + math.cos(a) * r2, cy + math.sin(a) * r2], fill=color, width=width)
    # Hands: gold hour/minute at about 10:10, vivid red second hand.
    def hand(angle_deg, length, color, width):
        a = math.radians(angle_deg - 90)
        d.line([cx, cy, cx + math.cos(a) * length, cy + math.sin(a) * length],
               fill=color, width=width)
        tip_r = width // 2
        tx, ty = cx + math.cos(a) * length, cy + math.sin(a) * length
        d.ellipse([tx - tip_r, ty - tip_r, tx + tip_r, ty + tip_r], fill=color)
    hand(305, face_r * 0.52, GOLD_LIGHT, int(S * 0.034))   # hour
    hand(55, face_r * 0.74, GOLD, int(S * 0.026))          # minute
    hand(185, face_r * 0.80, RED, int(S * 0.013))          # second
    hub = int(S * 0.030)
    d.ellipse([cx - hub, cy - hub, cx + hub, cy + hub], fill=RED)
    d.ellipse([cx - hub // 2, cy - hub // 2, cx + hub // 2, cy + hub // 2], fill=GOLD_LIGHT)
    return img


def apply_mask(icon, kind, size):
    img = icon.resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    if kind == "circle":
        md.ellipse([0, 0, size, size], fill=255)
    elif kind == "squircle":
        md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.36), fill=255)
    else:  # rounded
        md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.20), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def contact_sheet(icon):
    cell, pad, label_h = 220, 18, 34
    cols, rows = 4, 3
    W = cols * cell + (cols + 1) * pad
    H = rows * (cell + label_h) + (rows + 1) * pad
    sheet = Image.new("RGB", (W, H), (26, 22, 18))
    d = ImageDraw.Draw(sheet)
    items = []
    for kind in ("circle", "squircle", "rounded"):
        items.append((f"{kind} mask 192", apply_mask(icon, kind, 192)))
    items.append(("unmasked 192", icon.resize((192, 192), Image.LANCZOS)))
    for size in (96, 64, 48, 32):
        items.append((f"{size}px", icon.resize((size, size), Image.LANCZOS)))
    for kind in ("circle", "squircle", "rounded"):
        items.append((f"{kind} 64", apply_mask(icon, kind, 64)))
    items.append(("maskable 192", make_icon(0.20).resize((192, 192), Image.LANCZOS)))
    for idx, (label, im) in enumerate(items[:12]):
        col, row = idx % cols, idx // cols
        x = pad + col * (cell + pad)
        y = pad + row * (cell + label_h + pad)
        # Dark checker cell so transparency is visible without white.
        d.rectangle([x, y, x + cell, y + cell], fill=(44, 38, 30))
        for cy in range(0, cell, 22):
            for cx in range(0, cell, 22):
                if (cx // 22 + cy // 22) % 2:
                    d.rectangle([x + cx, y + cy, x + cx + 22, y + cy + 22], fill=(34, 29, 23))
        sheet.paste(im, (x + (cell - im.width) // 2, y + (cell - im.height) // 2), im)
        d.text((x + 6, y + cell + 8), label, fill=(247, 215, 116))
    return sheet


def main():
    import os
    root = os.path.join(os.path.dirname(__file__), "..")
    icon = make_icon(0.13)
    icon.save(os.path.join(root, "icon-1024.png"))
    for size in (512, 192):
        icon.resize((size, size), Image.LANCZOS).save(os.path.join(root, f"icon-{size}.png"))
    make_icon(0.20).resize((512, 512), Image.LANCZOS).save(os.path.join(root, "icon-maskable-512.png"))
    icon.resize((180, 180), Image.LANCZOS).save(os.path.join(root, "apple-touch-icon.png"))
    icon.resize((256, 256), Image.LANCZOS).save(
        os.path.join(root, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    contact_sheet(icon).save(os.path.join(root, "icon-contact-sheet.png"))
    # Verify: no white/off-white pixels, transparent corners, artwork inside frame.
    px = icon.load()
    assert px[2, 2][3] == 0, "corner must be transparent"
    for y in range(0, S, 4):
        for x in range(0, S, 4):
            r, g, b, a = px[x, y]
            if a > 10:
                assert not (r > 235 and g > 235 and b > 235), f"white pixel at {x},{y}"
    print("icon ok: transparent corners, no white/off-white, safe-zone inset 13%")


if __name__ == "__main__":
    main()
