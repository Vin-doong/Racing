/* track.js — tracks.js(실제 F1 서킷 데이터)에서 선택한 서킷을 로드해
 * CENTERLINE / 접선 / 바운딩 / 도로폭을 구성한다.
 * 트랙은 런타임에 교체 가능(loadTrack). */

let CENTERLINE = [];
let CL_N = 0;
let CL_TANGENT = [];
let CL_NORMAL = [];   // 각 점의 법선(도로 가로 방향)
let CL_CURV = [];     // 각 점의 곡률(코너 강도) — 연석 렌더링에 사용
let CL_HALF = [];     // 각 점의 도로 반폭(변수폭): 넓게 깔되 빡빡한 곳만 국소 축소
let TRACK_WIDTH = 120; // 최대 도로폭(기준)
let TRACK_BOUNDS = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
let CURRENT_TRACK = null;

// 닫힌 루프 가벼운 스무딩(GPS 지터 제거)
function smoothClosed(pts, passes) {
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const n = cur.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = cur[(i - 1 + n) % n];
      const b = cur[i];
      const c = cur[(i + 1) % n];
      out[i] = { x: 0.25 * a.x + 0.5 * b.x + 0.25 * c.x,
                 y: 0.25 * a.y + 0.5 * b.y + 0.25 * c.y };
    }
    cur = out;
  }
  return cur;
}

function loadTrack(key) {
  const t = (typeof TRACKS !== "undefined") ? TRACKS[key] : null;
  if (!t) throw new Error("Unknown track: " + key);
  CURRENT_TRACK = key;
  TRACK_WIDTH = t.width || 120;

  let pts = t.points.map((p) => ({ x: p[0], y: p[1] }));
  // 실제 서킷은 GPS 지터 제거용 스무딩(변수폭이 빡빡 구간을 알아서 좁힘)
  pts = smoothClosed(pts, t.category === "real" ? 4 : 1);
  CENTERLINE = pts;
  CL_N = CENTERLINE.length;

  CL_TANGENT = CENTERLINE.map((p, i) => {
    const a = CENTERLINE[(i - 1 + CL_N) % CL_N];
    const b = CENTERLINE[(i + 1) % CL_N];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  });
  CL_NORMAL = CL_TANGENT.map((t) => ({ x: -t.y, y: t.x }));

  // 곡률: 일정 구간 앞뒤 접선의 각도차(코너에서 큼)
  const win = Math.max(4, Math.round(CL_N * 0.012));
  CL_CURV = CENTERLINE.map((p, i) => {
    const ta = CL_TANGENT[(i - win + CL_N) % CL_N];
    const tb = CL_TANGENT[(i + win) % CL_N];
    let dot = ta.x * tb.x + ta.y * tb.y;
    dot = Math.max(-1, Math.min(1, dot));
    return Math.acos(dot); // 0(직선) ~ π
  });

  // ---- 변수폭 도로폭(CL_HALF) ----
  // 둘레/평균간격
  let perim = 0;
  for (let i = 0; i < CL_N; i++) {
    const a = CENTERLINE[i], b = CENTERLINE[(i + 1) % CL_N];
    perim += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const spacing = perim / CL_N;

  // 근접 패스 간격: "호 길이는 먼데 공간상 가까운" 지점까지의 최소 거리.
  // (시케인=평행 근접, 헤어핀=반대 근접, 평행 직선 모두 잡힘. 연속된 도로 자신은 제외)
  const nearGap = new Array(CL_N).fill(Infinity);
  for (let i = 0; i < CL_N; i++) {
    for (let off = 3; off <= CL_N - 3; off++) {
      const j = (i + off) % CL_N;
      const dx = CENTERLINE[i].x - CENTERLINE[j].x;
      const dy = CENTERLINE[i].y - CENTERLINE[j].y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const arc = Math.min(off, CL_N - off) * spacing;
      if (arc > 2.0 * d && d < nearGap[i]) nearGap[i] = d; // 진짜 근접 패스만
    }
  }

  const MAXH = TRACK_WIDTH / 2;
  const MINH = 20;
  // 하드 상한(겹침 방지): 곡률반경·근접간격 기반
  const cap = new Array(CL_N);
  for (let i = 0; i < CL_N; i++) {
    const Rcurv = (2 * win * spacing) / Math.max(CL_CURV[i], 1e-3);
    cap[i] = Math.max(MINH, Math.min(MAXH, 0.85 * Rcurv, 0.46 * nearGap[i]));
  }
  // 매끄러운 폭 변화를 위해 평활화하되, 평활화 후 상한을 재적용(좁힌 곳이 다시 넓어지지 않게)
  let half = cap.slice();
  for (let pass = 0; pass < 12; pass++) {
    const out = new Array(CL_N);
    for (let i = 0; i < CL_N; i++) {
      out[i] = 0.25 * half[(i - 1 + CL_N) % CL_N] + 0.5 * half[i] + 0.25 * half[(i + 1) % CL_N];
    }
    half = out;
  }
  for (let i = 0; i < CL_N; i++) half[i] = Math.min(half[i], cap[i]);
  CL_HALF = half;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of CENTERLINE) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  const pad = TRACK_WIDTH;
  TRACK_BOUNDS = { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  return t;
}

// 주어진 월드 좌표에서 가장 가까운 센터라인 인덱스와 거리
function nearestOnCenterline(x, y, hint) {
  let bestI = 0, bestD = Infinity;
  if (hint != null && CL_N > 0) {
    const span = 30;
    for (let k = -span; k <= span; k++) {
      const i = (hint + k + CL_N) % CL_N;
      const dx = CENTERLINE[i].x - x, dy = CENTERLINE[i].y - y;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; bestI = i; }
    }
    if (Math.sqrt(bestD) < TRACK_WIDTH * 2.5) {
      return { index: bestI, dist: Math.sqrt(bestD) };
    }
  }
  for (let i = 0; i < CL_N; i++) {
    const dx = CENTERLINE[i].x - x, dy = CENTERLINE[i].y - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; bestI = i; }
  }
  return { index: bestI, dist: Math.sqrt(bestD) };
}

// 해당 인덱스의 도로 반폭(변수폭)
function halfAt(i) {
  return CL_HALF[i] != null ? CL_HALF[i] : TRACK_WIDTH / 2;
}
