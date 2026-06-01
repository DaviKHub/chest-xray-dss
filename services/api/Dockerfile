FROM python:3.13-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

COPY rag/requirements_rag.txt ./
RUN pip install --no-cache-dir -r requirements_rag.txt

COPY rag/ ./rag/
COPY web/ ./web/

ENV OLLAMA_BASE_URL=http://ollama:11434
ENV LLM_MODEL=qwen2.5:14b
ENV PYTHONUNBUFFERED=1

EXPOSE 10000
CMD ["uvicorn", "rag.api:app", "--host", "0.0.0.0", "--port", "10000"]
