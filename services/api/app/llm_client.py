"""
Обёртка над Ollama REST API для генерации текста.
Использует прямой HTTP-вызов вместо LangChain
"""

import json
import os
import urllib.request

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
DEFAULT_MODEL = os.getenv("LLM_MODEL", "qwen3.5:4b")


def generate(system_prompt: str, user_prompt: str, temperature: float = 0.3) -> str:
    payload = json.dumps({
        "model": DEFAULT_MODEL,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "stream": False,
        "think": False,
        "options": {
            "temperature": temperature,
            "num_predict": 2048,
        },
    }).encode()

    req = urllib.request.Request(
        f"{OLLAMA_BASE_URL}/api/chat",
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=300) as r:
        data = json.loads(r.read())
    return data["message"]["content"].strip()


def embed(texts: list[str]) -> list[list[float]]:
    """Получить эмбеддинги через nomic-embed-text."""
    payload = json.dumps({
        "model": "nomic-embed-text",
        "input": texts,
    }).encode()
    req = urllib.request.Request(
        f"{OLLAMA_BASE_URL}/api/embed",
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.loads(r.read())
    return data["embeddings"]


def check_ollama() -> bool:
    try:
        urllib.request.urlopen(f"{OLLAMA_BASE_URL}/api/tags", timeout=3)
        return True
    except Exception:
        return False
