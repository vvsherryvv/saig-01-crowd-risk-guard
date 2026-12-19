import { state, $ } from "../core/context.js";
import { runAnalyze } from "../api/analysis.js";
import { loadImageToCanvas } from "../components/canvas.js";

// --- Scenario & Sequence ---
function renderScenarioTabs() {
  const wrap = $("scenarioTabs");
  wrap.innerHTML = "";
  state.scenarios.forEach((sc) => {
    const btn = document.createElement("button");
    btn.className =
      "btn sm" +
      (state.currentScenario && state.currentScenario.id === sc.id
        ? " active"
        : "");
    btn.textContent = sc.name;
    btn.addEventListener("click", () => selectScenario(sc.id, true));
    wrap.appendChild(btn);
  });
}

async function selectScenario(scenarioId, resetHistory = true) {
  stopSequencePlay();
  const sc = state.scenarios.find((s) => s.id === scenarioId);
  if (!sc) return;
  $("weather").value =
    sc.id === "snow" ? "snow" : sc.id === "weather" ? "rain" : "off";
  $("saveFrames").hidden = true;
  state.currentScenario = sc;
  state.currentFrameIdx = 0;
  state.zones = JSON.parse(JSON.stringify(sc.default_zones || []));
  state.gates = JSON.parse(JSON.stringify(sc.default_gates || []));
  if (sc.recommended_model) {
    state.modelId = sc.recommended_model;
    $("modelSelect").value = sc.recommended_model;
  }
  if (resetHistory) {
    state.history = [];
    state.prevPoints = null;
    state.sessionGateTotals = { in: 0, out: 0 };
  }
  $("datasetLicenseLabel").textContent = sc.dataset
    ? `· 来源：${sc.dataset}`
    : "";
  renderScenarioTabs();
  renderFrameStrip();
  if (sc.frames && sc.frames.length > 0) {
    await loadScenarioFrame(0, false);
  }
}

function renderFrameStrip() {
  const strip = $("frameStrip");
  strip.innerHTML = "";
  if (!state.currentScenario) return;
  state.currentScenario.frames.forEach((fr, idx) => {
    const el = document.createElement("button");
    el.className =
      "frame-chip" + (idx === state.currentFrameIdx ? " active" : "");
    el.textContent = fr.title;
    const note = document.createElement("small");
    note.textContent =
      fr.ground_truth == null
        ? "仅供演练，请人工复核"
        : `标注人数 ${fr.ground_truth} 人`;
    el.appendChild(note);
    el.addEventListener("click", () => {
      stopSequencePlay();
      loadScenarioFrame(idx, false);
    });
    strip.appendChild(el);
  });
}

async function loadScenarioFrame(idx, keepSequenceContext = false) {
  const sc = state.currentScenario;
  if (!sc || !sc.frames[idx]) return;
  state.currentFrameIdx = idx;
  const fr = sc.frames[idx];
  state.currentSampleFile = fr.file;
  state.currentUploadedFile = null;
  state.currentSourceName = fr.title;
  state.groundTruth = fr.ground_truth || null;
  $("gtInput").value = fr.ground_truth || "";

  if (!keepSequenceContext) {
    // Single-frame inspection: keep trend clean instead of mixing unrelated frames
    state.history = [];
    state.prevPoints = null;
    state.sessionGateTotals = { in: 0, out: 0 };
  }

  renderFrameStrip();
  await loadImageToCanvas(`/samples/${fr.file}`);
  await runAnalyze({
    sampleFile: fr.file,
    tOffsetMin: fr.timestamp_offset_min,
  });
}

function toggleSequencePlay() {
  if (state.playing) {
    stopSequencePlay();
    return;
  }
  if (!state.currentScenario || !state.currentScenario.frames.length) return;
  state.playing = true;
  state.history = [];
  state.prevPoints = null;
  state.sessionGateTotals = { in: 0, out: 0 };
  $("playSeqBtn").textContent = "⏹ 停止演练";
  $("playSeqBtn").classList.add("danger");

  let idx = 0;
  const step = async () => {
    if (!state.playing) return;
    await loadScenarioFrame(idx, true);
    idx += 1;
    if (idx < state.currentScenario.frames.length && state.playing) {
      state.playTimer = setTimeout(step, 950);
    } else {
      stopSequencePlay();
    }
  };
  step();
}

function stopSequencePlay() {
  state.playing = false;
  if (state.playTimer) {
    clearTimeout(state.playTimer);
    state.playTimer = null;
  }
  $("playSeqBtn").textContent = "▶ 自动演示人流变化";
  $("playSeqBtn").classList.remove("danger");
}

export {
  renderScenarioTabs,
  selectScenario,
  toggleSequencePlay,
  stopSequencePlay,
};
