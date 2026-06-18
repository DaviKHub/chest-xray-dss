"""Добавляет отчёты из JSON в коллекцию indiana_reports (source=synthetic)."""
import os, json, sys
from langchain_chroma import Chroma
from langchain_ollama import OllamaEmbeddings

path=sys.argv[1]
prefix=sys.argv[2] if len(sys.argv)>2 else "claude"
data=json.load(open(path))
emb=OllamaEmbeddings(model="nomic-embed-text", base_url=os.getenv("OLLAMA_BASE_URL","http://ollama:11434"))
db=Chroma(persist_directory="/app/rag/knowledge_base/chroma_db",
          collection_name="indiana_reports", embedding_function=emb)
before=db._collection.count(); print("до:", before)
texts=[d["text"] for d in data]
metas=[{"source":"synthetic","report_id":f"{prefix}_{i}","diseases":d.get("diseases","")} for i,d in enumerate(data)]
ids=[f"{prefix}_{i}" for i in range(len(data))]
db.add_texts(texts, metadatas=metas, ids=ids)
print("после:", db._collection.count(), "(+%d)"%(db._collection.count()-before))
