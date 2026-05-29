import os
import io
from fastapi import FastAPI, File, UploadFile, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from PIL import Image

# MODEL_TYPE: yolo | ensemble | detr
#   yolo     — одиночная YOLOv8/v10/v11-детекция
#   ensemble — две YOLO-модели + Weighted Boxes Fusion
#   detr     — EVA-X-S + RT-DETR (end-to-end трансформер, без NMS)
MODEL_TYPE  = os.environ.get("MODEL_TYPE", "detr")
MODEL_PATH  = os.environ.get("MODEL_PATH",  "/app/models/eva_rtdetr_s.pt")
MODEL_PATH_2= os.environ.get("MODEL_PATH_2", "/app/models/best.pt")        # для ensemble
CONF_THRESH = float(os.environ.get("CONF_THRESH", "0.10"))
CONF_STEP   = float(os.environ.get("CONF_STEP",   "0.05"))
CONF_FLOOR  = float(os.environ.get("CONF_FLOOR",  "0.02"))
IOU_THRESH  = float(os.environ.get("IOU",         "0.3"))   # только для yolo / ensemble (NMS)
MAX_DET     = int(os.environ.get("MAX_DET",       "20"))
# Gate-классификатор: фронтальная рентгенограмма ОГК или нет (yolov8s-cls, классы not_xray/xray)
GATE_MODEL  = os.environ.get("GATE_MODEL",  "/app/models/xray_gate.pt")
GATE_THRESH = float(os.environ.get("GATE_THRESH", "0.5"))   # порог вероятности класса "xray"
# Веса моделей в ансамбле: "2,1"
WEIGHTS     = [float(x) for x in os.environ.get("ENSEMBLE_WEIGHTS", "2,1").split(",")]

# Единая 14-классовая схема. Классы сопоставляются ПО ИМЕНИ —
# модели с расширенными схемами (Edema/Hernia и т.п.) корректно вливаются в ансамбль.
CLASSES = ["Pneumonia","Pleural Effusion","Cardiomegaly","Atelectasis","Infiltration",
           "Consolidation","Pneumothorax","Nodule","Mass","Fibrosis","Emphysema",
           "Pleural Thickening","Calcification","Fracture"]

app = FastAPI(title="Detector API", version="3.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

models     = []    # список (YOLO, weight) — только для yolo/ensemble режимов
detr_model = None  # EVAXRTDETRv2Inference — только для detr режима
gate       = None  # gate-классификатор (всегда YOLOv8-cls)
DEVICE     = "cpu"
IS_DETR    = False  # True → EVA-X-S + RT-DETR: кастомный inference через evax_inference.py

@app.on_event("startup")
def load_model():
    global models, detr_model, DEVICE, gate, IS_DETR
    try:
        import torch
        IS_DETR = MODEL_TYPE == "detr"

        want = os.environ.get("DETECTOR_DEVICE", "auto")   # auto | cpu | cuda:0
        if want == "auto":
            DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
        else:
            DEVICE = want

        # ---------------------------------------------------------------
        # EVA-X-S + RT-DETR (кастомная архитектура, best.pth)
        # ---------------------------------------------------------------
        if IS_DETR:
            from evax_inference import load_detr_model
            # Пробный прогон на GPU — откат на CPU если карта несовместима
            if DEVICE.startswith("cuda"):
                try:
                    torch.zeros(1, device=DEVICE) + 1
                except Exception as ge:
                    print(f"[detector] GPU недоступен ({ge}); откат на CPU")
                    DEVICE = "cpu"
            detr_model = load_detr_model(MODEL_PATH, DEVICE)
            gpu  = torch.cuda.get_device_name(0) if DEVICE.startswith("cuda") else "CPU"
            print(f"[detector] arch=EVA-X-S+RT-DETR, device={DEVICE} ({gpu})")

        # ---------------------------------------------------------------
        # YOLO / ensemble (ultralytics)
        # ---------------------------------------------------------------
        else:
            from ultralytics import YOLO

            if DEVICE.startswith("cuda"):
                try:
                    torch.zeros(1, device=DEVICE) + 1
                    _ = YOLO(MODEL_PATH).to(DEVICE)(torch.zeros(1,3,64,64), verbose=False)
                except Exception as ge:
                    print(f"[detector] GPU непригоден ({ge}); откат на CPU")
                    DEVICE = "cpu"

            paths = [MODEL_PATH]
            if MODEL_TYPE == "ensemble":
                paths.append(MODEL_PATH_2)

            for i, p in enumerate(paths):
                w = WEIGHTS[i] if i < len(WEIGHTS) else 1.0
                m = YOLO(p)
                if DEVICE.startswith("cuda"):
                    m.to(DEVICE)
                models.append((m, w))
                print(f"[detector] loaded {p} (weight={w}) on {DEVICE}")

            gpu = torch.cuda.get_device_name(0) if DEVICE.startswith("cuda") else "CPU"
            print(f"[detector] mode={MODEL_TYPE}, models={len(models)}, IOU={IOU_THRESH}, device={DEVICE} ({gpu})")

        # ---------------------------------------------------------------
        # Gate-классификатор (флюорография ОГК / не-ФЛГ) — всегда YOLO-cls
        # ---------------------------------------------------------------
        try:
            from ultralytics import YOLO
            if os.path.exists(GATE_MODEL):
                gate = YOLO(GATE_MODEL)
                if DEVICE.startswith("cuda"):
                    gate.to(DEVICE)
                print(f"[detector] gate loaded {GATE_MODEL} on {DEVICE}, names={gate.names}, thresh={GATE_THRESH}")
            else:
                print(f"[detector] gate model not found at {GATE_MODEL} — /gate disabled")
        except Exception as ge:
            gate = None
            print(f"[detector] gate load failed: {ge}")

    except Exception as e:
        print(f"[detector] failed to load model: {e}")

class Detection(BaseModel):
    class_name: str
    confidence: float
    bbox: list[float] | None = None

@app.get("/health")
def health():
    ready = (detr_model is not None) if IS_DETR else bool(models)
    return {
        "status":  "ok" if ready else "no_model",
        "mode":    MODEL_TYPE,
        "arch":    "eva-x-s+rt-detr" if IS_DETR else "yolo",
        "device":  DEVICE,
        "gate":    gate is not None,
        "models":  [MODEL_PATH] + ([MODEL_PATH_2] if MODEL_TYPE == "ensemble" else []),
    }


class GateResult(BaseModel):
    is_xray: bool          # True — фронтальная рентгенограмма ОГК
    confidence: float      # вероятность класса "xray"
    label: str             # "xray" | "not_xray"
    available: bool = True  # загружен ли gate-классификатор


@app.post("/gate", response_model=GateResult)
async def gate_check(file: UploadFile = File(...)):
    """Проверка: является ли снимок фронтальной рентгенограммой ОГК.
    Если gate-модель не загружена — пропускаем (available=false, is_xray=true)."""
    allowed = {"png", "jpg", "jpeg", "dcm", "dicom"}
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in allowed:
        raise HTTPException(status_code=400, detail=f"Формат .{ext} не поддерживается")
    contents = await file.read()
    img = Image.open(io.BytesIO(contents)).convert("RGB")
    if gate is None:
        return GateResult(is_xray=True, confidence=1.0, label="xray", available=False)
    r = gate(img, device=DEVICE, verbose=False)[0]
    names = r.names
    # индекс класса "xray"
    xray_idx = next((i for i, n in names.items() if str(n).lower() == "xray"), None)
    probs = r.probs.data.tolist()
    if xray_idx is not None:
        p_xray = float(probs[xray_idx])
    else:                                  # запасной путь — по top1
        p_xray = float(r.probs.top1conf) if str(names[r.probs.top1]).lower() == "xray" else 0.0
    is_xray = p_xray >= GATE_THRESH
    label = "xray" if is_xray else "not_xray"
    return GateResult(is_xray=is_xray, confidence=round(p_xray, 4), label=label, available=True)


def _iou(a, b):
    xa, ya = max(a[0], b[0]), max(a[1], b[1])
    xb, yb = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, xb - xa) * max(0.0, yb - ya)
    if inter <= 0:
        return 0.0
    ar = (a[2]-a[0])*(a[3]-a[1]); br = (b[2]-b[0])*(b[3]-b[1])
    return inter / (ar + br - inter + 1e-9)


def _wbf(dets):
    """Weighted Boxes Fusion внутри одного класса (используется в ensemble-режиме).
    dets: list of (name, conf, bbox, w).
    Объединяет перекрывающиеся (IoU>IOU_THRESH) рамки во взвешенное среднее."""
    out = []  # каждый кластер: {name, boxes:[(conf,bbox,w)], fused:[x1..], score}
    for name, conf, bbox, w in sorted(dets, key=lambda d: d[1], reverse=True):
        hit = None
        for c in out:
            if c["name"] == name and _iou(bbox, c["fused"]) > IOU_THRESH:
                hit = c; break
        if hit is None:
            out.append({"name": name, "items": [(conf, bbox, w)], "fused": bbox[:]})
        else:
            hit["items"].append((conf, bbox, w))
            tw = sum(cf*ww for cf, _, ww in hit["items"])
            hit["fused"] = [sum(bb[k]*cf*ww for cf, bb, ww in hit["items"]) / tw for k in range(4)]
    # Каноническая WBF-уверенность: Σ(conf·weight)/Σ(всех весов).
    # Совпадение моделей повышает score, одиночный бокс слабой модели — занижает.
    wtotal = sum(w for _, w in models) or 1.0
    res = []
    for c in out:
        score = sum(cf*ww for cf, _, ww in c["items"]) / wtotal
        res.append(Detection(class_name=c["name"], confidence=min(1.0, score), bbox=c["fused"]))
    res.sort(key=lambda d: d.confidence, reverse=True)
    return res[:MAX_DET]


def _run_detr(img: Image.Image, conf: float) -> list[Detection]:
    """Инференс EVA-X-S + RT-DETR через evax_inference.detr_predict."""
    from evax_inference import detr_predict
    raw = detr_predict(detr_model, img, conf, MAX_DET, DEVICE)
    return [Detection(class_name=d["class_name"], confidence=d["confidence"], bbox=d["bbox"])
            for d in raw]


def _run(img: Image.Image, conf: float) -> list[Detection]:
    """Прогон YOLO/ensemble при пороге conf → WBF-слияние → список Detection (норм. bbox)."""
    w_img, h_img = img.size
    raw = []
    for model, weight in models:
        # YOLO / ensemble: классический NMS с iou-порогом
        r = model(img, conf=conf, iou=IOU_THRESH, max_det=MAX_DET, device=DEVICE, verbose=False)[0]
        names = r.names
        for box in r.boxes:
            nm = names[int(box.cls[0])]
            if nm not in CLASSES:          # классы вне 14-классовой схемы — пропускаем
                continue
            c = float(box.conf[0])
            x1, y1, x2, y2 = box.xyxy[0].tolist()
            raw.append((nm, c, [x1/w_img, y1/h_img, x2/w_img, y2/h_img], weight))
    return _wbf(raw)


@app.post("/detect", response_model=list[Detection])
async def detect(file: UploadFile = File(...)):
    allowed = {"png", "jpg", "jpeg", "dcm", "dicom"}
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in allowed:
        raise HTTPException(status_code=400, detail=f"Формат .{ext} не поддерживается")
    if IS_DETR and detr_model is None:
        return []
    if not IS_DETR and not models:
        return []

    contents = await file.read()
    img = Image.open(io.BytesIO(contents)).convert("RGB")

    # Базовый порог, затем адаптивное снижение шагом CONF_STEP до CONF_FLOOR пока пусто.
    conf = CONF_THRESH
    _infer = _run_detr if IS_DETR else _run
    detections = _infer(img, conf)
    while not detections and conf > CONF_FLOOR:
        conf = max(round(conf - CONF_STEP, 4), CONF_FLOOR)
        detections = _infer(img, conf)
        print(f"[detector] empty above, retry at conf={conf}: {len(detections)} found")
    return detections
