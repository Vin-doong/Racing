// 변수폭 도로의 좌/우 가장자리 폴리라인이 자기교차(스파이크/겹침)하는지 직접 검출.
// track.js 의 폭 계산을 그대로 복제해 실제 렌더 결과를 검증한다.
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
function seg(ax, ay, bx, by, cx, cy, dx, dy) {
  const r1 = (bx - ax), r2 = (by - ay), s1 = (dx - cx), s2 = (dy - cy);
  const den = r1 * s2 - r2 * s1;
  if (Math.abs(den) < 1e-9) return false;
  const t = ((cx - ax) * s2 - (cy - ay) * s1) / den;
  const u = ((cx - ax) * r2 - (cy - ay) * r1) / den;
  return t > 0.01 && t < 0.99 && u > 0.01 && u < 0.99;
}

// SMOOTH_PASSES 인자로 실험
const PASSES = parseInt(process.argv[2] || "4", 10);

for (const key of Object.keys(TRACKS)) {
  const t = TRACKS[key];
  let pts = t.points.map((p) => ({ x: p[0], y: p[1] }));
  pts = smooth(pts, t.category === "real" ? PASSES : 1);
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
  // 적분 절대곡률(시케인 캐치: 알짜는 0이어도 굽힘 총량은 큼)
  const bend = new Array(N).fill(0);
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let k = -win; k < win; k++) {
      const a = tan[(i + k + N) % N], b = tan[(i + k + 1 + N) % N];
      let dot = a.x * b.x + a.y * b.y; dot = Math.max(-1, Math.min(1, dot));
      s += Math.acos(dot);
    }
    bend[i] = s;
  }
  let perim = 0;
  for (let i = 0; i < N; i++) { const a = pts[i], b = pts[(i + 1) % N]; perim += Math.hypot(b.x - a.x, b.y - a.y); }
  const spacing = perim / N;
  const nearGap = new Array(N).fill(Infinity);
  for (let i = 0; i < N; i++) {
    for (let off = 3; off <= N - 3; off++) {
      const j = (i + off) % N;
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      const arc = Math.min(off, N - off) * spacing;
      if (arc > 1.8 * d && d < nearGap[i]) nearGap[i] = d;
    }
  }
  const MAXH = t.width / 2, MINH = 20;
  const norm = tan.map((tn) => ({ x: -tn.y, y: tn.x }));
  const cap = new Array(N);
  for (let i = 0; i < N; i++) {
    const Rnet = (2 * win * spacing) / Math.max(curv[i], 1e-3);
    const Rbend = (2 * win * spacing) / Math.max(bend[i], 1e-3);
    cap[i] = Math.max(MINH, Math.min(MAXH, 0.85 * Rnet, 0.85 * Rbend, 0.46 * nearGap[i]));
  }
  let half = cap.slice();
  for (let p = 0; p < 12; p++) {
    const o = new Array(N);
    for (let i = 0; i < N; i++) o[i] = 0.25 * half[(i - 1 + N) % N] + 0.5 * half[i] + 0.25 * half[(i + 1) % N];
    half = o;
  }
  for (let i = 0; i < N; i++) half[i] = Math.min(half[i], cap[i]);

  // 가장자리 자기교차 검출
  let inter = 0;
  for (const s of [1, -1]) {
    const e = pts.map((p, i) => ({ x: p.x + norm[i].x * half[i] * s, y: p.y + norm[i].y * half[i] * s }));
    for (let i = 0; i < N; i++) {
      const a = e[i], b = e[(i + 1) % N];
      for (let j = i + 2; j < N; j++) {
        if (i === 0 && j === N - 1) continue;
        const c = e[j], d = e[(j + 1) % N];
        if (seg(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y)) inter++;
      }
    }
  }
  console.log(key.padEnd(11), "half=" + Math.round(Math.min.apply(null, half)) + ".." + Math.round(Math.max.apply(null, half)), "edgeSelfIntersections=" + inter);
}
