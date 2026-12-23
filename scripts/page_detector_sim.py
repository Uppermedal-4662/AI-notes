#!/usr/bin/env python3
"""Python reference implementation mirroring `src-tauri/src/detector/` exactly.
Allows end-to-end verification on real PNG/WebP board images in Python CI
even on hosts without Rust installed.
"""

from __future__ import annotations

from collections import Counter, deque
from dataclasses import dataclass
from pathlib import Path
from PIL import Image

DIGIT_TEMPLATES = [
    [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],  # 0
    [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],  # 1
    [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],  # 2
    [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],  # 3
    [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],  # 4
    [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],  # 5
    [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],  # 6
    [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],  # 7
    [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],  # 8
    [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],  # 9
]


def compute_dhash(img: Image.Image) -> int:
    small = img.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    px = small.load()
    h = 0
    bit = 0
    for y in range(8):
        for x in range(8):
            if px[x, y] > px[x + 1, y]:
                h |= 1 << bit
            bit += 1
    return h


def hamming(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def estimate_bg_and_ink(img: Image.Image) -> tuple[tuple[int, int, int], float]:
    thumb = img.convert("RGB").resize((64, 36), Image.Resampling.NEAREST)
    pixels = list(thumb.getdata())
    buckets: dict[tuple[int, int, int], list[int]] = {}
    for r, g, b in pixels:
        key = (r >> 4, g >> 4, b >> 4)
        st = buckets.setdefault(key, [0, 0, 0, 0])
        st[0] += 1
        st[1] += r
        st[2] += g
        st[3] += b
    best = max(buckets.values(), key=lambda v: v[0])
    bg = (best[1] // best[0], best[2] // best[0], best[3] // best[0])
    ink = sum(1 for r, g, b in pixels if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > 75)
    return bg, ink / len(pixels)


def read_roi_page_number(img: Image.Image, roi: tuple[float, float, float, float]) -> int | None:
    gray = img.convert("L")
    iw, ih = gray.size
    rx = int(roi[0] * iw)
    ry = int(roi[1] * ih)
    rw = min(iw - rx, max(1, round(roi[2] * iw)))
    rh = min(ih - ry, max(1, round(roi[3] * ih)))
    px = gray.load()

    border = [px[rx + x, ry] for x in range(rw)] + [px[rx + x, ry + rh - 1] for x in range(rw)]
    border += [px[rx, ry + y] for y in range(1, rh - 1)] + [px[rx + rw - 1, ry + y] for y in range(1, rh - 1)]
    bg = sum(border) // max(1, len(border))

    mask = [[abs(px[rx + x, ry + y] - bg) >= 48 for x in range(rw)] for y in range(rh)]
    visited = [[False] * rw for _ in range(rh)]
    boxes = []

    for y in range(rh):
        for x in range(rw):
            if not mask[y][x] or visited[y][x]:
                continue
            visited[y][x] = True
            stack = [(x, y)]
            x0 = x1 = x
            y0 = y1 = y
            area = 0
            while stack:
                cx, cy = stack.pop()
                area += 1
                x0, x1 = min(x0, cx), max(x1, cx)
                y0, y1 = min(y0, cy), max(y1, cy)
                for nx, ny in ((cx-1,cy-1),(cx,cy-1),(cx+1,cy-1),(cx-1,cy),(cx+1,cy),(cx-1,cy+1),(cx,cy+1),(cx+1,cy+1)):
                    if 0 <= nx < rw and 0 <= ny < rh and mask[ny][nx] and not visited[ny][nx]:
                        visited[ny][nx] = True
                        stack.append((nx, ny))
            bw, bh = x1 - x0 + 1, y1 - y0 + 1
            if area >= 5 and bh >= 5 and bw <= bh * 2:
                boxes.append((x0, y0, x1, y1))

    if not boxes or len(boxes) > 6:
        return None
    boxes.sort(key=lambda b: b[0])

    digits = []
    for x0, y0, x1, y1 in boxes:
        bw, bh = x1 - x0 + 1, y1 - y0 + 1
        if bw / bh < 0.34:
            digits.append("1")
            continue
        grid = []
        for gy in range(7):
            sy0 = y0 + (gy * bh) // 7
            sy1 = min(y0 + bh, max(sy0 + 1, y0 + ((gy + 1) * bh) // 7))
            row_bits = 0
            for gx in range(5):
                sx0 = x0 + (gx * bw) // 5
                sx1 = min(x0 + bw, max(sx0 + 1, x0 + ((gx + 1) * bw) // 5))
                on = sum(1 for sy in range(sy0, sy1) for sx in range(sx0, sx1) if mask[sy][sx])
                tot = max(1, (sy1 - sy0) * (sx1 - sx0))
                if on * 2 >= tot:
                    row_bits |= 1 << (4 - gx)
            grid.append(row_bits)

        best_d, best_s = 0, 0.0
        for d, tpl in enumerate(DIGIT_TEMPLATES):
            matches = sum(5 - (grid[r] ^ tpl[r]).bit_count() for r in range(7))
            inter = sum((grid[r] & tpl[r]).bit_count() for r in range(7))
            union = max(1, sum((grid[r] | tpl[r]).bit_count() for r in range(7)))
            score = 0.55 * (matches / 35.0) + 0.45 * (inter / union)
            if score > best_s:
                best_d, best_s = d, score
        if best_s >= 0.62:
            digits.append(str(best_d))
        elif digits:
            break

    return int("".join(digits)) if digits else None
