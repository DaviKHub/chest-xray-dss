"""
EVA-X-S + RT-DETR: standalone inference module.

Не зависит от training/. Архитектура воспроизведена по training/model.py и training/evax.py.
Загружает best.pth (ключ "model" в чекпоинте) и выдаёт детекции в виде списка dict.
"""

import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision.transforms.functional as TF
from PIL import Image


# ---------------------------------------------------------------------------
# Вспомогательные блоки
# ---------------------------------------------------------------------------

def _conv_gn(in_ch: int, out_ch: int, stride: int = 1) -> nn.Sequential:
    return nn.Sequential(
        nn.Conv2d(in_ch, out_ch, 3, stride=stride, padding=1, bias=False),
        nn.GroupNorm(32, out_ch),
        nn.GELU(),
    )


class MLP(nn.Module):
    def __init__(self, in_dim, hidden_dim, out_dim, num_layers):
        super().__init__()
        dims = [in_dim] + [hidden_dim] * (num_layers - 1) + [out_dim]
        self.layers = nn.ModuleList(
            [nn.Linear(dims[i], dims[i + 1]) for i in range(num_layers)]
        )

    def forward(self, x):
        for i, layer in enumerate(self.layers):
            x = F.relu(layer(x)) if i < len(self.layers) - 1 else layer(x)
        return x


# ---------------------------------------------------------------------------
# Backbone: EVA-X-S (eva02_small, patch16, dynamic size) + SFP
# ---------------------------------------------------------------------------

class SimpleFeaturePyramid(nn.Module):
    def __init__(self, channels: int):
        super().__init__()
        self.s3 = nn.Identity()
        self.s4 = _conv_gn(channels, channels, stride=2)
        self.s5 = nn.Sequential(
            _conv_gn(channels, channels, stride=2),
            _conv_gn(channels, channels, stride=2),
        )

    def forward(self, x: torch.Tensor) -> list[torch.Tensor]:
        return [self.s3(x), self.s4(x), self.s5(x)]


class EVAXBackboneInference(nn.Module):
    """
    EVA-X-S backbone для инференса.
    Pretrained ViT-веса НЕ загружаются здесь — они приходят из полного чекпоинта модели.
    """
    def __init__(self, out_channels: int = 256):
        super().__init__()
        import timm
        # eva02_small зарегистрирован с patch=14; переопределяем patch_size=16
        # dynamic_img_size=True — RoPE и pos_embed интерполируются автоматически
        self.vit = timm.create_model(
            "eva02_small_patch14_224",
            pretrained=False,
            patch_size=16,
            dynamic_img_size=True,
        )
        self.proj = nn.Sequential(
            nn.Conv2d(384, out_channels, 1, bias=False),
            nn.GroupNorm(32, out_channels),
        )
        self.sfp = SimpleFeaturePyramid(out_channels)

    def forward(self, x: torch.Tensor) -> list[torch.Tensor]:
        B, _, H, W = x.shape
        gh, gw = H // 16, W // 16
        x = self.vit.forward_features(x)   # [B, gh*gw+1, 384]
        x = x[:, 1:]                        # убираем CLS-токен (позиция 0 в EVA-02/timm)
        x = x.permute(0, 2, 1).reshape(B, 384, gh, gw)
        x = self.proj(x)                    # [B, C, gh, gw]
        return self.sfp(x)                  # [s3, s4, s5]


# ---------------------------------------------------------------------------
# HybridEncoder: AIFI на S5 + CCFM (top-down + bottom-up)
# ---------------------------------------------------------------------------

class AIFI(nn.Module):
    """Attention-based Intra-scale Feature Interaction (RT-DETR encoder)."""
    def __init__(self, d_model, num_heads):
        super().__init__()
        self.attn  = nn.MultiheadAttention(d_model, num_heads, batch_first=True)
        self.norm1 = nn.LayerNorm(d_model)
        self.norm2 = nn.LayerNorm(d_model)
        self.ffn   = nn.Sequential(
            nn.Linear(d_model, d_model * 4), nn.GELU(), nn.Linear(d_model * 4, d_model)
        )

    def forward(self, x):
        x = self.norm1(x + self.attn(x, x, x)[0])
        x = self.norm2(x + self.ffn(x))
        return x


class HybridEncoder(nn.Module):
    def __init__(self, d_model=256, num_heads=8):
        super().__init__()
        self.aifi = AIFI(d_model, num_heads)
        self.td   = nn.ModuleList([_conv_gn(d_model, d_model) for _ in range(2)])
        self.bu   = nn.ModuleList([_conv_gn(d_model, d_model, stride=2) for _ in range(2)])

    def forward(self, features: list[torch.Tensor]) -> torch.Tensor:
        s3, s4, s5 = features

        # AIFI на S5 (самый глубокий масштаб)
        B, C, H, W = s5.shape
        s5 = self.aifi(
            s5.flatten(2).permute(0, 2, 1)
        ).permute(0, 2, 1).reshape(B, C, H, W)

        # top-down (CCFM)
        p4 = self.td[0](s4 + F.interpolate(s5, scale_factor=2.0, mode="nearest"))
        p3 = self.td[1](s3 + F.interpolate(p4, scale_factor=2.0, mode="nearest"))

        # bottom-up (CCFM)
        p4 = p4 + self.bu[0](p3)
        p5 = s5 + self.bu[1](p4)

        # объединяем все масштабы в одну последовательность токенов
        return torch.cat([
            p3.flatten(2).permute(0, 2, 1),
            p4.flatten(2).permute(0, 2, 1),
            p5.flatten(2).permute(0, 2, 1),
        ], dim=1)   # [B, N_total, d_model]


# ---------------------------------------------------------------------------
# Transformer Decoder
# ---------------------------------------------------------------------------

class DecoderLayer(nn.Module):
    def __init__(self, d_model=256, num_heads=8, dropout=0.0):
        super().__init__()
        self.self_attn  = nn.MultiheadAttention(d_model, num_heads, dropout=dropout, batch_first=True)
        self.cross_attn = nn.MultiheadAttention(d_model, num_heads, dropout=dropout, batch_first=True)
        self.ffn = nn.Sequential(
            nn.Linear(d_model, d_model * 4), nn.GELU(),
            nn.Dropout(dropout), nn.Linear(d_model * 4, d_model),
        )
        self.norm1 = nn.LayerNorm(d_model)
        self.norm2 = nn.LayerNorm(d_model)
        self.norm3 = nn.LayerNorm(d_model)

    def forward(self, tgt, memory):
        tgt = self.norm1(tgt + self.self_attn(tgt, tgt, tgt)[0])
        tgt = self.norm2(tgt + self.cross_attn(tgt, memory, memory)[0])
        tgt = self.norm3(tgt + self.ffn(tgt))
        return tgt


# ---------------------------------------------------------------------------
# Полная модель (inference-only: нет aux-выходов, нет backbone pretrain-загрузки)
# ---------------------------------------------------------------------------

class EVAXRTDETRv2Inference(nn.Module):
    def __init__(
        self,
        hidden_dim: int = 256,
        num_queries: int = 300,
        num_decoder_layers: int = 6,
        num_heads: int = 8,
        num_classes: int = 14,
        dropout: float = 0.0,
    ):
        super().__init__()
        C = hidden_dim
        self.backbone       = EVAXBackboneInference(C)
        self.encoder        = HybridEncoder(C, num_heads)
        self.decoder_layers = nn.ModuleList([
            DecoderLayer(C, num_heads, dropout) for _ in range(num_decoder_layers)
        ])
        self.query_embed = nn.Embedding(num_queries, C)
        self.class_head  = nn.Linear(C, num_classes + 1)   # +1 для "нет объекта"
        self.bbox_head   = MLP(C, C, 4, 3)

    def forward(self, x: torch.Tensor) -> dict:
        features = self.backbone(x)
        memory   = self.encoder(features)
        B        = x.shape[0]
        tgt      = self.query_embed.weight.unsqueeze(0).expand(B, -1, -1)
        for layer in self.decoder_layers:
            tgt = layer(tgt, memory)
        return {
            "logits": self.class_head(tgt),           # [B, Q, num_classes+1]
            "boxes":  self.bbox_head(tgt).sigmoid(),  # [B, Q, 4] cxcywh нормализованные
        }


# ---------------------------------------------------------------------------
# Загрузка чекпоинта
# ---------------------------------------------------------------------------

def load_detr_model(ckpt_path: str, device: str) -> EVAXRTDETRv2Inference:
    """
    Загружает best.pth в EVAXRTDETRv2Inference и переводит в eval-режим.
    Чекпоинт должен иметь ключ "model" (формат training/train.py).
    """
    model = EVAXRTDETRv2Inference()
    ckpt  = torch.load(ckpt_path, map_location=device, weights_only=False)
    sd    = ckpt["model"] if isinstance(ckpt, dict) and "model" in ckpt else ckpt
    model.load_state_dict(sd)
    model.to(device)
    model.eval()
    print(f"[evax] loaded {ckpt_path} on {device}"
          + (f", epoch={ckpt['epoch']}" if "epoch" in ckpt else ""))
    return model


# ---------------------------------------------------------------------------
# Препроцессинг и инференс
# ---------------------------------------------------------------------------

_IMAGENET_MEAN = [0.485, 0.456, 0.406]
_IMAGENET_STD  = [0.229, 0.224, 0.225]
_INF_SIZE      = 640   # соответствует eval_detr.py IMG_SIZE

CLASSES = [
    "Pneumonia", "Pleural Effusion", "Cardiomegaly", "Atelectasis", "Infiltration",
    "Consolidation", "Pneumothorax", "Nodule", "Mass", "Fibrosis", "Emphysema",
    "Pleural Thickening", "Calcification", "Fracture",
]


def _preprocess(img: Image.Image, device: str) -> torch.Tensor:
    """PIL RGB → [1, 3, _INF_SIZE, _INF_SIZE] float32, нормализован ImageNet."""
    img = img.resize((_INF_SIZE, _INF_SIZE), Image.BILINEAR)
    t   = TF.to_tensor(img)
    t   = TF.normalize(t, _IMAGENET_MEAN, _IMAGENET_STD)
    return t.unsqueeze(0).to(device)


def detr_predict(
    model: EVAXRTDETRv2Inference,
    img: Image.Image,
    conf: float,
    max_det: int,
    device: str,
) -> list[dict]:
    """
    Инференс одного снимка.

    Возвращает список dict:
        {"class_name": str, "confidence": float, "bbox": [x1,y1,x2,y2]}
    где bbox — нормализованные координаты (0..1) в формате xyxy.

    Постпроцессинг: softmax → исключаем no-object (последний класс) →
    фильтруем по порогу → cxcywh→xyxy → топ-N по уверенности.
    NMS не нужен: RT-DETR подавляет дубли через self-attention декодера.
    """
    x = _preprocess(img, device)

    with torch.no_grad():
        out = model(x)

    probs        = out["logits"][0].softmax(-1)    # [Q, num_classes+1]
    scores, lbls = probs[:, :-1].max(-1)           # исключаем no-object (последний столбец)

    mask   = scores > conf
    scores = scores[mask].cpu()
    lbls   = lbls[mask].cpu()
    boxes  = out["boxes"][0][mask].cpu()           # [K, 4] cxcywh нормализованные

    if len(scores) == 0:
        return []

    # cxcywh → xyxy (нормализованные, clamp для выхода за границы)
    cx, cy, w, h = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    x1 = (cx - w / 2).clamp(0.0, 1.0)
    y1 = (cy - h / 2).clamp(0.0, 1.0)
    x2 = (cx + w / 2).clamp(0.0, 1.0)
    y2 = (cy + h / 2).clamp(0.0, 1.0)

    results = [
        {
            "class_name": CLASSES[lbls[i].item()],
            "confidence": round(scores[i].item(), 4),
            "bbox":       [x1[i].item(), y1[i].item(), x2[i].item(), y2[i].item()],
        }
        for i in range(len(scores))
    ]
    results.sort(key=lambda d: d["confidence"], reverse=True)
    return results[:max_det]
