"""
  GET  /health          — статус сервиса и Ollama
  POST /report          — генерация заключения (+ опциональная оценка)
"""

import os
from dotenv import load_dotenv

load_dotenv()  # ищет .env в CWD или переменные окружения

import base64
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

WEB_DIR = Path(__file__).parent.parent / "web"

from rag.image_utils import normalize_image
from rag.llm_client import check_ollama
from rag.report_evaluator import evaluate_report
from rag.report_generator import generate_report, generate_with_refinement
from rag.retriever import retrieve
from rag.saved_reports import get_report, list_reports, save_report

app = FastAPI(
    title="Lung Pathology Report API",
    description="RAG + LLM генерация рентгенологических заключений",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

if WEB_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(WEB_DIR / "assets")), name="assets")

    @app.get("/")
    def index():
        return FileResponse(str(WEB_DIR / "index.html"))


@app.on_event("startup")
async def warmup():
    """Прогрев модели при старте — первый запрос пользователя будет быстрым."""
    import threading

    def _warm():
        try:
            from rag.llm_client import generate
            generate("You are a assistant.", "Say ok.", temperature=0.0)
        except Exception:
            pass

    threading.Thread(target=_warm, daemon=True).start()


class Detection(BaseModel):
    class_name: str
    confidence: float = Field(ge=0.0, le=1.0)
    bbox: list[float] | None = None


class ReportRequest(BaseModel):
    detections: list[Detection]
    evaluate: bool = False
    refine: bool = False
    img_w: float | None = None  # ширина снимка для локализации bbox
    img_h: float | None = None


class ReportResponse(BaseModel):
    report: str
    retrieved_cases: list[dict]
    evaluation: dict | None = None
    draft: str | None = None   # черновик до уточнения
    refined: bool = False


@app.get("/health")
def health():
    ollama_ok = check_ollama()
    return {
        "status": "ok" if ollama_ok else "degraded",
        "ollama": ollama_ok,
        "llm_model": os.getenv("LLM_MODEL", "qwen3.5:4b"),
    }


@app.post("/upload-image")
async def upload_image(file: UploadFile = File(...)):
    """Принимает DICOM (.dcm/.dicom) или PNG/JPEG, возвращает PNG как base64."""
    allowed = {"dcm", "dicom", "png", "jpg", "jpeg"}
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in allowed:
        raise HTTPException(status_code=400, detail=f"Формат .{ext} не поддерживается")

    data = await file.read()
    try:
        png_bytes = normalize_image(data, file.filename or "image.dcm")
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Ошибка конвертации: {e}")

    return {
        "filename": file.filename,
        "png_base64": base64.b64encode(png_bytes).decode(),
        "size_bytes": len(png_bytes),
    }


@app.post("/report", response_model=ReportResponse)
def report(req: ReportRequest):
    if not req.detections:
        raise HTTPException(status_code=400, detail="detections не может быть пустым")

    detections = [d.model_dump() for d in req.detections]
    disease_names = [d["class_name"] for d in detections]
    retrieved = retrieve(disease_names, k=4)

    if req.refine:
        raise HTTPException(status_code=501, detail="Уточнение через Claude временно отключено")

    try:
        report_text = generate_report(detections, img_w=req.img_w, img_h=req.img_h, chunks=retrieved)
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Ошибка генерации: {e}")

    evaluation = None
    if req.evaluate:
        try:
            evaluation = evaluate_report(detections, report_text)
        except EnvironmentError as e:
            evaluation = {"error": str(e)}
        except Exception as e:
            evaluation = {"error": f"Ошибка оценки: {e}"}

    return ReportResponse(
        report=report_text,
        retrieved_cases=retrieved,
        evaluation=evaluation,
    )


# --- Сохранённые отчёты ---

class SaveReportRequest(BaseModel):
    pathologies: list[str]
    original: str
    edited: str
    image_data: str | None = None  # base64 PNG снимка, опционально


@app.post("/reports/save", status_code=201)
def save_report_endpoint(req: SaveReportRequest):
    if not req.edited.strip():
        raise HTTPException(status_code=400, detail="Отчёт не может быть пустым")
    try:
        report_id = save_report(req.pathologies, req.original, req.edited, req.image_data)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Ошибка сохранения: {e}")
    return {"id": report_id, "message": "Отчёт сохранён и добавлен в базу знаний"}


@app.get("/reports")
def list_reports_endpoint(limit: int = 50):
    return {"reports": list_reports(limit)}


@app.get("/reports/{report_id}")
def get_report_endpoint(report_id: int):
    report = get_report(report_id)
    if not report:
        raise HTTPException(status_code=404, detail="Отчёт не найден")
    return report
