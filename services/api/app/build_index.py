"""
Парсит Indiana CSV-отчёты и строит ChromaDB индекс
с эмбеддингами через nomic-embed-text (Ollama).
"""

import argparse
import csv
import re
import shutil
from pathlib import Path

from langchain_chroma import Chroma
from langchain_core.documents import Document
from langchain_ollama import OllamaEmbeddings

RAW_DIR = Path(__file__).parent / "knowledge_base" / "raw" / "indiana"
CHROMA_DIR = Path(__file__).parent / "knowledge_base" / "chroma_db"
EMBED_MODEL = "nomic-embed-text"
COLLECTION = "indiana_reports"

REPORTS_CSV = "indiana_reports.csv"


def clean_text(text: str) -> str:
    text = re.sub(r"\s{2,}", " ", text.strip())
    return text


def load_all_chunks() -> list[Document]:
    reports_path = RAW_DIR / REPORTS_CSV
    if not reports_path.exists():
        raise FileNotFoundError(
            f"Файл не найден: {reports_path}\n"
            "Запусти: python -m kaggle datasets download raddar/chest-xrays-indiana-university "
            "--file indiana_reports.csv --path rag/knowledge_base/raw/indiana/"
        )

    documents = []
    with open(reports_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            uid = row.get("uid", "").strip()
            findings = clean_text(row.get("findings", ""))
            impression = clean_text(row.get("impression", ""))
            problems = clean_text(row.get("Problems", ""))

            parts = []
            if findings:
                parts.append(f"Findings: {findings}")
            if impression:
                parts.append(f"Impression: {impression}")
            if not parts:
                continue

            text = "\n".join(parts)
            if len(text) < 30:
                continue

            documents.append(
                Document(
                    page_content=text,
                    metadata={
                        "source": "indiana",
                        "report_id": uid,
                        "diseases": problems,
                    },
                )
            )

    print(f"Загружено {len(documents)} отчётов из {REPORTS_CSV}")
    return documents


def build(reset: bool = False):
    if reset and CHROMA_DIR.exists():
        shutil.rmtree(CHROMA_DIR)
        print("Старый индекс удалён.")

    documents = load_all_chunks()

    print(f"Создаю эмбеддинги через {EMBED_MODEL} (Ollama)...")
    embeddings = OllamaEmbeddings(model=EMBED_MODEL)

    batch_size = 100
    db = None
    for i in range(0, len(documents), batch_size):
        batch = documents[i : i + batch_size]
        if db is None:
            db = Chroma.from_documents(
                batch,
                embeddings,
                persist_directory=str(CHROMA_DIR),
                collection_name=COLLECTION,
            )
        else:
            db.add_documents(batch)
        print(f"  [{i + len(batch)}/{len(documents)}]", end="\r")

    print(f"\nИндекс сохранён в {CHROMA_DIR}")
    print(f"Всего документов в ChromaDB: {db._collection.count()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--reset", action="store_true", help="Удалить и пересоздать индекс")
    args = parser.parse_args()
    build(reset=args.reset)
