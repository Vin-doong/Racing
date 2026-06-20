"""FastAPI + WebSocket server for LAN Top-Down Racing.

솔로 플레이는 서버 없이 브라우저만으로 동작하지만, 같은 서버가
LAN 멀티(실시간 위치 릴레이)까지 담당합니다.

Run:
    pip install -r requirements.txt
    python -m server.main

Then open http://<host-ip>:8000 in a browser.
"""
from __future__ import annotations

import asyncio
import json
import random
import socket
import string
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"

app = FastAPI(title="LAN Racing")


class Hub:
    """룸별 WebSocket 연결을 추적하고 위치 패킷을 다른 피어에게 릴레이한다.
    각 룸의 첫 입장자를 '방장'으로 지정하고, 대기실 멤버 목록을 동기화한다."""

    def __init__(self) -> None:
        # room_id -> {pid -> WebSocket}
        self.rooms: dict[str, dict[str, WebSocket]] = {}
        # room_id -> {pid -> last known meta (name/color)}
        self.meta: dict[str, dict[str, dict]] = {}
        # room_id -> host pid (첫 입장자, 떠나면 다음 사람으로 승계)
        self.host: dict[str, str] = {}
        # /api/new_room 으로 예약됐지만 아직 아무도 접속 안 한 방 코드
        self.reserved: set[str] = set()
        self.lock = asyncio.Lock()

    def new_room_id(self) -> str:
        """충돌하지 않는 짧은 방 코드 생성(헷갈리는 글자 제외)."""
        alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        while True:
            code = "".join(random.choice(alphabet) for _ in range(5))
            if code not in self.rooms and code not in self.reserved:
                self.reserved.add(code)
                return code

    async def add(self, room_id: str, pid: str, ws: WebSocket) -> bool:
        """추가 후 이 사람이 방장인지 반환."""
        async with self.lock:
            room = self.rooms.setdefault(room_id, {})
            room[pid] = ws
            self.meta.setdefault(room_id, {})[pid] = {"name": "Racer", "color": "#e74c3c"}
            self.reserved.discard(room_id)
            if room_id not in self.host:
                self.host[room_id] = pid
            return self.host[room_id] == pid

    async def remove(self, room_id: str, pid: str) -> None:
        async with self.lock:
            self.rooms.get(room_id, {}).pop(pid, None)
            self.meta.get(room_id, {}).pop(pid, None)
            empty = not self.rooms.get(room_id)
            if empty:
                self.rooms.pop(room_id, None)
                self.meta.pop(room_id, None)
                self.host.pop(room_id, None)
            elif self.host.get(room_id) == pid:
                # 방장이 떠나면 남은 사람 중 첫 명에게 승계
                self.host[room_id] = next(iter(self.rooms[room_id]))
        # 남은 사람들에게 떠났음을 알림 + 갱신된 대기실 목록
        await self.relay(room_id, pid, {"type": "leave", "pid": pid})
        await self.broadcast_lobby(room_id)

    async def relay(self, room_id: str, sender_pid: str, payload: dict) -> None:
        """sender 를 제외한 같은 룸의 모든 피어에게 전송."""
        async with self.lock:
            peers = list(self.rooms.get(room_id, {}).items())
        data = json.dumps(payload)
        for pid, ws in peers:
            if pid == sender_pid:
                continue
            try:
                await ws.send_text(data)
            except Exception:
                pass

    async def broadcast_all(self, room_id: str, payload: dict) -> None:
        """sender 포함 같은 룸 전원에게 전송(동기화 시작 등)."""
        async with self.lock:
            peers = list(self.rooms.get(room_id, {}).values())
        data = json.dumps(payload)
        for ws in peers:
            try:
                await ws.send_text(data)
            except Exception:
                pass

    async def broadcast_lobby(self, room_id: str) -> None:
        """대기실 멤버 목록(이름/색/방장)을 전원에게 전송."""
        async with self.lock:
            order = list(self.rooms.get(room_id, {}).keys())
            meta = dict(self.meta.get(room_id, {}))
            host = self.host.get(room_id)
        members = [
            {"pid": p, "name": meta.get(p, {}).get("name", "Racer"),
             "color": meta.get(p, {}).get("color", "#888"),
             "host": p == host}
            for p in order
        ]
        await self.broadcast_all(room_id, {"type": "lobby", "members": members, "host": host})

    def is_host(self, room_id: str, pid: str) -> bool:
        return self.host.get(room_id) == pid


hub = Hub()


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/new_room")
async def new_room() -> JSONResponse:
    """방장이 호출 — 충돌 없는 새 방 코드를 발급."""
    return JSONResponse({"room_id": hub.new_room_id()})


@app.get("/api/host_info")
async def host_info() -> JSONResponse:
    """호스트가 공유할 LAN IP (best-effort)."""
    ip = "127.0.0.1"
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.1)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
    except OSError:
        try:
            ip = socket.gethostbyname(socket.gethostname())
        except OSError:
            pass
    return JSONResponse({"lan_ip": ip})


# 정적 파일은 마지막에 마운트 (/, /api/* 가 가려지지 않도록)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.websocket("/ws/{room_id}")
async def ws_endpoint(ws: WebSocket, room_id: str) -> None:
    await ws.accept()
    pid = uuid.uuid4().hex[:8]
    is_host = await hub.add(room_id, pid, ws)
    await ws.send_text(json.dumps(
        {"type": "joined", "pid": pid, "room_id": room_id, "host": is_host}))
    await hub.broadcast_lobby(room_id)
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            mtype = msg.get("type")
            if mtype == "pos":
                # 위치/상태 패킷을 그대로 다른 피어에게 릴레이 (서버는 권위 없음)
                msg["pid"] = pid
                await hub.relay(room_id, pid, msg)
            elif mtype == "hello":
                # 이름/색상 등록 후 대기실 목록 갱신
                async with hub.lock:
                    hub.meta.setdefault(room_id, {})[pid] = {
                        "name": str(msg.get("name", "Racer"))[:20],
                        "color": msg.get("color", "#e74c3c"),
                    }
                await hub.broadcast_lobby(room_id)
            elif mtype == "start":
                # 방장만 시작 가능. 트랙/랩/난이도를 전원에게 동기화 전파.
                if hub.is_host(room_id, pid):
                    await hub.broadcast_all(room_id, {
                        "type": "start",
                        "track": msg.get("track"),
                        "laps": msg.get("laps"),
                        "difficulty": msg.get("difficulty"),
                    })
    except WebSocketDisconnect:
        pass
    finally:
        await hub.remove(room_id, pid)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server.main:app", host="0.0.0.0", port=8000, reload=False)
