import { state, $ } from "../core/context.js";
import { rows } from "../services/media.js";
import { loadHeatmapImage } from "../components/canvas.js";
import { updateUI } from "../views/dashboard.js";

async function rerunCurrentImage() {
  if (state.currentUploadedFile) {
    await runAnalyze({ file: state.currentUploadedFile });
  } else if (state.currentSampleFile) {
    await runAnalyze({ sampleFile: state.currentSampleFile });
  }
}

// --- Backend API Calls ---
async function runAnalyze({
  file = null,
  sampleFile = null,
  tOffsetMin = null,
}) {
  $("loadingOverlay").classList.add("visible");
  try {
    const fd = new FormData();
    if (file) fd.append("file", file);
    if (sampleFile) fd.append("sample_file", sampleFile);
    fd.append("model_id", state.modelId);
    fd.append("weather", String($("weather").value !== "off"));
    fd.append("snow", String($("weather").value === "snow"));
    if (tOffsetMin !== null) fd.append("frame_min", String(tOffsetMin));
    fd.append("metric_mode", state.metricMode);
    fd.append("zones_json", JSON.stringify(state.zones));
    fd.append("gates_json", JSON.stringify(state.gates));
    fd.append("thresholds_json", JSON.stringify(state.thresholds));
    if (state.prevPoints)
      fd.append("prev_points_json", JSON.stringify(state.prevPoints));
    fd.append("history_json", JSON.stringify(state.history));
    if (state.groundTruth) fd.append("ground_truth", String(state.groundTruth));

    const res = await fetch("/api/analyze", { method: "POST", body: fd });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: "分析失败" }));
      throw new Error(err.detail || "分析失败");
    }
    const data = await res.json();
    const compare = $("weather").value !== "off";
    const before = [data.baseline],
      after = [data.total_count];
    const result = compare
      ? `原图 ${before} 人 → 增强 ${after} 人`
      : "清晰图建议关闭增强";
    $("comparison").textContent = result + " · " + data.timing.total_ms + " ms";
    if (file && file.videoTime != null && rows.length === file.videoTime * 2) {
      rows.push(
        [file.videoTime, ...before, ...after, data.timing.total_ms].join(","),
      );
      $("saveFrames").hidden = false;
      $("comparison").textContent += " · " + file.videoTime + " 秒";
    }

    // Update sequence state
    const tVal = tOffsetMin !== null ? tOffsetMin : state.history.length * 2;
    state.history.push({
      t_min: tVal,
      count: data.total_count,
      label: file?.videoTime != null ? file.videoTime + "s" : `T+${tVal}m`,
    });
    if (state.history.length > 20) state.history.shift();

    if (data.gates && data.gates.length > 0) {
      const stepIn = data.gates.reduce((s, g) => s + (g.in_count || 0), 0);
      const stepOut = data.gates.reduce((s, g) => s + (g.out_count || 0), 0);
      state.sessionGateTotals.in += stepIn;
      state.sessionGateTotals.out += stepOut;
    }
    state.prevPoints = data.anonymous_points || null;
    state.analysis = data;

    await loadHeatmapImage(data.heatmap_b64);
    updateUI();
  } catch (err) {
    alert("离线推理出错：" + err.message);
  } finally {
    $("loadingOverlay").classList.remove("visible");
  }
}

let recalcTimer = null;

function onThresholdInput() {
  const b = parseFloat($("thBlue").value);
  const y = parseFloat($("thYellow").value);
  const o = parseFloat($("thOrange").value);
  const r = parseFloat($("thRed").value);
  if (
    [b, y, o, r].some((v) => Number.isNaN(v) || v < 0) ||
    !(b <= y && y <= o && o <= r)
  ) {
    $("thErrorHint").firstElementChild.textContent =
      "⚠️ 阈值须满足：蓝 ≤ 黄 ≤ 橙 ≤ 红";
    $("thErrorHint").firstElementChild.style.color = "#f87171";
    return;
  }
  $("thErrorHint").firstElementChild.textContent =
    "已实时重算各区域四级预警与预测触达时间";
  $("thErrorHint").firstElementChild.style.color = "#6ee7b7";
  state.thresholds = { blue: b, yellow: y, orange: o, red: r };
  clearTimeout(recalcTimer);
  recalcTimer = setTimeout(triggerRecalculate, 60);
}

function syncThresholdInputs() {
  $("thBlue").value = state.thresholds.blue;
  $("thYellow").value = state.thresholds.yellow;
  $("thOrange").value = state.thresholds.orange;
  $("thRed").value = state.thresholds.red;
  const step = state.metricMode === "density" ? "0.1" : "5";
  ["thBlue", "thYellow", "thOrange", "thRed"].forEach(
    (id) => ($(id).step = step),
  );
}

async function triggerRecalculate() {
  if (!state.analysis || !state.analysis.analysis_id) return;
  try {
    const res = await fetch("/api/recalculate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        analysis_id: state.analysis.analysis_id,
        metric_mode: state.metricMode,
        zones: state.zones,
        gates: state.gates,
        thresholds: state.thresholds,
        prev_points: null,
        history: state.history,
        ground_truth: state.groundTruth,
      }),
    });
    if (!res.ok) return;
    const updated = await res.json();
    // Preserve previous cross-frame gate counts & original inference_ms
    updated.gates = updated.gates.map((g, idx) => {
      const old = state.analysis.gates && state.analysis.gates[idx];
      return old && old.mode === "cross_frame"
        ? {
            ...g,
            in_count: old.in_count,
            out_count: old.out_count,
            net_flow: old.net_flow,
            mode: old.mode,
          }
        : g;
    });
    updated.timing = {
      ...state.analysis.timing,
      recalc_ms: updated.timing.recalc_ms,
    };
    state.analysis = updated;
    updateUI();
  } catch (e) {
    console.error(e);
  }
}

export {
  rerunCurrentImage,
  runAnalyze,
  onThresholdInput,
  syncThresholdInputs,
  triggerRecalculate,
};
