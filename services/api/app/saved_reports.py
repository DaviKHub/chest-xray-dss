"""
SQLite хранилище для отчётов, сохранённых/отредактированных врачом.
Сохранённые отчёты автоматически добавляются в ChromaDB как RAG-контекст.
"""

import json
import sqlite3
from datetime import datetime
from pathlib import Path

from langchain_chroma import Chroma
from langchain_core.documents import Document
from langchain_ollama import OllamaEmbeddings

DB_PATH = Path(__file__).parent / "knowledge_base" / "reports.db"
CHROMA_DIR = Path(__file__).parent / "knowledge_base" / "chroma_db"
COLLECTION = "indiana_reports"
EMBED_MODEL = "nomic-embed-text"


def _get_conn() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("""
        CREATE TABLE IF NOT EXISTS saved_reports (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at  TEXT NOT NULL,
            pathologies TEXT NOT NULL,
            original    TEXT NOT NULL,
            edited      TEXT NOT NULL,
            image_data  TEXT
        )
    """)
    conn.commit()
    # Миграция для существующих БД
    try:
        conn.execute("ALTER TABLE saved_reports ADD COLUMN image_data TEXT")
        conn.commit()
    except sqlite3.OperationalError:
        pass
    return conn


def save_report(pathologies: list[str], original: str, edited: str, image_data: str | None = None) -> int:
    """Сохраняет отчёт в SQLite и добавляет в ChromaDB."""
    conn = _get_conn()
    cur = conn.execute(
        "INSERT INTO saved_reports (created_at, pathologies, original, edited, image_data) VALUES (?,?,?,?,?)",
        (datetime.now().isoformat(), json.dumps(pathologies, ensure_ascii=False), original, edited, image_data),
    )
    report_id = cur.lastrowid
    conn.commit()
    conn.close()

    _index_report(report_id, pathologies, edited)
    return report_id


def list_reports(limit: int = 50) -> list[dict]:
    conn = _get_conn()
    rows = conn.execute(
        "SELECT id, created_at, pathologies, edited FROM saved_reports ORDER BY id DESC LIMIT ?",
        (limit,),
    ).fetchall()
    conn.close()
    return [
        {
            "id": r["id"],
            "created_at": r["created_at"],
            "pathologies": json.loads(r["pathologies"]),
            "preview": r["edited"][:200],
        }
        for r in rows
    ]


def get_report(report_id: int) -> dict | None:
    conn = _get_conn()
    row = conn.execute(
        "SELECT * FROM saved_reports WHERE id = ?", (report_id,)
    ).fetchone()
    conn.close()
    if not row:
        return None
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "pathologies": json.loads(row["pathologies"]),
        "original": row["original"],
        "edited": row["edited"],
        "image_data": row["image_data"],
    }


def _index_report(report_id: int, pathologies: list[str], text: str):
    """Добавляет сохранённый отчёт в ChromaDB для использования в RAG."""
    try:
        embeddings = OllamaEmbeddings(model=EMBED_MODEL)
        db = Chroma(
            persist_directory=str(CHROMA_DIR),
            embedding_function=embeddings,
            collection_name=COLLECTION,
        )
        doc = Document(
            page_content=text,
            metadata={
                "source": "saved",
                "report_id": f"saved_{report_id}",
                "diseases": ", ".join(pathologies),
            },
        )
        db.add_documents([doc])
    except Exception as e:
        print(f"[saved_reports] Ошибка индексации: {e}")
