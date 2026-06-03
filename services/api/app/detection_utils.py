"""
Вспомогательные функции для обработки детекций:
"""


def bbox_to_location(
    bbox: list[float],
    img_w: float | None = None,
    img_h: float | None = None,
) -> str:
    """
    Переводит bbox в текстовую локализацию по положению НА СНИМКЕ.
    Координаты: [x_min, y_min, x_max, y_max] — нормированные [0–1] или пиксельные.
    img_w/img_h нужны только если координаты пиксельные.
    """
    if len(bbox) != 4:
        return ""

    x1, y1, x2, y2 = bbox
    cx = (x1 + x2) / 2
    cy = (y1 + y2) / 2

    if cx > 1 or cy > 1:
        if img_w and img_h and img_w > 1 and img_h > 1:
            cx /= img_w
            cy /= img_h
        else:
            return ""

    if cx > 0.58:
        side = "правого лёгкого"
    elif cx < 0.42:
        side = "левого лёгкого"
    else:
        side = "прикорневой зоны"

    if cy < 0.35:
        zone = "верхние отделы"
    elif cy > 0.65:
        zone = "нижние отделы"
    else:
        zone = "средние отделы"

    return f"{zone} {side}"


def confidence_to_hedge(confidence: float) -> str:
    """Переводит числовую уверенность в языковой маркер."""
    if confidence >= 0.85:
        return "определяется"
    elif confidence >= 0.70:
        return "выявляется"
    elif confidence >= 0.55:
        return "прослеживается"
    else:
        return "не исключается"


def enrich_detections(
    detections: list[dict],
    img_w: float | None = None,
    img_h: float | None = None,
) -> list[dict]:
    """
    Добавляет к каждой детекции поля:
    - location: текстовая локализация (если есть bbox)
    - hedge: языковой маркер уверенности
    """
    enriched = []
    for d in detections:
        item = dict(d)
        bbox = d.get("bbox")
        item["hedge"] = confidence_to_hedge(d.get("confidence", 0.8))
        item["location"] = (
            bbox_to_location(bbox, img_w, img_h) if bbox and len(bbox) == 4 else ""
        )
        enriched.append(item)
    return enriched
