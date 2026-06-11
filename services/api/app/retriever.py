"""
RAG retriever: принимает список патологий, возвращает похожие случаи из Indiana.
"""

import os
from pathlib import Path
from langchain_ollama import OllamaEmbeddings
from langchain_chroma import Chroma

CHROMA_DIR = Path(__file__).parent / "knowledge_base" / "chroma_db"
EMBED_MODEL = "nomic-embed-text"
COLLECTION = "indiana_reports"
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")

_db: Chroma | None = None


def _get_db() -> Chroma:
    global _db
    if _db is None:
        if not CHROMA_DIR.exists():
            raise RuntimeError(
                "ChromaDB индекс не найден. Запусти сначала:\n"
                "  python rag/build_index.py"
            )
        embeddings = OllamaEmbeddings(model=EMBED_MODEL, base_url=OLLAMA_BASE_URL)
        _db = Chroma(
            persist_directory=str(CHROMA_DIR),
            embedding_function=embeddings,
            collection_name=COLLECTION,
        )
    return _db


def retrieve(disease_names: list[str], k: int = 4) -> list[dict]:
    """
    Находит k разнообразных случаев через MMR (Maximal Marginal Relevance).
    Дедуплицирует по тексту — гарантирует уникальность результатов.
    """
    if not disease_names:
        return []

    query = "Chest X-ray findings: " + ", ".join(disease_names)
    db = _get_db()

    # MMR: fetch_k кандидатов, из них выбираем k наиболее разнообразных
    docs = db.max_marginal_relevance_search(query, k=k, fetch_k=k * 6, lambda_mult=0.6)

    seen_texts: set[str] = set()
    chunks = []
    for doc in docs:
        text = doc.page_content.strip()
        # Дедупликация по первым 80 символам
        key = text[:80]
        if key in seen_texts:
            continue
        seen_texts.add(key)
        chunks.append({
            "text": text,
            "source": doc.metadata.get("source", ""),
            "report_id": doc.metadata.get("report_id", ""),
            "diseases": doc.metadata.get("diseases", ""),
            "score": 0.0,
        })

    return chunks[:k]
