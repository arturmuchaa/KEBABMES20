"""Na żywo: GET /api/live/zmiany — strumień SSE z nazwami tematów zmian (spec 2026-11-29)."""
from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from app.services.live_service import hub, strumien

router = APIRouter(prefix="/api/live", tags=["live"])


@router.get("/zmiany")
async def zmiany(request: Request):
    q = hub.subscribe()

    async def gen():
        try:
            async for c in strumien(q, request.is_disconnected):
                yield c
        finally:
            hub.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive",
    })
