from fastapi import APIRouter, Request, Response, status
from sqlalchemy import text

from .. import __version__

router = APIRouter()


@router.get("/api/health")
async def health(request: Request, response: Response) -> dict[str, str]:
    try:
        async with request.app.state.db.read() as session:
            await session.execute(text("SELECT 1"))
        db_status = "ok"
    except Exception:
        db_status = "error"
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    overall = "ok" if db_status == "ok" else "degraded"
    return {"status": overall, "db": db_status, "version": __version__}
