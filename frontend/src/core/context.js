const state = {
  scenarios: [],
  currentScenario: null,
  currentFrameIdx: 0,
  modelId: "dm_qnrf",
  metricMode: "density",
  thresholds: { blue: 0.3, yellow: 1.0, orange: 2.0, red: 3.0 },
  defaultThresholds: {
    density: { blue: 0.3, yellow: 1.0, orange: 2.0, red: 3.0 },
    count: { blue: 15, yellow: 60, orange: 140, red: 220 },
  },
  zones: [],
  gates: [],
  analysis: null,
  baseImage: null,
  heatmapImage: null,
  prevPoints: null,
  history: [], // [{t_min, count, label}]
  sessionGateTotals: { in: 0, out: 0 },
  drawMode: "view", // "view" | "zone" | "gate"
  draftPoints: [],
  playing: false,
  playTimer: null,
  currentSourceName: "",
  currentSampleFile: null,
  currentUploadedFile: null,
  groundTruth: null,
};

const $ = (id) => document.getElementById(id);

const canvas = $("sceneCanvas");

const ctx = canvas.getContext("2d");

export { state, $, canvas, ctx };
