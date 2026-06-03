"""
Конвертация медицинских снимков в PNG для нейросети и отображения.
"""

import io
import numpy as np
from PIL import Image


def dicom_bytes_to_png(data: bytes) -> bytes:
    """Конвертирует DICOM-файл (bytes) в PNG (bytes) без потери диагностической информации."""
    import pydicom

    dcm = pydicom.dcmread(io.BytesIO(data))
    img = dcm.pixel_array.astype(np.float32)

    # Применяем Rescale Slope/Intercept если есть
    slope = float(getattr(dcm, "RescaleSlope", 1))
    intercept = float(getattr(dcm, "RescaleIntercept", 0))
    img = img * slope + intercept

    # Оконная функция из заголовка DICOM (лучше передаёт клинически значимый диапазон)
    wc = getattr(dcm, "WindowCenter", None)
    ww = getattr(dcm, "WindowWidth", None)
    if wc is not None and ww is not None:
        wc = float(wc[0]) if hasattr(wc, "__len__") else float(wc)
        ww = float(ww[0]) if hasattr(ww, "__len__") else float(ww)
        lo, hi = wc - ww / 2, wc + ww / 2
        img = np.clip(img, lo, hi)
        img = (img - lo) / (hi - lo) * 255.0
    else:
        # Fallback: min-max нормализация (та же что при обучении модели)
        mn, mx = img.min(), img.max()
        if mx > mn:
            img = (img - mn) / (mx - mn) * 255.0

    if getattr(dcm, "PhotometricInterpretation", "") == "MONOCHROME1":
        img = 255.0 - img

    pil_img = Image.fromarray(img.astype(np.uint8))
    buf = io.BytesIO()
    pil_img.save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def normalize_image(data: bytes, filename: str) -> bytes:
    """Принимает DICOM или PNG, всегда возвращает PNG bytes."""
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext in ("dcm", "dicom"):
        return dicom_bytes_to_png(data)
    img = Image.open(io.BytesIO(data)).convert("L")  # grayscale
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=False)
    return buf.getvalue()
