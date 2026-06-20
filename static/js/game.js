/* game.js — 탑다운 서킷 레이서 (Canvas).
 * 솔로(AI/타임어택) + LAN 멀티(WebSocket 릴레이) 지원.
 * 에셋(차량 스프라이트/엔진음)이 있으면 사용, 없으면 벡터/합성음으로 폴백. */

"use strict";

// ---------------------------------------------------------------- 캔버스/리사이즈
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
let DPR = Math.min(window.devicePixelRatio || 1, 2);

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(window.innerWidth * DPR);
  canvas.height = Math.floor(window.innerHeight * DPR);
  canvas.style.width = window.innerWidth + "px";
  canvas.style.height = window.innerHeight + "px";
}
window.addEventListener("resize", resize);
resize();

// ---------------------------------------------------------------- 입력
const keys = Object.create(null);
window.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(e.key.toLowerCase())) {
    e.preventDefault();
  }
  if (k === "r" && state.mode && state.phase === "race") respawn(player);
});
window.addEventListener("keyup", (e) => { keys[e.key.toLowerCase()] = false; });

function steerInput() {
  return (keys["arrowleft"] || keys["a"] ? -1 : 0) + (keys["arrowright"] || keys["d"] ? 1 : 0);
}
function throttleInput() { return (keys["arrowup"] || keys["w"]) ? 1 : 0; }
function brakeInput() { return (keys["arrowdown"] || keys["s"]) ? 1 : 0; }

// ---------------------------------------------------------------- 물리 상수
const ENGINE = 400;       // 가속력(낮춰서 가속이 덜 폭발적 → 변속 간격 자연스럽게)
const BRAKE = 760;        // 제동력
const REVERSE = 220;      // 후진력
const MAX_SPEED = 560;    // 온로드 최고 속도
const OFFROAD_MAX = 190;  // 잔디에서 최고 속도
const DRAG = 0.12;        // 전진 저항(코스팅 감속) — 작게: 가속 점근식이 최고속을 결정
const OFFROAD_DRAG = 4.5; // 잔디 추가 저항
const GRIP = 7.0;         // 횡방향 그립(높을수록 드리프트 적음)
const TURN = 3.0;         // 조향 속도(rad/s)
const DISPLAY_TOP_KMH = 350; // 계기판에 표시할 최고속(km/h 환산)
const CORNER_SCRUB = 0.9; // 코너 감속 강도(조향 시 전진속도 손실) — 약하게
const NUM_GEARS = 8;      // 기어 단수
const GEAR_TOP = 0.85;    // 평지 전속에서 도달하는 속도비(이 지점이 톱기어 레드존)

// 속도비(sp=0~1)를 도달 가능 범위[0,GEAR_TOP]에 매핑해 기어/RPM 계산.
// power(1.25): 저단이 더 넓은 속도를 커버 → 출발 직후 다다닥 변속이 줄고 자연스러움.
function gearState(sp) {
  const x = Math.pow(Math.min(1, Math.max(0, sp) / GEAR_TOP), 1.25);
  const g = Math.min(NUM_GEARS - 1, Math.floor(x * NUM_GEARS));
  const frac = x * NUM_GEARS - g;
  return { gear: g, rpm: 0.15 + frac * 0.85 };
}

// ---------------------------------------------------------------- 차량
// F1 차량(OpenGameArt "2D Formula 1 Cars", GPL2)은 빨강 1종만 제공되어,
// 런타임 hue-rotate 로 5색 팀 컬러를 만든다. PALETTE 는 각 색에 대응.
// 10색: 빨강 베이스를 hue-rotate 한 각도와, 그에 대응하는 표시색(미니맵/이름표/글로우)
const CAR_HUES = [0, 25, 50, 90, 140, 175, 205, 235, 280, 320];
const PALETTE = ["#e23b3b", "#e2773b", "#e2c23b", "#9bd53b", "#3bd56b",
                 "#3bd5c2", "#3ba6e2", "#3b5fe2", "#8f3be2", "#e23bb0"];

function makeCar(opts) {
  return {
    x: 0, y: 0, angle: 0,
    vx: 0, vy: 0,
    nearIdx: 0,            // 가장 가까운 센터라인 인덱스
    lap: 0,                // 완료한 랩
    halfReached: false,    // 랩 카운트 부정 방지(반바퀴 통과 여부)
    lapStart: 0,           // 현재 랩 시작 시각
    lapTimes: [],
    bestLap: null,
    finished: false,
    finishTime: null,
    name: opts.name || "CPU",
    color: opts.color || "#e74c3c",
    isAI: !!opts.isAI,
    isRemote: !!opts.isRemote,
    skill: opts.skill != null ? opts.skill : 0.9,  // AI 실력 0~1
    lateral: opts.lateral || 0,                    // AI 레이싱라인 횡오프셋
    spriteIdx: opts.spriteIdx || 0,
    gripMul: 1,                                    // 접지력 배수(이지 보조)
    ctrl: { throttle: 0, brake: 0, steer: 0 },     // 마지막 입력(텔레메트리용)
    design: opts.design || "f1",                   // "f1" | "kenney"
  };
}

function speedOf(car) { return Math.hypot(car.vx, car.vy); }

function resetCarToGrid(car, slot) {
  // 출발선(센터라인 0) 뒤쪽으로 한 줄씩 세팅, 좌우 지그재그
  const back = 60 + slot * 64;
  // 0번 인덱스에서 역방향으로 이동
  let idx = (CL_N - Math.round(back / 6)) % CL_N;
  if (idx < 0) idx += CL_N;
  const p = CENTERLINE[idx];
  const t = CL_TANGENT[idx];
  const nx = -t.y, ny = t.x; // 법선
  const side = (slot % 2 === 0 ? 1 : -1) * 42;
  car.x = p.x + nx * side;
  car.y = p.y + ny * side;
  car.angle = Math.atan2(t.y, t.x);
  car.vx = 0; car.vy = 0;
  car.nearIdx = idx;
  car.lap = 0;
  car.halfReached = false;
  car.lapTimes = [];
  car.bestLap = null;
  car.finished = false;
  car.finishTime = null;
}

function respawn(car) {
  // 가장 가까운 센터라인 위로 복귀, 진행방향 정렬
  const n = nearestOnCenterline(car.x, car.y, car.nearIdx);
  const p = CENTERLINE[n.index];
  const t = CL_TANGENT[n.index];
  car.x = p.x; car.y = p.y;
  car.angle = Math.atan2(t.y, t.x);
  car.vx = 0; car.vy = 0;
}

// 차량 물리 1스텝. control = {steer, throttle, brake}
function stepCar(car, control, dt) {
  car.ctrl = control; // 텔레메트리용 마지막 입력 기록
  const c = Math.cos(car.angle), s = Math.sin(car.angle);
  const fwd = { x: c, y: s };
  const right = { x: -s, y: c };

  let vForward = car.vx * fwd.x + car.vy * fwd.y;
  let vLateral = car.vx * right.x + car.vy * right.y;

  // 온/오프로드 판정
  const near = nearestOnCenterline(car.x, car.y, car.nearIdx);
  car.nearIdx = near.index;
  const offroad = near.dist > halfAt(near.index);

  // 엔진/브레이크 — 가속이 최고속(MAX_SPEED)에 점근(1 - v/vmax). 실제처럼 천천히 도달.
  if (control.throttle) {
    const ratio = Math.min(1, Math.max(0, vForward) / MAX_SPEED);
    vForward += ENGINE * control.throttle * (1 - ratio) * dt;
  }
  if (control.brake) {
    if (vForward > 0) vForward -= BRAKE * dt;
    else vForward -= REVERSE * dt;
  }

  // 저항
  const drag = DRAG + (offroad ? OFFROAD_DRAG : 0);
  vForward -= vForward * Math.min(1, drag * dt);
  // 횡 그립(드리프트) — gripMul 이 높을수록 덜 미끄러짐(이지 보조)
  vLateral -= vLateral * Math.min(1, GRIP * (car.gripMul || 1) * dt);

  // 속도 제한
  const cap = offroad ? OFFROAD_MAX : MAX_SPEED;
  if (vForward > cap) vForward = cap;
  if (vForward < -REVERSE * 0.8) vForward = -REVERSE * 0.8;

  // 조향(속도 비례, 후진 시 반대)
  const speedFactor = Math.min(1, Math.abs(vForward) / 120);
  const dir = vForward >= 0 ? 1 : -1;
  car.angle += control.steer * TURN * dt * speedFactor * dir;

  // 코너 감속: 조향의 제곱에 비례 → 살짝 조작은 거의 감속 없음, 본격 코너에서만 감속
  const st = control.steer;
  const scrub = st * st * Math.min(1, Math.abs(vForward) / MAX_SPEED);
  vForward -= vForward * Math.min(0.6, CORNER_SCRUB * scrub * dt);

  // 속도벡터 재합성
  const c2 = Math.cos(car.angle), s2 = Math.sin(car.angle);
  car.vx = c2 * vForward + (-s2) * vLateral;
  car.vy = s2 * vForward + (c2) * vLateral;

  car.x += car.vx * dt;
  car.y += car.vy * dt;

  // 랩 카운트
  updateLap(car);
}

function updateLap(car) {
  if (state.phase !== "race") return;
  const i = car.nearIdx;
  if (i > CL_N * 0.35 && i < CL_N * 0.65) car.halfReached = true;
  // 끝부분(>80%)에서 시작부분(<15%)으로 넘어오면 한 바퀴
  if (car._prevIdx != null && car._prevIdx > CL_N * 0.8 && i < CL_N * 0.15 && car.halfReached) {
    const now = state.clock;
    const lapTime = now - car.lapStart;
    car.lapStart = now;
    car.lap += 1;
    car.halfReached = false;
    if (lapTime > 0.5) {
      car.lapTimes.push(lapTime);
      if (car.bestLap == null || lapTime < car.bestLap) car.bestLap = lapTime;
    }
    if (car.lap >= state.totalLaps && !car.finished) {
      car.finished = true;
      car.finishTime = now;
      onFinish(car);
    }
  }
  car._prevIdx = i;
}

// 진행도(순위 계산용): 랩*N + 인덱스
function progress(car) { return car.lap * CL_N + car.nearIdx; }

// ---------------------------------------------------------------- AI
function aiControl(car, dt) {
  const skill = car.skill;
  // 시야거리: 약한 AI는 가까이만 봐서 코너 대응이 늦음
  const lookahead = Math.round(7 + skill * 17);
  const ti = (car.nearIdx + lookahead) % CL_N;
  const target = CENTERLINE[ti];
  const tan = CL_TANGENT[ti];
  // 레이싱라인 횡오프셋(차량 분산)
  const nx = -tan.y, ny = tan.x;
  const tx = target.x + nx * car.lateral;
  const ty = target.y + ny * car.lateral;

  const desired = Math.atan2(ty - car.y, tx - car.x);
  let diff = desired - car.angle;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  while (diff < -Math.PI) diff += 2 * Math.PI;

  const steer = Math.max(-1, Math.min(1, diff * 2.2));

  // 앞쪽 곡률 평가 → 코너에서 감속
  const aHead = CL_TANGENT[(car.nearIdx + 6) % CL_N];
  const aFar = CL_TANGENT[(car.nearIdx + lookahead) % CL_N];
  const curve = 1 - (aHead.x * aFar.x + aHead.y * aFar.y); // 0(직선)~2(급커브)
  const sharp = Math.abs(diff) > 0.6 || curve > 0.5;
  // 코너에서의 액셀: 실력이 높을수록 코너에서도 속도를 덜 죽임
  let throttle = sharp ? (0.25 + skill * 0.45) : (0.55 + skill * 0.45);

  // 실력별 최고속 제한 — 체감 난이도의 핵심 레버(폭을 넓게)
  const topFactor = 0.58 + skill * 0.44; // skill 0.3→0.71, 0.7→0.89, 1.0→1.02
  if (speedOf(car) > MAX_SPEED * topFactor) throttle = 0;

  stepCar(car, { steer, throttle, brake: 0 }, dt);
}

// 차량 간 충돌(겹침 방지). 길쭉한 차를 앞/뒤 2점(캡슐형)으로 근사해
// 각 점쌍을 분리 + 접근 속도 반사(동일 질량). 옆으로 나란히는 허용.
const CAR_PT_OFF = 16; // 중심에서 앞/뒤 점까지 거리
const CAR_PT_R = 15;   // 점 반경
function carPoints(c) {
  const fx = Math.cos(c.angle), fy = Math.sin(c.angle);
  return [
    { x: c.x + fx * CAR_PT_OFF, y: c.y + fy * CAR_PT_OFF },
    { x: c.x - fx * CAR_PT_OFF, y: c.y - fy * CAR_PT_OFF },
  ];
}
function resolveCollisions() {
  const cars = state.cars;
  const min = CAR_PT_R * 2;
  for (let a = 0; a < cars.length; a++) {
    for (let b = a + 1; b < cars.length; b++) {
      const A = cars[a], B = cars[b];
      if (Math.abs(A.x - B.x) > 90 || Math.abs(A.y - B.y) > 90) continue; // 광역 컬링
      const pa = carPoints(A), pb = carPoints(B);
      for (const p of pa) {
        for (const q of pb) {
          const dx = q.x - p.x, dy = q.y - p.y;
          const d = Math.hypot(dx, dy);
          if (d <= 0 || d >= min) continue;
          const nx = dx / d, ny = dy / d;
          const overlap = (min - d) / 2;
          A.x -= nx * overlap; A.y -= ny * overlap;
          B.x += nx * overlap; B.y += ny * overlap;
          const vn = (B.vx - A.vx) * nx + (B.vy - A.vy) * ny;
          if (vn < 0) {
            const j = -(1 + 0.25) * vn / 2; // restitution
            A.vx -= j * nx; A.vy -= j * ny;
            B.vx += j * nx; B.vy += j * ny;
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------- 멀티플레이어
const net = {
  ws: null, pid: null, room: null, connected: false,
  isHost: false, members: [], inLobby: false,
  peers: new Map(), // pid -> car
  lastSent: 0,
};

function connectMultiplayer(room, name) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(room)}`);
  net.ws = ws; net.room = room;
  ws.onopen = () => {
    net.connected = true;
    ws.send(JSON.stringify({ type: "hello", name, color: player.color }));
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === "joined") {
      net.pid = msg.pid; net.isHost = !!msg.host;
    } else if (msg.type === "lobby") {
      net.members = msg.members || [];
      net.isHost = msg.host === net.pid;
      if (net.inLobby) renderLobby();
    } else if (msg.type === "start") {
      beginRaceMP(msg);
    } else if (msg.type === "pos") {
      let car = net.peers.get(msg.pid);
      if (!car) {
        car = makeCar({ name: msg.name || "Racer", color: msg.color || "#888", isRemote: true });
        net.peers.set(msg.pid, car);
      }
      if (msg.name) car.name = msg.name;
      if (msg.color) car.color = msg.color;
      car.x = msg.x; car.y = msg.y; car.angle = msg.angle;
      car.lap = msg.lap || 0; car.nearIdx = msg.idx || 0;
      car._lastSeen = state.clock;
      if (!state.cars.includes(car)) state.cars.push(car);
    } else if (msg.type === "leave") {
      const car = net.peers.get(msg.pid);
      if (car) { const i = state.cars.indexOf(car); if (i >= 0) state.cars.splice(i, 1); }
      net.peers.delete(msg.pid);
    }
  };
  ws.onclose = () => { net.connected = false; };
  ws.onerror = () => { setLobbyHint("연결 실패 — 서버가 실행 중인지 확인하세요."); };
}

function sendPos() {
  if (!net.connected || !net.ws) return;
  if (state.clock - net.lastSent < 0.05) return; // ~20Hz
  net.lastSent = state.clock;
  net.ws.send(JSON.stringify({
    type: "pos",
    x: player.x, y: player.y, angle: player.angle,
    lap: player.lap, idx: player.nearIdx,
    name: player.name, color: player.color,
  }));
}

// ---------------------------------------------------------------- 사운드
// 실제 엔진 녹음(Trigger Rally, engine.wav)을 루프 재생 + RPM 으로 피치 변조.
// 변속 시 RPM 이 떨어져 피치도 내려가고, 클러치 컷(짧은 음량 끊김)이 들어간다.
// 샘플 로드 실패 시 고회전 합성 엔진음으로 폴백.
const Sound = (() => {
  const FILE = "/static/assets/audio/engine.wav";
  let actx = null, master = null, filter = null;
  let src = null, sampleGain = null;   // 실제 엔진 루프(바디)
  let oscs = [], synthGain = null;     // 신스 스크림 레이어(F1 고음)
  let screechGain = null;              // 타이어 스키드(끼이익)
  let raw = null, useSample = false, shiftUntil = 0;

  fetch(FILE).then((r) => r.arrayBuffer()).then((b) => { raw = b; }).catch(() => {});

  function buildScream() {
    const defs = [
      { type: "sawtooth", mult: 1.0,  gain: 0.45 },
      { type: "sawtooth", mult: 1.01, gain: 0.40 },
      { type: "square",   mult: 2.0,  gain: 0.30 },
      { type: "sawtooth", mult: 3.0,  gain: 0.16 },
      { type: "sawtooth", mult: 0.5,  gain: 0.16 },
    ];
    oscs = defs.map((d) => {
      const o = actx.createOscillator(); o.type = d.type;
      const g = actx.createGain(); g.gain.value = d.gain;
      o.connect(g); g.connect(synthGain); o.start();
      return { o, mult: d.mult };
    });
  }

  function ensure() {
    if (actx) return;
    try {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      master = actx.createGain(); master.gain.value = 0;
      filter = actx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 1400;
      filter.connect(master); master.connect(actx.destination);
      synthGain = actx.createGain(); synthGain.gain.value = 0; synthGain.connect(filter);
      sampleGain = actx.createGain(); sampleGain.gain.value = 0; sampleGain.connect(filter);
      buildScream(); // 스크림 레이어는 항상 준비
      // 타이어 스키드(끼이익): 화이트노이즈 + 밴드패스
      const nb = actx.createBuffer(1, Math.floor(actx.sampleRate * 1.5), actx.sampleRate);
      const nd = nb.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      const noise = actx.createBufferSource(); noise.buffer = nb; noise.loop = true;
      const bp = actx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2000; bp.Q.value = 4;
      screechGain = actx.createGain(); screechGain.gain.value = 0;
      // 엔진 마스터를 거치지 않고 바로 출력(엔진 볼륨에 묻히지 않게)
      noise.connect(bp); bp.connect(screechGain); screechGain.connect(actx.destination); noise.start();
      if (raw) {
        actx.decodeAudioData(raw.slice(0))
          .then((buf) => {
            src = actx.createBufferSource(); src.buffer = buf; src.loop = true;
            src.connect(sampleGain); src.start();
            useSample = true;
          })
          .catch(() => { useSample = false; });
      }
    } catch { actx = null; }
  }

  return {
    resume() { ensure(); if (actx && actx.state === "suspended") actx.resume(); },
    engine(rpm, throttle, sp) {
      if (!actx || !master) return;
      const t = actx.currentTime;
      filter.frequency.setTargetAtTime(1400 + rpm * 7500 + (throttle ? 1500 : 0), t, 0.05);
      let vol = 0.05 + sp * 0.11 + rpm * 0.05 + (throttle ? 0.05 : 0);
      if (t < shiftUntil) vol *= 0.25; // 변속 순간 클러치 컷
      master.gain.setTargetAtTime(vol, t, 0.05);
      // 스크림 레이어 주파수(고회전 F1 휘파람)
      const base = 160 + rpm * 820;
      oscs.forEach((x) => x.o.frequency.setTargetAtTime(base * x.mult, t, 0.04));
      if (useSample && src) {
        // 하이브리드: 실제 녹음(바디) + 스크림(고회전일수록↑)
        src.playbackRate.setTargetAtTime(0.85 + rpm * 1.25, t, 0.06);
        sampleGain.gain.setTargetAtTime(0.85, t, 0.1);
        synthGain.gain.setTargetAtTime(0.20 + rpm * 0.18, t, 0.1);
      } else {
        // 폴백: 스크림 신스 단독
        sampleGain.gain.setTargetAtTime(0, t, 0.1);
        synthGain.gain.setTargetAtTime(0.9, t, 0.1);
      }
    },
    screech(amount) {
      if (!actx || !screechGain) return;
      const a = Math.max(0, Math.min(1, amount));
      screechGain.gain.setTargetAtTime(a * 0.5, actx.currentTime, 0.05);
    },
    shift() { if (actx) shiftUntil = actx.currentTime + 0.09; },
    silence() {
      if (actx && master) master.gain.setTargetAtTime(0, actx.currentTime, 0.1);
      if (actx && screechGain) screechGain.gain.setTargetAtTime(0, actx.currentTime, 0.1);
    },
    beep(freq, dur) {
      if (!actx) return;
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = "square"; o.frequency.value = freq;
      g.gain.value = 0.12;
      o.connect(g); g.connect(actx.destination);
      o.start();
      g.gain.setTargetAtTime(0, actx.currentTime + dur * 0.5, dur * 0.3);
      o.stop(actx.currentTime + dur);
    },
  };
})();

// ---------------------------------------------------------------- 에셋(스프라이트)
// 두 디자인 모두 "빨강 베이스 1장 + hue-rotate"로 CAR_HUES 색을 미리 굽는다.
//  - f1:     F1 포뮬러카(코가 오른쪽 +x)
//  - kenney: Kenney 탑다운 차(코가 위쪽)
const SPRITES = {
  f1:     { imgs: [], aspect: 641 / 258, faceUp: false, base: "/static/assets/f1/red.png" },
  kenney: { imgs: [], aspect: 71 / 131,  faceUp: true,  base: "/static/assets/cars/red.png" },
};
function tintFrom(baseImg, target) {
  CAR_HUES.forEach((h, i) => {
    const c = document.createElement("canvas");
    c.width = baseImg.width; c.height = baseImg.height;
    const x = c.getContext("2d");
    x.filter = h === 0 ? "saturate(1.15)" : `hue-rotate(${h}deg) saturate(1.3)`;
    x.drawImage(baseImg, 0, 0);
    target.imgs[i] = c;
  });
}
function loadSprites() {
  for (const set of Object.values(SPRITES)) {
    const img = new Image();
    img.onload = () => { set.aspect = img.width / img.height; tintFrom(img, set); };
    img.onerror = () => {};
    img.src = set.base;
  }
}
loadSprites();

// 선택된 차량(메뉴에서 변경)
const selectedCar = { color: 0, design: "f1" };

// ---------------------------------------------------------------- 게임 상태
const state = {
  mode: null,        // "solo" | "mp"
  phase: "menu",     // "menu" | "countdown" | "race" | "done"
  clock: 0,
  totalLaps: 3,
  countdown: 0,
  cars: [],          // 로컬 시뮬 차량(플레이어 + AI)
  results: [],
};
let player = makeCar({ name: "You", color: PALETTE[0], isAI: false });
const cam = { x: 0, y: 0 };
// 카메라 줌(화면 확대 배율). 물리는 월드 좌표 기준이라 줌을 바꿔도 핸들링은 동일.
let ZOOM = 1.3;
// 텔레메트리(부드럽게 보간된 표시값)
const telem = { thr: 0, brk: 0, steer: 0, rpm: 0 };
let playerSteer = 0; // 부드러운 조향값(키보드 즉시 풀조향 방지 → 트위치/과도 감속 완화)

// ---------------------------------------------------------------- 게임 시작
// base/spread: AI 실력(0~1) 분포. 난이도별로 구간을 겹치지 않게 벌려 체감차를 키움.
// assist: 플레이어 그립 보정(↑ = 코너에서 덜 미끄러짐 = 쉬움).
const DIFF = {
  easy:   { base: 0.26, spread: 0.20, assist: 1.5 },  // 실력 0.26~0.46 (최고속 ~70~78%)
  normal: { base: 0.56, spread: 0.22, assist: 1.0 },  // 실력 0.56~0.78 (최고속 ~83~92%)
  hard:   { base: 0.90, spread: 0.14, assist: 0.9 },  // 실력 0.90~1.04 (최고속 ~98%+)
};

function startSolo(name, laps, aiCount, difficulty, trackKey) {
  state.mode = "solo";
  state.totalLaps = laps;
  state.difficulty = difficulty || "normal";
  state.trackKey = trackKey;
  loadTrack(trackKey);
  const d = DIFF[state.difficulty] || DIFF.normal;

  const pc = selectedCar.color, pd = selectedCar.design;
  player = makeCar({ name: name || "You", color: PALETTE[pc], spriteIdx: pc, design: pd });
  player.gripMul = d.assist;
  state.cars = [player];
  for (let i = 0; i < aiCount; i++) {
    const skill = d.base + (i / Math.max(1, aiCount)) * d.spread;
    const ci = (pc + i + 1) % CAR_HUES.length; // 플레이어와 다른 색으로
    const ai = makeCar({
      name: "CPU " + (i + 1),
      color: PALETTE[ci],
      isAI: true, skill, design: pd,
      lateral: (i % 2 === 0 ? 1 : -1) * (16 + (i % 3) * 14),
      spriteIdx: ci,
    });
    state.cars.push(ai);
  }
  state.cars.forEach((c, i) => resetCarToGrid(c, i));
  beginCountdown();
}

// 대기실 입장: 접속만 하고 출발은 방장이 시작할 때까지 대기
function enterLobby(name, room) {
  state.mode = "mp";
  net.inLobby = true;
  player = makeCar({ name: name || "You", color: PALETTE[selectedCar.color], spriteIdx: selectedCar.color, design: selectedCar.design });
  net.peers.clear();
  state.cars = [player];
  connectMultiplayer(room, player.name);
  document.getElementById("lobby-room").textContent = room;
  hide("menu"); show("lobby");
  renderLobby();
}

// 방장이 보낸 설정으로 전원 동시 출발
function beginRaceMP(cfg) {
  net.inLobby = false;
  const trackKey = cfg.track || menuSelections().track;
  const laps = cfg.laps || 3;
  const diff = cfg.difficulty || "normal";
  state.totalLaps = laps;
  state.trackKey = trackKey;
  loadTrack(trackKey);
  player.gripMul = (DIFF[diff] || DIFF.normal).assist;
  // 대기실 멤버 순서대로 그리드 슬롯 배정(겹침 방지)
  const slot = Math.max(0, net.members.findIndex((m) => m.pid === net.pid));
  state.cars = [player];
  net.peers.forEach((c) => state.cars.push(c));
  resetCarToGrid(player, slot);
  state.results = [];
  hide("lobby");
  beginCountdown();
}

function renderLobby() {
  const box = document.getElementById("lobby-players");
  box.innerHTML = "";
  net.members.forEach((m) => {
    const row = document.createElement("div");
    row.className = "lobby-player" + (m.pid === net.pid ? " me" : "");
    row.innerHTML = `<span class="dot" style="background:${m.color}"></span>
      <span>${escapeHtml(m.name)}${m.pid === net.pid ? " (나)" : ""}</span>
      ${m.host ? '<span class="crown">👑 방장</span>' : ""}`;
    box.appendChild(row);
  });
  const s = menuSelections();
  document.getElementById("lobby-cfg").textContent =
    `설정: ${TRACKS[s.track].name} · ${s.laps}랩 · 난이도 ${s.difficulty}`;
  const startBtn = document.getElementById("btn-start");
  if (net.isHost) {
    startBtn.classList.remove("hidden");
    setLobbyHint("당신이 방장입니다. 위 설정(트랙·랩·난이도)으로 모두 함께 출발합니다.");
  } else {
    startBtn.classList.add("hidden");
    setLobbyHint("방장이 시작하기를 기다리는 중...");
  }
}

function leaveLobby() {
  net.inLobby = false;
  if (net.ws) { try { net.ws.close(); } catch {} }
  net.peers.clear();
  state.mode = null;
  state.phase = "menu";
  hide("lobby"); show("menu");
}

function beginCountdown() {
  hide("menu"); hide("result");
  show("hud");
  state.phase = "countdown";
  state.countdown = 3.999;
  Sound.resume();
}

function startRace() {
  state.phase = "race";
  const t = state.clock;
  state.cars.forEach((c) => { c.lapStart = t; c._prevIdx = c.nearIdx; });
}

function onFinish(car) {
  if (!state.results.includes(car)) state.results.push(car);
  if (car === player) {
    // 플레이어 완주 시 잠깐 후 결과
    setTimeout(showResults, 1200);
  }
}

function showResults() {
  if (state.phase === "done") return;
  state.phase = "done";
  Sound.silence();
  // 순위: 완주자(완주시간) → 미완주(진행도)
  const ranked = [...state.cars].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return progress(b) - progress(a);
  });
  const body = document.getElementById("result-body");
  body.innerHTML = "";
  ranked.forEach((c, i) => {
    const row = document.createElement("div");
    row.className = "res-row" + (c === player ? " me" : "");
    const best = c.bestLap != null ? fmt(c.bestLap) : "--";
    const tot = c.finished ? fmt(c.finishTime) : "DNF";
    row.innerHTML = `<span class="pos">${i + 1}위</span>
      <span>${escapeHtml(c.name)}</span>
      <span>베스트 ${best}</span>
      <span>${tot}</span>`;
    body.appendChild(row);
  });
  const myRank = ranked.indexOf(player) + 1;
  document.getElementById("result-title").textContent =
    myRank === 1 ? "🏆 우승!" : `🏁 ${myRank}위 완주`;
  show("result");
}

// ---------------------------------------------------------------- 메인 루프
let lastT = performance.now();
function loop(now) {
  let dt = (now - lastT) / 1000;
  lastT = now;
  if (dt > 0.05) dt = 0.05; // 큰 프레임 점프 방지
  state.clock += dt;

  if (state.phase === "countdown") {
    const prev = Math.ceil(state.countdown);
    state.countdown -= dt;
    const cur = Math.ceil(state.countdown);
    if (cur !== prev) {
      if (cur === 0) { setBig("GO!"); Sound.beep(880, 0.4); setTimeout(() => setBig(""), 700); }
      else if (cur > 0) { setBig(String(cur)); Sound.beep(440, 0.18); }
    }
    if (state.countdown <= 0 && state.phase === "countdown") startRace();
  }

  if (state.phase === "race" || state.phase === "countdown" || state.phase === "done") {
    update(dt);
  }
  render();
  requestAnimationFrame(loop);
}

function update(dt) {
  const racing = state.phase === "race";
  // 플레이어 — 조향을 목표값으로 부드럽게 보간(아날로그처럼)
  if (racing && !player.finished) {
    playerSteer += (steerInput() - playerSteer) * Math.min(1, 7 * dt);
    stepCar(player, { steer: playerSteer, throttle: throttleInput(), brake: brakeInput() }, dt);
  } else if (state.phase === "countdown") {
    playerSteer = 0;
    // 출발 전 정지 유지
    player.vx *= 0.8; player.vy *= 0.8;
  }
  // AI
  if (racing) {
    for (const c of state.cars) {
      if (c.isAI && !c.finished) aiControl(c, dt);
    }
    resolveCollisions(); // 차량 겹침 방지
  }
  // 멀티 송신
  if (state.mode === "mp") sendPos();

  // 사운드(플레이어) — 기어/RPM 기반, 변속 감지 시 변속음
  const sp = Math.min(1, speedOf(player) / MAX_SPEED);
  if (state.phase === "race") {
    const gs = gearState(sp);
    Sound.engine(gs.rpm, throttleInput(), sp);
    if (player._gear != null && gs.gear > player._gear) Sound.shift();
    player._gear = gs.gear;
    // 타이어 끼이익: 빠른 속도에서 많이 꺾을수록 커짐
    const turnHard = Math.abs(playerSteer) * sp;
    Sound.screech(Math.max(0, turnHard - 0.12) / 0.5);
  } else {
    Sound.screech(0);
  }

  // 카메라(부드럽게 추적, 약간 진행방향 리드)
  const lead = 90;
  const tx = player.x + Math.cos(player.angle) * lead;
  const ty = player.y + Math.sin(player.angle) * lead;
  cam.x += (tx - cam.x) * Math.min(1, 6 * dt);
  cam.y += (ty - cam.y) * Math.min(1, 6 * dt);

  // 텔레메트리 값 보간
  const k = Math.min(1, 12 * dt);
  telem.thr += ((player.ctrl.throttle || 0) - telem.thr) * k;
  telem.brk += ((player.ctrl.brake || 0) - telem.brk) * k;
  telem.steer += ((player.ctrl.steer || 0) - telem.steer) * k;

  updateHUD();
}

// ---------------------------------------------------------------- 렌더링
function render() {
  ctx.save();
  ctx.scale(DPR, DPR);
  const vw = window.innerWidth, vh = window.innerHeight;

  // 배경(잔디)
  ctx.fillStyle = "#243a1c";
  ctx.fillRect(0, 0, vw, vh);

  ctx.save();
  ctx.translate(vw / 2, vh / 2);
  ctx.scale(ZOOM, ZOOM);
  ctx.translate(-cam.x, -cam.y);

  drawGrassTexture(vw, vh);
  drawTrack();
  drawStartLine();

  // 차량들(원격 + 로컬)
  if (state.mode === "mp") {
    for (const c of net.peers.values()) drawCar(c);
  }
  for (const c of state.cars) if (c !== player) drawCar(c);
  drawCar(player);

  ctx.restore();

  drawMinimap(vw, vh);
  if (state.phase !== "menu") drawTelemetry(vw, vh);
  ctx.restore();
}

// 가속/브레이크/속도/기어/조향을 보여주는 계기판(하단 중앙)
function drawTelemetry(vw, vh) {
  const W = 360, H = 116;
  const ox = (vw - W) / 2, oy = vh - H - 16;
  const sp = Math.min(1, speedOf(player) / MAX_SPEED);
  const kmh = Math.round(sp * DISPLAY_TOP_KMH);

  // 진행방향 속도(후진 판별)
  const fwd = player.vx * Math.cos(player.angle) + player.vy * Math.sin(player.angle);

  // 패널 배경
  ctx.fillStyle = "rgba(10,12,17,0.82)";
  roundRect(ox, oy, W, H, 14); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1; ctx.stroke();

  // ---- 왼쪽: THROTTLE / BRAKE 세로 바 ----
  const barW = 26, barH = 78, gap = 14;
  const bx = ox + 20, by = oy + 20;
  drawVBar(bx, by, barW, barH, telem.thr, "#2ecc71", "THR");
  drawVBar(bx + barW + gap, by, barW, barH, telem.brk, "#e74c3c", "BRK");

  // ---- 중앙: RPM 반원 게이지 + 기어 ----
  const cx = ox + W / 2 + 6, cy = oy + H - 28, R = 46;
  const gs = gearState(sp);
  const rpm = gs.rpm;
  ctx.lineCap = "round";
  // 배경 호
  ctx.beginPath();
  ctx.arc(cx, cy, R, Math.PI, 2 * Math.PI);
  ctx.strokeStyle = "rgba(255,255,255,0.12)"; ctx.lineWidth = 8; ctx.stroke();
  // RPM 호(레드존이면 빨강)
  ctx.beginPath();
  ctx.arc(cx, cy, R, Math.PI, Math.PI + Math.PI * rpm);
  ctx.strokeStyle = rpm > 0.82 ? "#e74c3c" : "#ffcf33"; ctx.lineWidth = 8; ctx.stroke();
  // 기어 숫자
  let gear = "N";
  if (fwd < -8) gear = "R";
  else if (kmh > 1) gear = String(gs.gear + 1);
  ctx.fillStyle = "#fff"; ctx.textAlign = "center";
  ctx.font = "700 30px Segoe UI";
  ctx.fillText(gear, cx, cy - 6);
  ctx.fillStyle = "#8b93a3"; ctx.font = "10px Segoe UI";
  ctx.fillText("GEAR", cx, cy + 8);

  // ---- 오른쪽: 속도 + 조향 ----
  const rx = ox + W - 84;
  ctx.textAlign = "right";
  ctx.fillStyle = "#fff"; ctx.font = "700 38px Segoe UI";
  ctx.fillText(String(kmh), ox + W - 18, oy + 46);
  ctx.fillStyle = "#8b93a3"; ctx.font = "11px Segoe UI";
  ctx.fillText("km/h", ox + W - 18, oy + 60);

  // 조향 인디케이터
  const swW = 90, swX = ox + W - 18 - swW, swY = oy + H - 22;
  ctx.fillStyle = "rgba(255,255,255,0.1)";
  roundRect(swX, swY, swW, 8, 4); ctx.fill();
  const half = swW / 2;
  const sv = Math.max(-1, Math.min(1, telem.steer));
  ctx.fillStyle = "#3b86e2";
  if (sv >= 0) { roundRect(swX + half, swY, half * sv, 8, 4); ctx.fill(); }
  else { roundRect(swX + half + half * sv, swY, -half * sv, 8, 4); ctx.fill(); }
  ctx.fillStyle = "#fff";
  ctx.fillRect(swX + half - 1, swY - 2, 2, 12);
}

function drawVBar(x, y, w, h, v, color, label) {
  v = Math.max(0, Math.min(1, v));
  ctx.fillStyle = "rgba(255,255,255,0.1)";
  roundRect(x, y, w, h, 5); ctx.fill();
  const fh = h * v;
  ctx.fillStyle = color;
  roundRect(x, y + h - fh, w, fh, 5); ctx.fill();
  ctx.fillStyle = "#cfd3d8"; ctx.font = "10px Segoe UI"; ctx.textAlign = "center";
  ctx.fillText(label, x + w / 2, y + h + 12);
}

function drawGrassTexture(vw, vh) {
  // 가벼운 줄무늬로 속도감
  const b = TRACK_BOUNDS;
  ctx.fillStyle = "rgba(255,255,255,0.025)";
  const step = 120;
  for (let x = Math.floor(b.minX / step) * step; x < b.maxX; x += step * 2) {
    ctx.fillRect(x, b.minY, step, b.maxY - b.minY);
  }
}

// 변수폭 도로 — 센터라인을 따라 두꺼운 라운드 선으로 그림.
// 겹쳐도 같은 색으로 합쳐질 뿐, 가장자리 접힘/스파이크가 수학적으로 불가능.
function drawRoadStroke(extra, style) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = style;
  for (let i = 0; i < CL_N; i++) {
    const a = CENTERLINE[i], b = CENTERLINE[(i + 1) % CL_N];
    ctx.lineWidth = halfAt(i) + halfAt((i + 1) % CL_N) + extra; // ≈ 전체폭 + 여유
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
}

function drawTrack() {
  // 테두리(밝은 회색) — 트랙 한계처럼 보임
  drawRoadStroke(14, "#cfd3d8");
  // 도로(아스팔트)
  drawRoadStroke(0, "#2b2f36");
  // 중앙 점선
  ctx.lineCap = "butt";
  ctx.strokeStyle = "rgba(255,255,255,0.4)";
  ctx.lineWidth = 4;
  ctx.setLineDash([26, 30]);
  strokeCenterline();
  ctx.setLineDash([]);
}

// 트랙 한계 흰색 라인 — 도로의 정확한 양쪽 가장자리(변수폭)를 따라 그림
function drawEdgeLines() {
  if (CL_N === 0) return;
  ctx.save();
  ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineJoin = "round"; ctx.setLineDash([]);
  for (const s of [1, -1]) {
    ctx.beginPath();
    for (let i = 0; i <= CL_N; i++) {
      const k = i % CL_N, h = halfAt(k);
      const x = CENTERLINE[k].x + CL_NORMAL[k].x * h * s;
      const y = CENTERLINE[k].y + CL_NORMAL[k].y * h * s;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.stroke();
  }
  ctx.restore();
}

// 뚜렷한 코너에서 양쪽 가장자리(정확히 도로 경계 안쪽)에 빨강/흰 연석을 그린다.
function drawCurbs() {
  if (CL_N === 0) return;
  const kerb = 12;
  const THRESH = 0.22; // 뚜렷한 코너에만

  const isCorner = (i) => CL_CURV[i] >= THRESH;
  let start = 0;
  while (start < CL_N && isCorner(start)) start++;
  const runs = [];
  if (start === CL_N) {
    runs.push(Array.from({ length: CL_N }, (_, k) => k));
  } else {
    let cur = null;
    for (let k = 0; k < CL_N; k++) {
      const idx = (start + k) % CL_N;
      if (isCorner(idx)) { if (!cur) { cur = []; runs.push(cur); } cur.push(idx); }
      else cur = null;
    }
  }

  ctx.save();
  ctx.lineWidth = kerb;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  for (const run of runs) {
    if (run.length < 5) continue;
    for (const s of [1, -1]) {
      ctx.beginPath();
      for (let n = 0; n < run.length; n++) {
        const i = run[n];
        const off = halfAt(i) - kerb / 2; // 도로 경계 바로 안쪽
        const x = CENTERLINE[i].x + CL_NORMAL[i].x * off * s;
        const y = CENTERLINE[i].y + CL_NORMAL[i].y * off * s;
        if (n === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.setLineDash([18, 18]);
      ctx.lineDashOffset = 0; ctx.strokeStyle = "#d23b3b"; ctx.stroke();
      ctx.lineDashOffset = 18; ctx.strokeStyle = "#f2f2f2"; ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  ctx.restore();
}

function strokeCenterline() {
  ctx.beginPath();
  ctx.moveTo(CENTERLINE[0].x, CENTERLINE[0].y);
  for (let i = 1; i < CL_N; i++) ctx.lineTo(CENTERLINE[i].x, CENTERLINE[i].y);
  ctx.closePath();
  ctx.stroke();
}

function drawStartLine() {
  const p = CENTERLINE[0];
  const t = CL_TANGENT[0];
  const width = halfAt(0) * 2; // 변수폭
  const half = width / 2;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(Math.atan2(t.y, t.x));
  // 체커 패턴
  const rows = 2, cols = Math.max(4, Math.round(width / 20));
  const cw = 16, ch = width / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? "#f5f5f5" : "#15171c";
      ctx.fillRect(r * cw - cw, c * ch - half, cw, ch);
    }
  }
  ctx.restore();
}

function drawCar(car) {
  // 화면 밖이면 스킵
  const dx = car.x - cam.x, dy = car.y - cam.y;
  if (Math.abs(dx) > window.innerWidth / 2 + 120 || Math.abs(dy) > window.innerHeight / 2 + 120) {
    if (car !== player) return;
  }
  ctx.save();
  ctx.translate(car.x, car.y);
  ctx.rotate(car.angle);

  const set = SPRITES[car.design] || SPRITES.f1;
  const sprite = set.imgs[car.spriteIdx];
  const L = 60;                       // 차 길이(진행축)
  if (sprite) {
    ctx.shadowColor = "rgba(0,0,0,0.4)";
    ctx.shadowBlur = 6; ctx.shadowOffsetY = 3;
    if (set.faceUp) {
      // Kenney 스프라이트는 코가 위쪽 → 90° 보정 후 세로로 그림
      const Wd = L * set.aspect;      // aspect = width/height
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(sprite, -Wd / 2, -L / 2, Wd, L);
    } else {
      // F1: 코가 오른쪽(+x) → angle 0 과 일치
      const Wd = L / set.aspect;
      ctx.drawImage(sprite, -L / 2, -Wd / 2, L, Wd);
    }
  } else {
    drawVectorCar(car.color, 46, 24);
  }

  ctx.restore();

  // 이름표
  if (car.isAI || car.isRemote) {
    ctx.save();
    ctx.translate(car.x, car.y - 34);
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.font = "12px Segoe UI";
    ctx.textAlign = "center";
    ctx.fillText(car.name, 1, 1);
    ctx.fillStyle = "#fff";
    ctx.fillText(car.name, 0, 0);
    ctx.restore();
  }
}

function drawVectorCar(color, L, Wd) {
  // 그림자
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  roundRect(-L / 2 + 2, -Wd / 2 + 3, L, Wd, 6);
  ctx.fill();
  // 차체
  ctx.fillStyle = color;
  roundRect(-L / 2, -Wd / 2, L, Wd, 6);
  ctx.fill();
  // 명암
  const grad = ctx.createLinearGradient(0, -Wd / 2, 0, Wd / 2);
  grad.addColorStop(0, "rgba(255,255,255,0.25)");
  grad.addColorStop(0.5, "rgba(255,255,255,0)");
  grad.addColorStop(1, "rgba(0,0,0,0.25)");
  ctx.fillStyle = grad;
  roundRect(-L / 2, -Wd / 2, L, Wd, 6);
  ctx.fill();
  // 앞유리 + 보닛
  ctx.fillStyle = "rgba(20,30,45,0.85)";
  roundRect(2, -Wd / 2 + 4, 12, Wd - 8, 3);
  ctx.fill();
  // 헤드라이트
  ctx.fillStyle = "#fff7cc";
  ctx.fillRect(L / 2 - 3, -Wd / 2 + 3, 3, 5);
  ctx.fillRect(L / 2 - 3, Wd / 2 - 8, 3, 5);
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawMinimap(vw, vh) {
  const b = TRACK_BOUNDS;
  const mw = 160, mh = 110, pad = 14;
  const ox = vw - mw - pad, oy = vh - mh - pad - 0;
  const sx = mw / (b.maxX - b.minX), sy = mh / (b.maxY - b.minY);
  const sc = Math.min(sx, sy);
  const fx = (x) => ox + (x - b.minX) * sc;
  const fy = (y) => oy + (y - b.minY) * sc;

  ctx.save();
  ctx.fillStyle = "rgba(10,12,17,0.7)";
  roundRect(ox - 8, oy - 8, mw + 16, mh + 16, 10); ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(fx(CENTERLINE[0].x), fy(CENTERLINE[0].y));
  for (let i = 1; i < CL_N; i += 2) ctx.lineTo(fx(CENTERLINE[i].x), fy(CENTERLINE[i].y));
  ctx.closePath(); ctx.stroke();

  const all = [...state.cars];
  if (state.mode === "mp") all.push(...net.peers.values());
  for (const c of all) {
    ctx.fillStyle = c === player ? "#fff" : c.color;
    ctx.beginPath();
    ctx.arc(fx(c.x), fy(c.y), c === player ? 4 : 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- HUD/유틸
function updateHUD() {
  document.getElementById("hud-lap").textContent =
    `${Math.min(player.lap + 1, state.totalLaps)}/${state.totalLaps}`;
  // 순위 (state.cars 에 플레이어+AI+원격차가 이미 모두 포함됨)
  const ranked = [...state.cars].sort((a, b) => progress(b) - progress(a));
  const pos = ranked.indexOf(player) + 1;
  document.getElementById("hud-pos").textContent = `${pos}/${ranked.length}`;
  // 현재 랩 시간
  const cur = state.phase === "race" ? Math.max(0, state.clock - player.lapStart) : 0;
  document.getElementById("hud-time").textContent = fmt(cur);
  document.getElementById("hud-best").textContent = player.bestLap != null ? fmt(player.bestLap) : "--";
  // 속도(km/h 느낌으로 스케일)
  const kmh = Math.round(speedOf(player) / MAX_SPEED * DISPLAY_TOP_KMH);
  document.getElementById("hud-speed").textContent = kmh;
}

function fmt(sec) {
  if (sec == null) return "--";
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(2).padStart(5, "0");
  return m > 0 ? `${m}:${s}` : `${s}`;
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function show(id) { document.getElementById(id).classList.remove("hidden"); }
function hide(id) { document.getElementById(id).classList.add("hidden"); }
function setBig(t) { const e = document.getElementById("bigtext"); e.textContent = t; e.classList.toggle("hidden", !t); }
function setMpInfo(t) { document.getElementById("mp-info").textContent = t; }
function setLobbyHint(t) { const e = document.getElementById("lobby-hint"); if (e) e.textContent = t; }

// ---------------------------------------------------------------- 메뉴 배선
function menuSelections() {
  return {
    name: document.getElementById("name").value.trim() || "You",
    laps: parseInt(document.getElementById("laps").value, 10) || 3,
    ai: parseInt(document.getElementById("ai").value, 10) || 0,
    difficulty: document.getElementById("difficulty").value,
    track: document.getElementById("track").value,
  };
}

document.getElementById("btn-solo").addEventListener("click", () => {
  const s = menuSelections();
  startSolo(s.name, s.laps, s.ai, s.difficulty, s.track);
});

// 방 만들기(방장): 서버에서 고유 코드 발급받아 대기실 입장
document.getElementById("btn-create").addEventListener("click", () => {
  const name = document.getElementById("name").value.trim() || "Racer";
  setMpInfo("방 생성 중...");
  fetch("/api/new_room").then((r) => r.json()).then((d) => {
    enterLobby(name, d.room_id);
  }).catch(() => setMpInfo("방 생성 실패 — 서버 연결을 확인하세요."));
});

// 참가: 입력한 방 코드로 대기실 입장
document.getElementById("btn-mp").addEventListener("click", () => {
  const name = document.getElementById("name").value.trim() || "Racer";
  const room = document.getElementById("room").value.trim().toUpperCase();
  if (!room) { setMpInfo("방 코드를 입력하거나 '방 만들기'를 누르세요."); return; }
  setMpInfo("접속 중...");
  enterLobby(name, room);
});

document.getElementById("btn-start").addEventListener("click", () => {
  if (!net.isHost || !net.connected) return;
  const s = menuSelections();
  net.ws.send(JSON.stringify({
    type: "start", track: s.track, laps: s.laps, difficulty: s.difficulty,
  }));
});

document.getElementById("btn-leave").addEventListener("click", leaveLobby);

document.getElementById("btn-again").addEventListener("click", () => {
  hide("result");
  state.results = [];
  if (state.mode === "solo") {
    const ai = state.cars.filter((c) => c.isAI).length;
    startSolo(player.name, state.totalLaps, ai, state.difficulty, state.trackKey);
  } else if (net.connected) {
    // 멀티: 대기실로 복귀(방장이 다시 시작)
    hide("hud");
    state.phase = "menu"; // 시뮬/위치송신 중단
    net.inLobby = true;
    show("lobby");
    renderLobby();
  } else {
    show("menu");
  }
});

document.getElementById("btn-menu").addEventListener("click", () => {
  hide("result"); hide("hud");
  state.phase = "menu"; state.mode = null;
  Sound.silence();
  if (net.ws) { try { net.ws.close(); } catch {} net.peers.clear(); }
  show("menu");
});

// 트랙 드롭다운 채우기(카테고리별 그룹) + 기본 트랙 로드
(function populateTracks() {
  const sel = document.getElementById("track");
  const lapsSel = document.getElementById("laps");
  const groups = [
    { cat: "custom", label: "커스텀 트랙" },
    { cat: "real", label: "실제 F1 서킷" },
  ];
  const order = [];
  for (const g of groups) {
    const og = document.createElement("optgroup");
    og.label = g.label;
    Object.keys(TRACKS).filter((k) => TRACKS[k].category === g.cat).forEach((k) => {
      const t = TRACKS[k];
      const o = document.createElement("option");
      o.value = k;
      const len = t.length_m ? ` · ${(t.length_m / 1000).toFixed(2)}km` : "";
      o.textContent = `${t.name} [${t.diff}]${len}`;
      og.appendChild(o);
      order.push(k);
    });
    sel.appendChild(og);
  }
  // 트랙 변경 시: 배경 갱신 + 권장 랩 자동 선택
  function applyTrack() {
    if (state.phase === "menu") loadTrack(sel.value);
    const rec = TRACKS[sel.value].laps;
    if ([...lapsSel.options].some((o) => +o.value === rec)) lapsSel.value = String(rec);
  }
  sel.addEventListener("change", applyTrack);
  sel.value = order[0]; // 기본값: 첫 커스텀(쉬움)
  loadTrack(sel.value);
  applyTrack();
})();

// 차량 색상/디자인 선택
(function setupCarPicker() {
  const wrap = document.getElementById("colors");
  const swatches = [];
  PALETTE.forEach((col, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch" + (i === selectedCar.color ? " sel" : "");
    b.style.background = col;
    b.title = "색상 " + (i + 1);
    b.addEventListener("click", () => {
      selectedCar.color = i;
      swatches.forEach((s, k) => s.classList.toggle("sel", k === i));
    });
    wrap.appendChild(b);
    swatches.push(b);
  });
  const design = document.getElementById("design");
  design.addEventListener("change", () => { selectedCar.design = design.value; });
})();

// 클립보드 복사 — http(비보안 LAN)에서도 동작하도록 3단 폴백
function copyText(text, btn, okLabel) {
  const restore = (label) => {
    if (!btn) return;
    const orig = btn.dataset.orig || btn.textContent;
    btn.dataset.orig = orig;
    btn.textContent = label;
    setTimeout(() => { btn.textContent = orig; }, 1500);
  };
  // 1) 표준 클립보드 API (https/localhost 에서만 존재)
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => restore(okLabel || "복사됨!"))
      .catch(() => legacy());
    return;
  }
  legacy();
  function legacy() {
    // 2) execCommand 폴백
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) { restore(okLabel || "복사됨!"); return; }
    } catch (e) { /* fall through */ }
    // 3) 마지막 수단: 직접 복사하도록 표시
    window.prompt("아래 주소를 복사해 공유하세요:", text);
  }
}

function lanBase() { return (window.__LAN_BASE || location.origin).replace(/\/$/, ""); }
function inviteURL(room) { return `${lanBase()}/?room=${encodeURIComponent(room)}`; }

// LAN 정보 표시
fetch("/api/host_info").then((r) => r.json()).then((d) => {
  const port = location.port ? ":" + location.port : "";
  window.__LAN_BASE = `http://${d.lan_ip}${port}`;
  const el = document.getElementById("mp-addr");
  if (el) el.textContent = window.__LAN_BASE;
  setMpInfo("같은 네트워크의 다른 PC에서 위 주소로 접속하세요.");
}).catch(() => {
  window.__LAN_BASE = location.origin;
  const el = document.getElementById("mp-addr");
  if (el) el.textContent = location.origin;
});

const btnCopy = document.getElementById("btn-copy");
if (btnCopy) btnCopy.addEventListener("click", () => copyText(lanBase(), btnCopy, "복사됨!"));

const btnInvite = document.getElementById("btn-invite");
if (btnInvite) btnInvite.addEventListener("click", () => {
  if (net.room) copyText(inviteURL(net.room), btnInvite, "복사됨!");
});
const btnInviteCode = document.getElementById("btn-invite-code");
if (btnInviteCode) btnInviteCode.addEventListener("click", () => {
  if (net.room) copyText(net.room, btnInviteCode, "복사됨!");
});

// 초대 링크로 들어온 경우: 방 코드 자동 입력 + 멀티 칸 펼치기
(function autofillRoom() {
  const room = new URLSearchParams(location.search).get("room");
  if (!room) return;
  const input = document.getElementById("room");
  if (input) input.value = room.slice(0, 8).toUpperCase();
  const mp = document.querySelector("details.mp");
  if (mp) mp.open = true;
})();

requestAnimationFrame(loop);
