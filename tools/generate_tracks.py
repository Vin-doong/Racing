"""트랙 데이터를 static/js/tracks.js 로 굽는다.

- 실제 F1 서킷: bacinger/f1-circuits(MIT) GeoJSON 을 투영·리샘플
- 커스텀 트랙: 제어점을 Catmull-Rom 으로 펼쳐 리샘플(난이도 쉬움~중간)

실행:
    python tools/generate_tracks.py
"""
from __future__ import annotations

import json
import math
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "static" / "js" / "tracks.js"
BASE = "https://raw.githubusercontent.com/bacinger/f1-circuits/master/circuits/"

# 실제 서킷: key -> (파일, 이름, 랩, 도로폭, 난이도)
# 레이아웃이 단순하고 도로 간 여유가 큰 상설 서킷만 사용(스트리트/초협소/장거리 제외).
REAL = {
    "monza":      ("it-1922.geojson", "몬차 (Monza)",          3, 260, "보통"),
    "redbull":    ("at-1969.geojson", "레드불링 (Red Bull Ring)", 4, 260, "쉬움"),
    "bahrain":    ("bh-2002.geojson", "바레인 (Bahrain)",       3, 260, "보통"),
    "interlagos": ("br-1940.geojson", "인터라고스 (Interlagos)", 4, 260, "보통"),
}

# 커스텀 트랙: key -> dict(name, laps, width, diff, control[])
# control 은 시계방향 제어점(임의 좌표). Catmull-Rom 으로 부드럽게 연결.
CUSTOM = {
    "oval": {
        "name": "비기너 오벌", "laps": 4, "width": 320, "diff": "쉬움",
        "control": [
            [250, 750], [250, 420], [600, 250], [1850, 250], [2250, 420],
            [2250, 1180], [1850, 1350], [600, 1350], [250, 1180],
        ],
    },
    "club": {
        "name": "클럽 서킷", "laps": 3, "width": 270, "diff": "쉬움",
        "control": [
            [300, 900], [300, 450], [650, 300], [1150, 450], [1550, 320],
            [2050, 400], [2350, 750], [2200, 1150], [1700, 1300],
            [1150, 1150], [700, 1300], [380, 1180],
        ],
    },
    "esses": {
        "name": "에세스 (중급)", "laps": 3, "width": 230, "diff": "보통",
        "control": [
            [350, 800], [350, 430], [700, 300], [1050, 520], [1400, 300],
            [1800, 520], [2250, 380], [2420, 780], [2200, 1180],
            [1700, 1080], [1250, 1320], [800, 1180], [450, 1250],
        ],
    },
}

TARGET_SIZE = 4000.0   # 트랙 최대 변을 이 픽셀 크기에 맞춤(↑ = 코너 여유↑, 겹침↓)
RESAMPLE_N = 1000      # 균일 간격 리샘플 점 수(↑ = 더 정교)
CR_PER_SEG = 30        # 커스텀 제어점 사이 Catmull-Rom 샘플 수
ORIGIN_PAD = 400.0


def fetch(fname: str) -> dict:
    with urllib.request.urlopen(BASE + fname, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def linestring(gj: dict):
    f = gj["features"][0]
    g = f["geometry"]
    coords = g["coordinates"]
    if g["type"] == "MultiLineString":
        coords = max(coords, key=len)
    return [(c[0], c[1]) for c in coords]


def project(lonlat):
    lat0 = sum(p[1] for p in lonlat) / len(lonlat)
    lon0 = sum(p[0] for p in lonlat) / len(lonlat)
    m_lat = 111320.0
    m_lon = 111320.0 * math.cos(math.radians(lat0))
    return [((lon - lon0) * m_lon, -(lat - lat0) * m_lat) for lon, lat in lonlat]


def cr(p0, p1, p2, p3, t):
    t2, t3 = t * t, t * t * t
    def axis(a, b, c, d):
        return 0.5 * (2 * b + (-a + c) * t +
                      (2 * a - 5 * b + 4 * c - d) * t2 +
                      (-a + 3 * b - 3 * c + d) * t3)
    return (axis(p0[0], p1[0], p2[0], p3[0]), axis(p0[1], p1[1], p2[1], p3[1]))


def catmull_rom_closed(pts, per_seg):
    n = len(pts)
    out = []
    for i in range(n):
        p0, p1, p2, p3 = pts[(i - 1) % n], pts[i], pts[(i + 1) % n], pts[(i + 2) % n]
        for j in range(per_seg):
            out.append(cr(p0, p1, p2, p3, j / per_seg))
    return out


def resample_closed(pts, n):
    if pts[0] == pts[-1]:
        pts = pts[:-1]
    m = len(pts)
    seg = [math.hypot(pts[(i + 1) % m][0] - pts[i][0], pts[(i + 1) % m][1] - pts[i][1]) for i in range(m)]
    total = sum(seg)
    step = total / n
    cum = [0.0]
    for d in seg:
        cum.append(cum[-1] + d)
    out = []
    for k in range(n):
        target = (k * step) % total
        lo, hi = 0, m
        while lo < hi:
            mid = (lo + hi) // 2
            if cum[mid] <= target:
                lo = mid + 1
            else:
                hi = mid
        i = lo - 1
        a, b = pts[i], pts[(i + 1) % m]
        t = 0.0 if seg[i] == 0 else (target - cum[i]) / seg[i]
        out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def normalize(pts):
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    scale = TARGET_SIZE / max(maxx - minx, maxy - miny)
    return [((p[0] - minx) * scale + ORIGIN_PAD, (p[1] - miny) * scale + ORIGIN_PAD) for p in pts]


def min_self_gap(pts):
    """루프에서 충분히 떨어진(비인접) 두 점 사이 최소 거리 = 트랙이 자기 자신과
    가장 가까워지는 간격. 도로폭을 이보다 좁게 잡으면 겹침이 생기지 않는다."""
    n = len(pts)
    skip = max(8, int(n * 0.045))
    best = float("inf")
    for i in range(n):
        for off in range(skip, n - skip):
            j = (i + off) % n
            dx = pts[i][0] - pts[j][0]
            dy = pts[i][1] - pts[j][1]
            d = dx * dx + dy * dy
            if d < best:
                best = d
    return best ** 0.5


def gap_limited_width(pts, requested):
    """요청 도로폭을 자기근접 간격의 82% 로 제한(겹침 방지), 최소 90 보장."""
    gap = min_self_gap(pts)
    return int(max(90, min(requested, gap * 0.82))), gap


def emit(pts):
    return [[round(x, 1), round(y, 1)] for x, y in pts]


def main():
    data = {}

    for key, (fname, name, laps, width, diff) in REAL.items():
        gj = fetch(fname)
        proj = project(linestring(gj))
        norm = normalize(resample_closed(proj, RESAMPLE_N))
        _, gap = gap_limited_width(norm, width)
        print(f"  [real]   {key} <- {fname}  gap={gap:.0f} maxWidth={width}")
        meta = gj["features"][0].get("properties", {})
        data[key] = {
            "name": name, "category": "real", "diff": diff,
            "laps": laps, "width": width, "length_m": meta.get("length"),
            "points": emit(norm),
        }

    for key, cfg in CUSTOM.items():
        dense = catmull_rom_closed([tuple(p) for p in cfg["control"]], CR_PER_SEG)
        norm = normalize(resample_closed(dense, RESAMPLE_N))
        _, gap = gap_limited_width(norm, cfg["width"])
        print(f"  [custom] {key}  gap={gap:.0f} maxWidth={cfg['width']}")
        data[key] = {
            "name": cfg["name"], "category": "custom", "diff": cfg["diff"],
            "laps": cfg["laps"], "width": cfg["width"], "length_m": None,
            "points": emit(norm),
        }

    js = "/* tracks.js — 트랙 데이터(자동 생성). tools/generate_tracks.py 로 재생성.\n"
    js += " * 실제 서킷 출처: bacinger/f1-circuits — MIT License, Copyright (c) 2019-2025 Tomislav Bacinger. */\n"
    js += "const TRACKS = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n"
    OUT.write_text(js, encoding="utf-8")
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes), {len(data)} tracks")


if __name__ == "__main__":
    main()
