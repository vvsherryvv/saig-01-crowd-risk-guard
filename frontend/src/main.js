import { state, $, canvas } from "./core/context.js";
import { loadReviews, submitReview } from "./views/reviews.js";
import {
  renderScenarioTabs,
  selectScenario,
  toggleSequencePlay,
} from "./views/scenarios.js";
import { rows, handleUploadedFiles } from "./services/media.js";
import {
  rerunCurrentImage,
  onThresholdInput,
  syncThresholdInputs,
  triggerRecalculate,
} from "./api/analysis.js";
import {
  renderCanvas,
  setDrawMode,
  onCanvasClick,
  finishDraftZone,
} from "./components/canvas.js";

// --- Initialization ---
async function init() {
  bindEvents();
  await Promise.all([loadStatus(), loadScenarios(), loadReviews()]);
  if (state.scenarios.length > 0) {
    await selectScenario(state.scenarios[0].id, true);
  }
}

async function loadStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    $("devicePill").textContent =
      `⚡ ${data.device.toUpperCase()} · ${data.platform}`;
    if (data.default_thresholds) {
      state.defaultThresholds = data.default_thresholds;
    }
  } catch (e) {
    $("devicePill").textContent = "本地服务未连接";
  }
}

async function loadScenarios() {
  const res = await fetch("/api/scenarios");
  const data = await res.json();
  state.scenarios = data.scenarios || [];
  renderScenarioTabs();
}

// --- Event Bindings ---
function bindEvents() {
  $("uploadBtn").addEventListener("click", () => $("imageUpload").click());
  $("imageUpload").addEventListener("change", (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleUploadedFiles(Array.from(e.target.files));
      e.target.value = "";
    }
  });

  const stage = $("stageWrap");
  stage.addEventListener("dragover", (e) => {
    e.preventDefault();
    stage.classList.add("dragover");
  });
  stage.addEventListener("dragleave", () => stage.classList.remove("dragover"));
  stage.addEventListener("drop", (e) => {
    e.preventDefault();
    stage.classList.remove("dragover");
    const files = Array.from(e.dataTransfer.files || []).filter(
      (f) => f.type.startsWith("image/") || f.type.startsWith("video/"),
    );
    if (files.length > 0) handleUploadedFiles(files);
  });

  $("saveFrames").onclick = () => {
    const csv = ["秒,原图人数,输出人数,耗时ms", ...rows].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv" }),
    );
    a.download = "frames.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("weather").onchange = async () => {
    $("saveFrames").hidden = true;
    state.history = [];
    state.prevPoints = null;
    state.sessionGateTotals = { in: 0, out: 0 };
    await rerunCurrentImage();
  };
  $("modelSelect").addEventListener("change", async (e) => {
    $("saveFrames").hidden = true;
    state.modelId = e.target.value;
    await rerunCurrentImage();
  });

  $("metricModeSelect").addEventListener("change", async (e) => {
    state.metricMode = e.target.value;
    state.thresholds = { ...state.defaultThresholds[state.metricMode] };
    syncThresholdInputs();
    await triggerRecalculate();
  });

  $("resetThBtn").addEventListener("click", async () => {
    state.thresholds = { ...state.defaultThresholds[state.metricMode] };
    syncThresholdInputs();
    await triggerRecalculate();
  });

  ["thBlue", "thYellow", "thOrange", "thRed"].forEach((id) => {
    $(id).addEventListener("input", onThresholdInput);
  });

  [
    "toggleHeatmap",
    "toggleZones",
    "toggleGates",
    "togglePoints",
    "heatmapOpacity",
  ].forEach((id) => {
    $(id).addEventListener("input", renderCanvas);
  });

  $("modeViewBtn").addEventListener("click", () => setDrawMode("view"));
  $("modeZoneBtn").addEventListener("click", () => setDrawMode("zone"));
  $("modeGateBtn").addEventListener("click", () => setDrawMode("gate"));
  $("finishDrawBtn").addEventListener("click", finishDraftZone);
  $("cancelDrawBtn").addEventListener("click", () => setDrawMode("view"));
  $("resetShapesBtn").addEventListener("click", async () => {
    if (state.currentScenario) {
      state.zones = JSON.parse(
        JSON.stringify(state.currentScenario.default_zones || []),
      );
      state.gates = JSON.parse(
        JSON.stringify(state.currentScenario.default_gates || []),
      );
    } else {
      state.zones = [
        {
          id: "z1",
          name: "全画面核心监测区",
          area_m2: 80.0,
          points: [
            [0.06, 0.16],
            [0.94, 0.16],
            [0.94, 0.94],
            [0.06, 0.94],
          ],
        },
      ];
      state.gates = [
        {
          id: "g1",
          name: "主通道出入口线",
          p1: [0.18, 0.65],
          p2: [0.82, 0.65],
          in_side: "up",
        },
      ];
    }
    await triggerRecalculate();
  });

  canvas.addEventListener("click", onCanvasClick);
  canvas.addEventListener("dblclick", () => {
    if (state.drawMode === "zone") finishDraftZone();
  });

  $("playSeqBtn").addEventListener("click", toggleSequencePlay);
  $("gtInput").addEventListener("change", async () => {
    const val = parseInt($("gtInput").value, 10);
    state.groundTruth = Number.isFinite(val) && val > 0 ? val : null;
    await triggerRecalculate();
  });

  document.querySelectorAll(".review-btns button").forEach((btn) => {
    btn.addEventListener("click", () => submitReview(btn.dataset.decision));
  });
}

init();
