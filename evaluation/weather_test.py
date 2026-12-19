from PIL import Image
import numpy as np
from scripts.benchmark import load_shanghai_samples
from backend.app.services.crowd import CrowdRiskEngine

engine = CrowdRiskEngine()
samples = load_shanghai_samples("B", 30)
model = "dm_shb"
assert samples
for veil in (0, 0.65):
    for weather in (False, True):
        errors = []
        times = []
        for path, gt in samples:
            img = Image.open(path).convert("RGB")
            if veil:
                img = Image.blend(
                    img, Image.new("RGB", img.size, (230, 230, 230)), veil
                )
            r = engine.analyze_image(img, model_id=model, weather=weather)
            times.append(r["timing"]["total_ms"])
            errors.append(abs(r["total_count"] - gt) / max(gt, 1))
        print(
            model,
            len(samples),
            "veil",
            veil,
            "boost",
            weather,
            "MAPE",
            round(100 * (np.mean(errors)), 2),
            "median ms",
            round(np.median(times)),
            flush=True,
        )
