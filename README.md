# LAN Racing 🏎️

브라우저에서 즐기는 **탑다운 서킷 레이서**. 혼자(AI 대전 / 타임어택)서도 즐기고,
같은 내부망(LAN)에서 방 코드를 공유하면 실시간 멀티 경주까지 가능합니다.

배틀쉽과 동일한 스택: **FastAPI + WebSocket 서버 + 바닐라 JS(Canvas) 클라이언트**.

## 특징

- **트랙 7종 (2개 카테고리)**:
  - *실제 F1 서킷 4*: 몬차 · 레드불링 · 바레인 · 인터라고스 — 실제 GPS 트랙을 투영·리샘플(레이아웃 단순·상설 서킷 위주)
  - *커스텀 트랙 3*: 비기너 오벌(쉬움) · 클럽 서킷(쉬움) · 에세스(보통)
  - 각 트랙에 난이도 표기, 뚜렷한 코너 **안쪽(에이펙스)** 에만 빨강/흰 **연석** 렌더링
- **차량 선택**: 디자인(F1 / 스탠다드) + **색상 10종**
- **차량 충돌**: 차량끼리 겹치지 않게 충돌 분리 처리
- **사운드**: 실제 엔진 루프 샘플(CC0) 단일 루프를 로우패스 + 피치 변조(미로드 시 합성음 폴백)
- **난이도 3단계**: 이지(AI 느림 + 접지 보조) / 노멀 / 하드(AI 매우 빠름)
- **계기판(텔레메트리)**: 스로틀·브레이크 바, RPM 게이지, 기어, 속도, 조향 인디케이터를 하단 중앙에 별도 표시
- **물리 기반 주행**: 가속/브레이크/후진, 속도 비례 조향, 횡방향 그립 드리프트, 잔디(오프로드) 감속
- **계기판(텔레메트리)**: 스로틀·브레이크 바, RPM 게이지, 기어, 속도, 조향 인디케이터
- **랩/순위/베스트랩** 실시간 HUD, 미니맵, 출발 카운트다운, 결과 화면
- **LAN 멀티(실험)**: WebSocket으로 위치 릴레이, 같은 방 코드끼리 실시간 경주

## 설치 & 실행

```bash
pip install -r requirements.txt
python -m uvicorn server.main:app --host 0.0.0.0 --port 10000
```

서버가 `http://0.0.0.0:10000`에서 실행됩니다. 브라우저로 `http://localhost:10000` 접속.

> 솔로 플레이는 정적 파일만으로도 동작하지만, LAN 멀티를 쓰려면 서버 실행이 필요합니다.

## 조작법

| 키 | 동작 |
|---|---|
| ← → (또는 A D) | 조향 |
| ↑ (또는 W) | 가속 |
| ↓ (또는 S) | 브레이크 / 후진 |
| R | 트랙으로 리스폰(이탈 시 복귀) |

## 플레이 방법

### 솔로
1. 닉네임 입력 → **서킷** / 랩 수 / AI 차량 수 / **난이도** 선택 → **솔로 시작**
2. AI를 0으로 두면 순수 **타임어택**(베스트랩은 자동 기록)

### LAN 멀티
1. **방장**: 메뉴의 **LAN 멀티** 펼치기 → **방 만들기** → 생성된 **방 코드/초대 링크**를 공유
2. **참가자**: 같은 네트워크의 다른 PC에서 호스트 주소(`http://<호스트-LAN-IP>:10000`) 접속 → 받은 **방 코드 입력 → 참가** (초대 링크를 열면 자동 입력)
3. **대기실**에 모이면 방장이 트랙·랩·난이도를 정하고 **경주 시작** → 다 같이 출발
4. 서로의 차량이 실시간으로 보입니다(고스트 방식 — 차량 간 충돌은 없음)

> 메뉴의 LAN 멀티 칸 상단에 이 서버의 접속 주소가 표시됩니다.
> 자세한 설정은 [LAN_가이드.md](LAN_가이드.md) 참고.

## 프로젝트 구조

```
racing/
├── server/
│   ├── __init__.py
│   └── main.py            # FastAPI + WebSocket 위치 릴레이
├── static/
│   ├── index.html
│   ├── css/style.css
│   ├── js/
│   │   ├── tracks.js      # 실제 F1 서킷 데이터(자동 생성)
│   │   ├── track.js       # 선택 서킷 로드 + 접선/바운딩/최근접
│   │   └── game.js        # 물리/AI/렌더/멀티/사운드/텔레메트리
│   └── assets/
│       ├── f1/            # F1 차량 스프라이트(OpenGameArt, GPL2)
│       └── cars/          # (대체) Kenney 차량 스프라이트, CC0
├── tools/
│   └── generate_tracks.py # 서킷 GeoJSON → tracks.js 재생성
├── requirements.txt
└── README.md
```

## 방화벽 설정 (Windows)

LAN의 다른 기기에서 접속하려면 호스트 PC의 10000 포트를 허용해야 합니다.

PowerShell(관리자):
```powershell
New-NetFirewallRule -DisplayName "Racing" -Direction Inbound -Protocol TCP -LocalPort 10000 -Action Allow
```

## 트랙 추가 / 재생성

`tools/generate_tracks.py` 편집 후 실행하면 `static/js/tracks.js`를 다시 굽습니다.

```bash
python tools/generate_tracks.py
```

- **실제 서킷**: `REAL` 딕셔너리에 추가. 서킷 코드는
  [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits)의 `circuits/`
  파일명(`국가코드-연도`) 참고. 항목 형식: `(파일, 이름, 랩, 도로폭, 난이도)`.
- **커스텀 트랙**: `CUSTOM` 딕셔너리에 제어점(`control`, 시계방향)을 추가하면
  Catmull-Rom으로 부드럽게 연결됩니다. 넓은 `width` + 완만한 곡선 = 쉬운 트랙.

조절 포인트:
- 도로 폭 → 각 트랙 `width`
- 트랙 정밀도 → `RESAMPLE_N`(점 수), 전체 크기 → `TARGET_SIZE`
- 화면 배율 → `static/js/game.js`의 `ZOOM` (물리와 독립, 핸들링 영향 없음)

> 참고: 스즈카(jp-1962)처럼 입체 교차로(figure-8)가 있는 서킷은 2D 탑다운에서
> 트랙이 X자로 겹쳐 랩 판정이 깨지므로 제외했습니다.

## 그래픽 / 데이터 / 사운드 출처

- **트랙 데이터**: [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits), **MIT License** (Copyright (c) 2019-2025 Tomislav Bacinger).
  실제 서킷 GPS 좌표를 로컬 픽셀로 투영해 사용.
- **F1 차량 스프라이트**: [OpenGameArt — 2D Formula 1 Cars](https://opengameart.org/content/2d-formula-1-cars) (makecodediy), **GPL 2.0**.
  빨강 1색을 받아 런타임 색상 회전으로 5색 변형. *(GPL은 재배포 시 라이선스 유지·출처표기 필요)*
- **대체 차량 스프라이트**: [Kenney — Racing Pack](https://kenney.nl/assets/racing-pack), **CC0 1.0**.
  `static/assets/cars/`에 동봉(스프라이트 미로드 시 폴백 또는 교체용).
- **엔진음 (주)**: [OpenGameArt — Car Engine Loop 96kHz, 4s](https://opengameart.org/content/car-engine-loop-96khz-4s) (qubodup), **CC-BY 3.0**.
  `static/assets/audio/engine.wav`. RPM 에 따라 재생 속도(피치)를 바꿔 반복 재생.
- **엔진음 (예비)**: [OpenGameArt — Racing Car Engine Sound Loops](https://opengameart.org/content/racing-car-engine-sound-loops) (domasx2), **CC0**.
  `static/assets/audio/`의 `loop_*.wav`. RPM 구간별 크로스페이드 + 피치 변조로 사용.
- **트랙 렌더링**: 코드로 직접 렌더링(외부 의존성 없음).

## 라이선스

게임 코드는 [MIT License](LICENSE). 에셋·데이터는 각 출처의 라이선스를 따릅니다(위 참조).

이 프로젝트는 Formula 1 및 관련 단체와 관계없는 개인 비상업 프로젝트입니다. 서킷 이름은 실제 장소를 설명하기 위해서만 사용합니다.
