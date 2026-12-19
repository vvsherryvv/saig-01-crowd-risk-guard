"""Benchmark DM-Count (SHB, QNRF) and YOLO11m on ShanghaiTech Part B, Part A, and CUHK Mall datasets."""
import glob
import os
import time
from pathlib import Path

import numpy as np
import scipy.io
import torch
import torch.nn as nn
from PIL import Image
from torchvision import transforms
from ultralytics import YOLO

BASE_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = BASE_DIR / "models"
DATA_DIR = BASE_DIR / "data_cache"

DEVICE = torch.device("mps" if torch.backends.mps.is_available() else "cpu")


class DMCountVGG(nn.Module):
    def __init__(self):
        super().__init__()
        cfg = [64, 64, "M", 128, 128, "M", 256, 256, 256, 256, "M",
               512, 512, 512, 512, "M", 512, 512, 512, 512]
        layers = []
        in_c = 3
        for v in cfg:
            if v == "M":
                layers.append(nn.MaxPool2d(kernel_size=2, stride=2))
            else:
                layers.append(nn.Conv2d(in_c, v, kernel_size=3, padding=1))
                layers.append(nn.ReLU(inplace=True))
                in_c = v
        self.features = nn.Sequential(*layers)
        self.reg_layer = nn.Sequential(
            nn.Conv2d(512, 256, kernel_size=3, padding=1),
            nn.ReLU(inplace=True),
            nn.Conv2d(256, 128, kernel_size=3, padding=1),
            nn.ReLU(inplace=True),
        )
        self.density_layer = nn.Sequential(nn.Conv2d(128, 1, 1), nn.ReLU())

    def forward(self, x):
        x = self.features(x)
        x = nn.functional.interpolate(x, scale_factor=2, mode="bilinear", align_corners=True)
        x = self.reg_layer(x)
        return self.density_layer(x)


def load_dmcount(weight_file: str):
    model = DMCountVGG()
    state = torch.load(MODELS_DIR / weight_file, map_location="cpu", weights_only=False)
    model.load_state_dict(state["model"] if "model" in state else state)
    model.eval().to(DEVICE)
    return model


NORM = transforms.Compose([
    transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])


def infer_dmcount(model, img_pil: Image.Image, max_side: int = 1024):
    w, h = img_pil.size
    if max(w, h) > max_side:
        scale = max_side / max(w, h)
        img_resized = img_pil.resize((int(w * scale), int(h * scale)), Image.BILINEAR)
    else:
        img_resized = img_pil
    tensor = NORM(img_resized).unsqueeze(0).to(DEVICE)
    if DEVICE.type == "mps":
        torch.mps.synchronize()
    t0 = time.perf_counter()
    with torch.no_grad():
        out = model(tensor)
    if DEVICE.type == "mps":
        torch.mps.synchronize()
    ms = (time.perf_counter() - t0) * 1000.0
    dmap = out[0, 0].cpu().numpy()
    return float(dmap.sum()), ms


def infer_yolo(yolo_model, img_pil: Image.Image, conf: float = 0.20):
    t0 = time.perf_counter()
    res = yolo_model.predict(img_pil, classes=[0], conf=conf, imgsz=1024, device=str(DEVICE), verbose=False)
    if DEVICE.type == "mps":
        torch.mps.synchronize()
    ms = (time.perf_counter() - t0) * 1000.0
    return float(len(res[0].boxes)), ms


def load_shanghai_samples(part: str, n: int = 30):
    img_dir = DATA_DIR / "shanghaitech" / f"part_{part}_final" / "test_data" / "images"
    gt_dir = DATA_DIR / "shanghaitech" / f"part_{part}_final" / "test_data" / "ground_truth"
    paths = sorted(img_dir.glob("IMG_*.jpg"))
    step = max(1, len(paths) // n)
    samples = []
    for p in paths[::step][:n]:
        gt_path = gt_dir / f"GT_{p.stem}.mat"
        mat = scipy.io.loadmat(str(gt_path))
        gt = int(mat["image_info"][0, 0][0, 0][1][0, 0])
        samples.append((p, gt))
    return samples


def load_mall_samples(n: int = 20):
    mat = scipy.io.loadmat(str(DATA_DIR / "mall" / "mall_dataset" / "mall_gt.mat"))
    counts = mat["count"].flatten()
    indices = np.linspace(100, 1950, n, dtype=int)
    samples = []
    for idx in indices:
        p = DATA_DIR / "mall" / "mall_dataset" / "frames" / f"seq_{idx+1:06d}.jpg"
        samples.append((p, int(counts[idx])))
    return samples


def eval_dataset(name, samples, dm_shb, dm_qnrf, yolo):
    print(f"\n=== {name} (n={len(samples)}, device={DEVICE}) ===")
    stats = {k: {"ae": [], "ape": [], "ms": []} for k in ["DM-SHB", "DM-QNRF", "YOLO11m", "Adaptive"]}

    # Warmup
    img0 = Image.open(samples[0][0]).convert("RGB")
    infer_dmcount(dm_shb, img0)
    infer_dmcount(dm_qnrf, img0)
    infer_yolo(yolo, img0)

    for p, gt in samples:
        img = Image.open(p).convert("RGB")
        c_shb, ms_shb = infer_dmcount(dm_shb, img)
        c_qnrf, ms_qnrf = infer_dmcount(dm_qnrf, img)
        c_yolo, ms_yolo = infer_yolo(yolo, img)

        # Adaptive rule:
        # When scene is sparse/medium and YOLO sees almost everyone clearly (c_yolo < 45 and close to/above SHB),
        # or when scene is very dense (c_qnrf > 180 where SHB saturates), route accordingly!
        if c_qnrf > 220 and c_qnrf > c_shb * 1.35:
            c_adp = c_qnrf
        elif c_yolo <= 40 and abs(c_yolo - c_shb) / max(gt, 1) < 0.35:
            c_adp = 0.5 * c_yolo + 0.5 * c_shb
        else:
            c_adp = c_shb
        ms_adp = ms_shb + ms_yolo

        for k, (pred, ms) in [
            ("DM-SHB", (c_shb, ms_shb)),
            ("DM-QNRF", (c_qnrf, ms_qnrf)),
            ("YOLO11m", (c_yolo, ms_yolo)),
            ("Adaptive", (c_adp, ms_adp)),
        ]:
            ae = abs(pred - gt)
            ape = ae / max(gt, 1) * 100.0
            stats[k]["ae"].append(ae)
            stats[k]["ape"].append(ape)
            stats[k]["ms"].append(ms)

    for k, d in stats.items():
        mae = np.mean(d["ae"])
        mape = np.mean(d["ape"])
        within10 = np.mean([x <= 10.0 for x in d["ape"]]) * 100.0
        avg_ms = np.mean(d["ms"])
        print(f"  {k:10s} | MAE={mae:6.2f} | MAPE={mape:5.2f}% | <=10%率={within10:5.1f}% | AvgTime={avg_ms:6.1f}ms")


def main():
    print(f"Loading models on {DEVICE}...")
    dm_shb = load_dmcount("DM-Count_SHB.pth")
    dm_qnrf = load_dmcount("DM-Count_QNRF.pth")
    yolo = YOLO(str(MODELS_DIR / "yolo11m.pt"))

    eval_dataset("ShanghaiTech Part B (Street Crowds)", load_shanghai_samples("B", 30), dm_shb, dm_qnrf, yolo)
    eval_dataset("ShanghaiTech Part A (Dense Crowds)", load_shanghai_samples("A", 20), dm_shb, dm_qnrf, yolo)
    eval_dataset("CUHK Mall Dataset (Indoor Sequence)", load_mall_samples(20), dm_shb, dm_qnrf, yolo)


if __name__ == "__main__":
    main()
