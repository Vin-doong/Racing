// 변수폭이 근접 패스(시케인/헤어핀/평행구간)에서 도로 가장자리 겹침을 막는지 검증
const fs = require("fs");
let src = fs.readFileSync(__dirname + "/../static/js/tracks.js", "utf8");
src = src.replace("const TRACKS", "global.TRACKS");
eval(src);

function smooth(pts, passes) {
  let c = pts;
  for (let p = 0; p < passes; p++) {
    const n = c.length, o = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = c[(i - 1 + n) % n], b = c[i], d = c[(i + 1) % n];
      o[i] = { x: 0.25 * a.x + 0.5 * b.x + 0.25 * d.x, y: 0.25 * a.y + 0.5 * b.y + 0.25 * d.y };
    }
    c = o;
  }
  return c;
}

for (const key of Object.keys(TRACKS)) {
  const t = TRACKS[key];
  let pts = t.points.map((p) => ({ x: p[0], y: p[1] }));
  pts = smooth(pts, t.category === "real" ? 4 : 1);
  const N = pts.length;
  const tan = pts.map((p, i) => {
    const a = pts[(i - 1 + N) % N], b = pts[(i + 1) % N];
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  });
  const win = Math.max(4, Math.round(N * 0.012));
  const curv = pts.map((p, i) => {
    const a = tan[(i - win + N) % N], b = tan[(i + win) % N];
    let dot = a.x * b.x + a.y * b.y; dot = Math.max(-1, Math.min(1, dot));
    return Math.acos(dot);
  });
  let perim = 0;
  for (let i = 0; i < N; i++) { const a = pts[i], b = pts[(i + 1) % N]; perim += Math.hypot(b.x - a.x, b.y - a.y); }
  const spacing = perim / N;
  const nearGap = new Array(N).fill(Infinity);
  for (let i = 0; i < N; i++) {
    for (let off = 3; off <= N - 3; off++) {
      const j = (i + off) % N;
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      const arc = Math.min(off, N - off) * spacing;
      if (arc > 2.0 * d && d < nearGap[i]) nearGap[i] = d;
    }
  }
  const MAXH = t.width / 2, MINH = 20;
  const cap = new Array(N);
  for (let i = 0; i < N; i++) {
    const R = (2 * win * spacing) / Math.max(curv[i], 1e-3);
    cap[i] = Math.max(MINH, Math.min(MAXH, 0.85 * R, 0.46 * nearGap[i]));
  }
  let half = cap.slice();
  for (let p = 0; p < 12; p++) {
    const o = new Array(N);
    for (let i = 0; i < N; i++) o[i] = 0.25 * half[(i - 1 + N) % N] + 0.5 * half[i] + 0.25 * half[(i + 1) % N];
    half = o;
  }
  for (let i = 0; i < N; i++) half[i] = Math.min(half[i], cap[i]);

  // 겹침 검증: 근접 패스 쌍에서 가장자리(반폭 합)가 거리보다 크면 겹침
  let viol = 0, minClear = 1e9;
  for (let i = 0; i < N; i++) {
    for (let off = 3; off <= N - 3; off++) {
      const j = (i + off) % N;
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      const arc = Math.min(off, N - off) * spacing;
      if (arc <= 2.0 * d) continue;
      const clear = d - (half[i] + half[j]);
      if (clear < minClear) minClear = clear;
      if (clear < -2) viol++;
    }
  }
  console.log(
    key.padEnd(11),
    "half=" + Math.round(Math.min.apply(null, half)) + ".." + Math.round(Math.max.apply(null, half)),
    "overlaps=" + viol,
    "minClearance=" + Math.round(minClear)
  );
}
