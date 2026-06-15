"""
Генерирует и уточняет клиническое заключение по результатам детекции.

generate_report()        — одиночная генерация
generate_with_refinement() — generate → Claude critique → refine (если оценка < порога)
"""

import argparse
import json
from rag.detection_utils import enrich_detections
from rag.knowledge_base.pathology_cards import get_cards_for_classes
from rag.retriever import retrieve
from rag.llm_client import generate

SYSTEM_PROMPT = """Ты — опытный рентгенолог, составляющий развёрнутое клиническое заключение.

Тебе предоставлены:
1. Результаты детекции патологий с указанием локализации и степени уверенности.
2. Справочные данные по каждой патологии.
3. Примеры похожих случаев (на английском — только для справки, не копировать).

ЯЗЫК ОТВЕТА: исключительно русский. Даже если справочные примеры на английском — отвечай только на русском.

ТРЕБОВАНИЯ К ОБЪЁМУ И СОДЕРЖАНИЮ:
- ОПИСАНИЕ: 4–6 предложений. Описывай каждую патологию отдельно: локализацию, характер изменений,
  форму, контуры, интенсивность, сопутствующие признаки. Упоминай состояние не изменённых структур
  (сердечная тень, корни лёгких, диафрагма, рёберно-диафрагмальные синусы) если они в норме.
- ЗАКЛЮЧЕНИЕ: 2–3 предложения. Диагностическое резюме со всеми выявленными изменениями.
- РЕКОМЕНДАЦИИ: 3–5 конкретных пунктов: какие специалисты, какие исследования, в какие сроки.

СТРОГИЕ ПРАВИЛА:
- Не упоминай координаты, проценты уверенности и технические термины ML.
- Не копируй английский текст.
- Используй точную медицинскую терминологию.

СТРУКТУРА (соблюдать строго):
ОПИСАНИЕ:
[текст]

ЗАКЛЮЧЕНИЕ:
[текст]

РЕКОМЕНДАЦИИ:
[текст]
"""

REFINE_SYSTEM = """Ты — опытный рентгенолог. Тебе нужно улучшить черновик клинического заключения
на основе замечаний медицинского эксперта.

ЯЗЫК ОТВЕТА: исключительно русский.
СТРОГИЕ ПРАВИЛА:
- Сохрани структуру: ОПИСАНИЕ / ЗАКЛЮЧЕНИЕ / РЕКОМЕНДАЦИИ.
- Устрани конкретные недостатки из замечаний.
- Не упоминай координаты, проценты уверенности, ML-термины.
- Верни только готовое заключение без комментариев."""


def _format_detections(detections: list[dict]) -> str:
    lines = []
    for d in detections:
        name = d.get("class_name", "Unknown")
        hedge = d.get("hedge", "выявляется")
        location = d.get("location", "")
        loc_str = f", {location}" if location else ""
        lines.append(f"- {name}: {hedge}{loc_str}")
    return "\n".join(lines) if lines else "- Патологии не выявлены"


def _format_context(chunks: list[dict]) -> str:
    if not chunks:
        return "Похожих случаев не найдено."
    parts = []
    for i, c in enumerate(chunks[:5], 1):
        parts.append(f"Случай {i}:\n{c['text']}")
    return "\n\n".join(parts)


def generate_report(
    detections: list[dict],
    img_w: float | None = None,
    img_h: float | None = None,
    chunks: list[dict] | None = None,
) -> str:
    detections = enrich_detections(detections, img_w, img_h)
    disease_names = [d["class_name"] for d in detections if d.get("class_name")]

    # Детерминированный контекст: карточки патологий на русском
    cards = get_cards_for_classes(disease_names)
    # Семантический контекст: похожие случаи из Indiana (принимаем извне или ищем сами)
    if chunks is None:
        chunks = retrieve(disease_names, k=3)

    context_parts = []
    if cards:
        context_parts.append("=== Справочник патологий ===\n" + cards)
    if chunks:
        context_parts.append("=== Примеры похожих случаев ===\n" + _format_context(chunks))

    user_prompt = (
        "Обнаруженные патологии:\n"
        f"{_format_detections(detections)}\n\n"
        + ("\n\n".join(context_parts) + "\n\n" if context_parts else "")
        + "Составь клиническое заключение."
    )

    return generate(SYSTEM_PROMPT, user_prompt, temperature=0.3)


def refine_report(detections: list[dict], draft: str, evaluation: dict) -> str:
    """Уточняет черновик на основе замечаний Claude."""
    weaknesses = evaluation.get("weaknesses") or ""
    criteria = evaluation.get("criteria", {})

    # Формируем список конкретных замечаний
    issues = []
    if weaknesses:
        issues.append(f"Общие замечания: {weaknesses}")
    if criteria.get("accuracy", 5) < 4:
        issues.append("Не все выявленные патологии упомянуты или описаны корректно.")
    if criteria.get("completeness", 5) < 4:
        issues.append("Описание находок недостаточно полное.")
    if criteria.get("style", 5) < 4:
        issues.append("Стиль недостаточно профессиональный, терминология неточная.")
    if criteria.get("recommendations", 5) < 4:
        issues.append("Рекомендации неполные или неуместные.")

    if not issues:
        return draft

    user_prompt = (
        f"Обнаруженные патологии:\n{_format_detections(detections)}\n\n"
        f"Черновик заключения:\n{draft}\n\n"
        f"Замечания эксперта:\n" + "\n".join(f"- {i}" for i in issues) + "\n\n"
        "Перепиши заключение, устранив все замечания."
    )

    return generate(REFINE_SYSTEM, user_prompt, temperature=0.2)


def generate_with_refinement(
    detections: list[dict],
    refine_threshold: float = 4.0,
    chunks: list[dict] | None = None,
) -> dict:
    """
    Генерирует отчёт, оценивает через Claude, при необходимости уточняет.

    Returns:
        {
          "report": str,           # финальный текст
          "draft": str,            # первоначальный черновик
          "evaluation": dict,      # оценка Claude
          "refined": bool,         # был ли второй проход
        }
    """
    from rag.report_evaluator import evaluate_report

    draft = generate_report(detections, chunks=chunks)
    evaluation = evaluate_report(detections, draft)

    refined = False
    report = draft

    if evaluation.get("overall", 5.0) < refine_threshold:
        report = refine_report(detections, draft, evaluation)
        refined = True

    return {
        "report": report,
        "draft": draft,
        "evaluation": evaluation,
        "refined": refined,
    }