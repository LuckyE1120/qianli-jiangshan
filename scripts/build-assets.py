#!/usr/bin/env python3
"""把《千里江山图》完整扫描图切成网站用的瓦片、总览图、细节裁切与色谱数据。

用法:
    python3 scripts/build-assets.py assets/source/qianli-full.jpg

源图: Wikimedia Commons 公有领域扫描件 39974x1600，已随项目保存在 assets/source/。
需要 Pillow 与 numpy。
"""
import base64
import json
import os
import sys

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCROLL_DIR = os.path.join(ROOT, "assets", "scroll")
DETAIL_DIR = os.path.join(ROOT, "assets", "detail")
JS_DIR = os.path.join(ROOT, "js")

TILE_COUNT = 12
TILE_QUALITY = 86
DETAIL_QUALITY = 90
OVERVIEW_WIDTH = 3840
PLACEHOLDER_WIDTH = 1600
GRID_COLS = 1600
GRID_ROWS = 64
PALETTE_SIZE = 48

DETAILS = [
    ("main-peak", "主峰", (15420, 0, 16560, 1140), "全卷最高的主峰，山体层层叠叠，石青罩染最重处。"),
    ("bridge", "长桥", (28420, 1130, 29360, 1500), "横跨湖面的木构长桥，桥心设亭，舟楫往来。"),
    ("waterfall", "飞瀑", (15560, 940, 16080, 1300), "主峰山脚的双叠飞瀑，水口处留白。"),
    ("village", "山间村居", (15980, 700, 16720, 1120), "主峰东侧的村落，屋舍掩映于山石之间。"),
    ("village-waterside", "江畔村居", (35250, 1080, 36000, 1480), "卷首一段的村居，屋舍临水，树木掩映。"),
    ("boats", "渔舟", (20360, 1240, 20960, 1440), "开阔水面上的渔舟，刻画极简而生动。"),
    ("open-water", "平远江面", (32500, 520, 34500, 1020), "卷首一段江面平远，远山低矮，水天一色。"),
    ("head-mount", "卷首·山峦", (38640, 300, 39340, 900), "画心起首的山峦与坡树。"),
    ("qianlong-poem", "乾隆御题诗", (37000, 0, 38720, 640), "乾隆三十一年（1766）丙午新正月御题七律。"),
    ("seals-head", "卷首钤印", (38640, 40, 39340, 480), "画心起首处的鉴藏印群。"),
    ("mount-head", "装裱·前隔水与引首", (39280, 0, 39974, 1000), "画心之前的前隔水与引首，其上钤有鉴藏印。"),
    ("caijing", "蔡京题跋", (1380, 100, 1920, 1500), "后隔水上的蔡京行书题跋。"),
    ("puguang", "溥光题跋", (40, 100, 1400, 1500), "拖尾上的元代溥光题跋。"),
    ("seals-tail", "卷尾钤印", (2330, 0, 3700, 320), "画心末端上方的鉴藏印群。"),
    ("tail-mount", "卷尾·山势", (1900, 380, 3600, 1380), "卷尾山势复起，与卷首遥相呼应。"),
]


def ensure_dirs():
    for d in (SCROLL_DIR, DETAIL_DIR, JS_DIR):
        os.makedirs(d, exist_ok=True)


def build_tiles(im):
    width, height = im.size
    step = width / TILE_COUNT
    tiles = []
    for i in range(TILE_COUNT):
        x0 = int(round(i * step))
        x1 = width if i == TILE_COUNT - 1 else int(round((i + 1) * step))
        name = "tile-%02d.jpg" % (i + 1)
        crop = im.crop((x0, 0, x1, height))
        crop.save(os.path.join(SCROLL_DIR, name), quality=TILE_QUALITY, optimize=True, progressive=True)
        tiles.append({"src": "assets/scroll/" + name, "x": x0, "w": x1 - x0})
    return tiles


def build_overview(im):
    width, height = im.size
    ow = OVERVIEW_WIDTH
    oh = int(round(height * ow / width))
    im.resize((ow, oh), Image.LANCZOS).save(
        os.path.join(SCROLL_DIR, "overview.jpg"), quality=82, optimize=True, progressive=True
    )
    pw = PLACEHOLDER_WIDTH
    ph = int(round(height * pw / width))
    im.resize((pw, ph), Image.LANCZOS).save(
        os.path.join(SCROLL_DIR, "placeholder.jpg"), quality=70, optimize=True
    )
    return ow, oh


def build_details(im):
    out = []
    for key, title, box, note in DETAILS:
        crop = im.crop(box)
        name = key + ".jpg"
        crop.save(os.path.join(DETAIL_DIR, name), quality=DETAIL_QUALITY, optimize=True, progressive=True)
        out.append(
            {
                "key": key,
                "title": title,
                "src": "assets/detail/" + name,
                "box": list(box),
                "note": note,
            }
        )
    return out


def kmeans(data, k, iters=40, seed=7):
    rng = np.random.default_rng(seed)
    centers = data[rng.choice(len(data), k, replace=False)]
    for _ in range(iters):
        d = ((data[:, None, :] - centers[None, :, :]) ** 2).sum(-1)
        labels = d.argmin(1)
        new = centers.copy()
        for j in range(k):
            sel = data[labels == j]
            if len(sel):
                new[j] = sel.mean(0)
        if np.allclose(new, centers):
            centers = new
            break
        centers = new
    d = ((data[:, None, :] - centers[None, :, :]) ** 2).sum(-1)
    labels = d.argmin(1)
    return centers, labels


def rgb_to_hsv(rgb):
    r, g, b = [c / 255.0 for c in rgb]
    mx, mn = max(r, g, b), min(r, g, b)
    d = mx - mn
    if d == 0:
        h = 0.0
    elif mx == r:
        h = (60 * ((g - b) / d)) % 360
    elif mx == g:
        h = 60 * ((b - r) / d) + 120
    else:
        h = 60 * ((r - g) / d) + 240
    s = 0 if mx == 0 else d / mx
    return h, s, mx


def name_pigment(rgb):
    h, s, v = rgb_to_hsv(rgb)
    if v < 0.22:
        return "墨"
    if s > 0.45 and (h < 18 or h > 345):
        return "朱砂"
    if s < 0.2:
        return "绢色" if v > 0.45 else "墨"
    if 180 <= h <= 255:
        return "石青"
    if 75 <= h < 180:
        return "石绿"
    if 18 <= h < 75:
        return "绢色" if v >= 0.72 else "赭石"
    return "赭石"


def build_palette(im):
    width, height = im.size
    small = im.resize((GRID_COLS, GRID_ROWS), Image.BOX)
    arr = np.asarray(small, dtype=np.float64)
    flat = arr.reshape(-1, 3)

    sample = flat[:: max(1, len(flat) // 30000)]
    centers, _ = kmeans(sample, PALETTE_SIZE)
    d = ((flat[:, None, :] - centers[None, :, :]) ** 2).sum(-1)
    idx = d.argmin(1)
    counts = np.bincount(idx, minlength=PALETTE_SIZE)
    order = np.argsort(-counts)
    remap = np.empty(PALETTE_SIZE, dtype=np.int64)
    remap[order] = np.arange(PALETTE_SIZE)
    idx = remap[idx]
    centers = centers[order]
    counts = counts[order]

    palette = []
    for i in range(PALETTE_SIZE):
        rgb = [int(round(c)) for c in centers[i]]
        palette.append(
            {
                "hex": "#%02x%02x%02x" % tuple(rgb),
                "rgb": rgb,
                "name": name_pigment(rgb),
                "ratio": round(float(counts[i]) / float(len(flat)), 5),
            }
        )

    grid = idx.astype(np.uint8).tobytes()
    return palette, base64.b64encode(grid).decode("ascii")


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    src = sys.argv[1]
    ensure_dirs()
    im = Image.open(src).convert("RGB")
    width, height = im.size
    print("source", width, height)

    tiles = build_tiles(im)
    print("tiles", len(tiles))
    ow, oh = build_overview(im)
    print("overview", ow, oh)
    details = build_details(im)
    print("details", len(details))
    palette, grid_b64 = build_palette(im)
    print("palette", len(palette), "grid bytes", len(grid_b64))

    manifest = {
        "width": width,
        "height": height,
        "tileCount": len(tiles),
        "tiles": tiles,
        "overview": "assets/scroll/overview.jpg",
        "placeholder": "assets/scroll/placeholder.jpg",
        "gridCols": GRID_COLS,
        "gridRows": GRID_ROWS,
        "palette": palette,
        "grid": grid_b64,
        "details": details,
    }
    with open(os.path.join(JS_DIR, "scroll-data.js"), "w", encoding="utf-8") as f:
        f.write("window.QL_SCROLL = ")
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")
    print("wrote js/scroll-data.js")


if __name__ == "__main__":
    main()
