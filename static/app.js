(() => {
  "use strict";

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
      $("devicePill").textContent = `⚡ ${data.device.toUpperCase()} · ${data.platform}`;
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

  async function loadReviews() {
    try {
      const res = await fetch("/api/reviews");
      const data = await res.json();
      renderReviews(data.items || []);
    } catch (e) {
      console.error(e);
    }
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
        (f) => f.type.startsWith("image/") || f.type.startsWith("video/")
      );
      if (files.length > 0) handleUploadedFiles(files);
    });

    $("saveFrames").onclick = () => {
      const csv = ["秒,原图人数,输出人数,耗时ms", ...rows].join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob(["\uFEFF", csv], {type:"text/csv"}));
      a.download = "frames.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $("weather").onchange = async () => {
      $("saveFrames").hidden = true;
      state.history = [];
      state.prevPoints = null;
      state.sessionGateTotals = {in:0, out:0};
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

    ["toggleHeatmap", "toggleZones", "toggleGates", "togglePoints", "heatmapOpacity"].forEach((id) => {
      $(id).addEventListener("input", renderCanvas);
    });

    $("modeViewBtn").addEventListener("click", () => setDrawMode("view"));
    $("modeZoneBtn").addEventListener("click", () => setDrawMode("zone"));
    $("modeGateBtn").addEventListener("click", () => setDrawMode("gate"));
    $("finishDrawBtn").addEventListener("click", finishDraftZone);
    $("cancelDrawBtn").addEventListener("click", () => setDrawMode("view"));
    $("resetShapesBtn").addEventListener("click", async () => {
      if (state.currentScenario) {
        state.zones = JSON.parse(JSON.stringify(state.currentScenario.default_zones || []));
        state.gates = JSON.parse(JSON.stringify(state.currentScenario.default_gates || []));
      } else {
        state.zones = [{ id: "z1", name: "全画面核心监测区", area_m2: 80.0, points: [[0.06, 0.16], [0.94, 0.16], [0.94, 0.94], [0.06, 0.94]] }];
        state.gates = [{ id: "g1", name: "主通道出入口线", p1: [0.18, 0.65], p2: [0.82, 0.65], in_side: "up" }];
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

  // --- Scenario & Sequence ---
  function renderScenarioTabs() {
    const wrap = $("scenarioTabs");
    wrap.innerHTML = "";
    state.scenarios.forEach((sc) => {
      const btn = document.createElement("button");
      btn.className = "btn sm" + (state.currentScenario && state.currentScenario.id === sc.id ? " active" : "");
      btn.textContent = sc.name;
      btn.addEventListener("click", () => selectScenario(sc.id, true));
      wrap.appendChild(btn);
    });
  }

  async function selectScenario(scenarioId, resetHistory = true) {
    stopSequencePlay();
    const sc = state.scenarios.find((s) => s.id === scenarioId);
    if (!sc) return;
    $("weather").value = sc.id === "snow" ? "snow" : sc.id === "weather" ? "rain" : "off";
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
    $("datasetLicenseLabel").textContent = sc.dataset ? `· 来源：${sc.dataset}` : "";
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
      el.className = "frame-chip" + (idx === state.currentFrameIdx ? " active" : "");
      el.textContent = fr.title;
      const note = document.createElement("small");
      note.textContent = fr.ground_truth == null ? "仅供演练，请人工复核" : `标注人数 ${fr.ground_truth} 人`;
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
    await runAnalyze({ sampleFile: fr.file, tOffsetMin: fr.timestamp_offset_min });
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

  // Extract sequential JPEG image frames from a local video purely in-browser (backend remains image-only)
  let rows = [];
  async function extractFramesFromVideo(file) {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    video.muted = true;
    video.playsInline = true;
    function waitFor(event, start) {
      return new Promise((resolve, reject) => {
        const fail = () => { clearTimeout(timer); reject(new Error("视频解码失败，请尝试 H.264 MP4")); };
        const timer = setTimeout(fail, 15000);
        video.onerror = fail;
        video[event] = () => { clearTimeout(timer); resolve(); };
        start();
      });
    }
    try {
      await waitFor("onloadedmetadata", () => { video.src = url; });
      if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error("无法读取视频时长或尺寸");
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const frames = [];
      for (let t = 0; t < Math.min(30, video.duration); t += 0.5) {
        await waitFor("onseeked", () => { video.currentTime = t; });
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
        if (!blob) throw new Error("无法生成视频帧");
        const frame = new File([blob], file.name + "_" + t.toFixed(1) + "s.jpg", {type:"image/jpeg"});
        frame.videoTime = t;
        frames.push(frame);
      }
      if (!frames.length) throw new Error("视频为空");
      return frames;
    } finally { URL.revokeObjectURL(url); }
  }

  async function handleUploadedFiles(files) {
    stopSequencePlay();
    rows = [];
    $("saveFrames").hidden = true;
    const videoFile = files.find((f) => f.type.startsWith("video/"));
    if (videoFile) {
      $("comparison").textContent = "正在读取本地视频…";
      $("loadingOverlay").textContent = "🎞️ 正在本地抽帧为连续图片序列...";
      $("loadingOverlay").classList.add("visible");
      try {
        files = await extractFramesFromVideo(videoFile);
      } catch (err) {
        alert(err.message);
        $("loadingOverlay").classList.remove("visible");
        $("loadingOverlay").textContent = "⚡ 本地模型离线推理中...";
        return;
      }
      $("loadingOverlay").textContent = "⚡ 本地模型离线推理中...";
    }
    // Sort by filename so multi-frame sequence plays in order
    if (!videoFile) files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (files.length === 1) {
      const f = files[0];
      state.currentUploadedFile = f;
      state.currentSampleFile = null;
      state.currentSourceName = f.name;
      state.groundTruth = null;
      $("gtInput").value = "";
      state.prevPoints = null;
      state.history = [];
      state.sessionGateTotals = { in: 0, out: 0 };
      const url = URL.createObjectURL(f);
      await loadImageToCanvas(url);
      URL.revokeObjectURL(url);
      await runAnalyze({ file: f });
    } else {
      // Sequential multi-image batch upload
      state.prevPoints = null;
      state.history = [];
      state.sessionGateTotals = { in: 0, out: 0 };
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        state.currentUploadedFile = f;
        state.currentSampleFile = null;
        state.currentSourceName = `${f.name} (${i + 1}/${files.length})`;
        state.groundTruth = null;
        $("gtInput").value = "";
        const url = URL.createObjectURL(f);
        await loadImageToCanvas(url);
        URL.revokeObjectURL(url);
        await runAnalyze({ file: f, tOffsetMin: videoFile ? i / 120 : i * 2 });
        if (i < files.length - 1) {
          await new Promise((r) => setTimeout(r, videoFile ? 0 : 450));
        }
      }
    }
  }

  async function rerunCurrentImage() {
    if (state.currentUploadedFile) {
      await runAnalyze({ file: state.currentUploadedFile });
    } else if (state.currentSampleFile) {
      await runAnalyze({ sampleFile: state.currentSampleFile });
    }
  }

  // --- Backend API Calls ---
  async function runAnalyze({ file = null, sampleFile = null, tOffsetMin = null }) {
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
      if (state.prevPoints) fd.append("prev_points_json", JSON.stringify(state.prevPoints));
      fd.append("history_json", JSON.stringify(state.history));
      if (state.groundTruth) fd.append("ground_truth", String(state.groundTruth));

      const res = await fetch("/api/analyze", { method: "POST", body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "分析失败" }));
        throw new Error(err.detail || "分析失败");
      }
      const data = await res.json();
      const compare = $("weather").value !== "off";
      const before = [data.baseline], after = [data.total_count];
      const result = compare ? `原图 ${before} 人 → 增强 ${after} 人` : "清晰图建议关闭增强";
      $("comparison").textContent = result + " · " + data.timing.total_ms + " ms";
      if (file && file.videoTime != null && rows.length === file.videoTime * 2) {
        rows.push([file.videoTime, ...before, ...after, data.timing.total_ms].join(","));
        $("saveFrames").hidden = false;
        $("comparison").textContent += " · " + file.videoTime + " 秒";
      }


      // Update sequence state
      const tVal = tOffsetMin !== null ? tOffsetMin : state.history.length * 2;
      state.history.push({ t_min: tVal, count: data.total_count, label: file?.videoTime != null ? file.videoTime + "s" : `T+${tVal}m` });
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
    if ([b, y, o, r].some((v) => Number.isNaN(v) || v < 0) || !(b <= y && y <= o && o <= r)) {
      $("thErrorHint").firstElementChild.textContent = "⚠️ 阈值须满足：蓝 ≤ 黄 ≤ 橙 ≤ 红";
      $("thErrorHint").firstElementChild.style.color = "#f87171";
      return;
    }
    $("thErrorHint").firstElementChild.textContent = "已实时重算各区域四级预警与预测触达时间";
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
    ["thBlue", "thYellow", "thOrange", "thRed"].forEach((id) => ($(id).step = step));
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
          ? { ...g, in_count: old.in_count, out_count: old.out_count, net_flow: old.net_flow, mode: old.mode }
          : g;
      });
      updated.timing = { ...state.analysis.timing, recalc_ms: updated.timing.recalc_ms };
      state.analysis = updated;
      updateUI();
    } catch (e) {
      console.error(e);
    }
  }

  // --- Image & Canvas Rendering ---
  function loadImageToCanvas(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        state.baseImage = img;
        const maxW = 960;
        const scale = Math.min(1, maxW / img.naturalWidth);
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        renderCanvas();
        resolve();
      };
      img.src = src;
    });
  }

  function loadHeatmapImage(b64) {
    return new Promise((resolve) => {
      if (!b64) {
        state.heatmapImage = null;
        resolve();
        return;
      }
      const img = new Image();
      img.onload = () => {
        state.heatmapImage = img;
        resolve();
      };
      img.src = b64;
    });
  }

  function renderCanvas() {
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    if (state.baseImage) {
      ctx.drawImage(state.baseImage, 0, 0, W, H);
    } else {
      ctx.fillStyle = "#08101d";
      ctx.fillRect(0, 0, W, H);
    }

    // 1. Crowd Density Heatmap Overlay
    const showHeat = $("toggleHeatmap").checked;
    $("heatmapLegend").style.display = showHeat ? "flex" : "none";
    if (showHeat && state.heatmapImage) {
      ctx.save();
      ctx.globalAlpha = parseFloat($("heatmapOpacity").value);
      ctx.drawImage(state.heatmapImage, 0, 0, W, H);
      ctx.restore();
    }

    // 2. Anonymous Pedestrian/Density Points (ZERO face/ID info)
    if ($("togglePoints").checked && state.analysis && state.analysis.anonymous_points) {
      ctx.save();
      ctx.fillStyle = "rgba(56, 189, 248, 0.92)";
      ctx.strokeStyle = "rgba(8, 16, 29, 0.85)";
      ctx.lineWidth = 1.2;
      for (const [nx, ny] of state.analysis.anonymous_points) {
        ctx.beginPath();
        ctx.arc(nx * W, ny * H, 3.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. ROI Polygons colored by 4-level Alert
    if ($("toggleZones").checked) {
      const zonesToDraw = (state.analysis && state.analysis.zones) ? state.analysis.zones : state.zones;
      zonesToDraw.forEach((z) => {
        if (!z.points || z.points.length < 3) return;
        const color = z.alert ? z.alert.color : "#38bdf8";
        ctx.save();
        ctx.beginPath();
        z.points.forEach(([nx, ny], i) => {
          if (i === 0) ctx.moveTo(nx * W, ny * H);
          else ctx.lineTo(nx * W, ny * H);
        });
        ctx.closePath();
        ctx.fillStyle = hexToRgba(color, 0.14);
        ctx.fill();
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = color;
        ctx.stroke();

        // Floating zone label
        const cx = (z.points.reduce((s, p) => s + p[0], 0) / z.points.length) * W;
        const minY = Math.min(...z.points.map((p) => p[1])) * H;
        const label = z.alert
          ? `${z.name} | ${z.count_int}人 · ${z.density}人/㎡`
          : z.name;
        drawTag(ctx, label, cx, Math.max(24, minY + 18), color);
        ctx.restore();
      });
    }

    // 4. Virtual Gate Lines (出入口进出检测线)
    if ($("toggleGates").checked) {
      const gatesToDraw = (state.analysis && state.analysis.gates) ? state.analysis.gates : state.gates;
      gatesToDraw.forEach((g) => {
        const x1 = g.p1[0] * W, y1 = g.p1[1] * H;
        const x2 = g.p2[0] * W, y2 = g.p2[1] * H;
        ctx.save();
        ctx.strokeStyle = "#f8fafc";
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 5]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Endpoints
        for (const [px, py] of [[x1, y1], [x2, y2]]) {
          ctx.fillStyle = "#38bdf8";
          ctx.beginPath();
          ctx.arc(px, py, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#08101d";
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        // Direction arrow indicating "进 (In)"
        const mx = (x1 + x2) * 0.5, my = (y1 + y2) * 0.5;
        const dirs = { up: [0, -24], down: [0, 24], left: [-24, 0], right: [24, 0] };
        const [dx, dy] = dirs[g.in_side || "up"] || [0, -24];
        drawArrow(ctx, mx, my, mx + dx, my + dy, "#38bdf8");

        const gText = g.mode === "cross_frame"
          ? `${g.name}: 进+${g.in_count} 出-${g.out_count}`
          : `${g.name}: 门区${g.buffer_total || 0}人`;
        drawTag(ctx, gText, mx, my - 12, "#0ea5e9");
        ctx.restore();
      });
    }

    // 5. Active Drawing Draft
    if (state.draftPoints.length > 0) {
      ctx.save();
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      state.draftPoints.forEach(([nx, ny], i) => {
        if (i === 0) ctx.moveTo(nx * W, ny * H);
        else ctx.lineTo(nx * W, ny * H);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      state.draftPoints.forEach(([nx, ny]) => {
        ctx.fillStyle = "#facc15";
        ctx.beginPath();
        ctx.arc(nx * W, ny * H, 4.5, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    }
  }

  function drawTag(ctx, text, cx, cy, accentColor) {
    ctx.font = "700 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
    const padX = 8;
    const tw = ctx.measureText(text).width + padX * 2;
    const th = 22;
    const rx = Math.max(6, Math.min(canvas.width - tw - 6, cx - tw / 2));
    const ry = Math.max(6, Math.min(canvas.height - th - 6, cy - th / 2));

    ctx.fillStyle = "rgba(8, 16, 29, 0.86)";
    ctx.beginPath();
    ctx.roundRect(rx, ry, tw, th, 5);
    ctx.fill();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = "#f8fafc";
    ctx.textBaseline = "middle";
    ctx.fillText(text, rx + padX, ry + th / 2);
  }

  function drawArrow(ctx, x1, y1, x2, y2, color) {
    const head = 8;
    const ang = Math.atan2(y2 - y1, x2 - x1);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
    ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
  }

  function hexToRgba(hex, alpha) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!m) return `rgba(56,189,248,${alpha})`;
    return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
  }

  // --- Interactive Drawing (Zones & Gates) ---
  function setDrawMode(mode) {
    state.drawMode = mode;
    state.draftPoints = [];
    $("modeViewBtn").classList.toggle("active", mode === "view");
    $("modeZoneBtn").classList.toggle("active", mode === "zone");
    $("modeGateBtn").classList.toggle("active", mode === "gate");
    const tip = $("drawTip");
    if (mode === "zone") {
      tip.classList.add("visible");
      $("drawTipText").textContent = "在画面上依次点击至少 3 个顶点绘制监测区域，双击或点击“完成闭合”生效";
      $("finishDrawBtn").style.display = "inline-flex";
    } else if (mode === "gate") {
      tip.classList.add("visible");
      $("drawTipText").textContent = "在画面上点击 2 个端点划定出入口检测线（自动生成进/出方向）";
      $("finishDrawBtn").style.display = "none";
    } else {
      tip.classList.remove("visible");
    }
    renderCanvas();
  }

  async function onCanvasClick(e) {
    if (state.drawMode === "view") return;
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    state.draftPoints.push([Number(nx.toFixed(4)), Number(ny.toFixed(4))]);

    if (state.drawMode === "gate" && state.draftPoints.length === 2) {
      const idx = state.gates.length + 1;
      state.gates.push({
        id: `g_${Date.now()}`,
        name: `自定义出入口 ${idx}`,
        p1: state.draftPoints[0],
        p2: state.draftPoints[1],
        in_side: "up",
      });
      setDrawMode("view");
      await triggerRecalculate();
      return;
    }
    renderCanvas();
  }

  async function finishDraftZone() {
    if (state.draftPoints.length < 3) {
      alert("请至少点击 3 个顶点以闭合监测区域");
      return;
    }
    const idx = state.zones.length + 1;
    state.zones.push({
      id: `z_${Date.now()}`,
      name: `自定义监测区 ${idx}`,
      area_m2: 50.0,
      points: [...state.draftPoints],
    });
    setDrawMode("view");
    await triggerRecalculate();
  }

  // --- UI Sync ---
  function updateUI() {
    const d = state.analysis;
    if (!d) return;

    // 1. Alert Banner
    const alert = d.overall_alert;
    const banner = $("alertBanner");
    banner.className = `alert-banner level-${alert.code}`;
    $("alertDot").style.background = alert.color;
    $("alertDot").style.color = alert.color;
    $("alertTitle").textContent = `${alert.label}  ·  全域约 ${d.total_count_int} 人 / 最高密度 ${d.max_zone_density} 人/㎡`;
    $("alertHint").textContent = alert.hint;

    // 2. Canvas Meta
    $("canvasMeta").textContent = `${state.currentSourceName || d.source_name || "当前画面"} · ${d.image_size.width}×${d.image_size.height} · ${d.model_name}`;

    // 3. KPI Cards
    $("kpiTotalCount").textContent = `${d.total_count_int} 人`;
    $("kpiTotalSub").textContent = `精确估值 ${d.total_count} · ${d.model_id.toUpperCase()}`;

    if (d.ground_truth_eval) {
      const ge = d.ground_truth_eval;
      $("gtEvalBadge").innerHTML = `<span class="gt-badge ${ge.within_10pct ? "pass" : "warn"}">GT ${ge.ground_truth} · 误差 ${ge.pct_error}%</span>`;
    } else {
      $("gtEvalBadge").innerHTML = "";
    }

    $("kpiMaxDensity").textContent = `${d.max_zone_density} 人/㎡`;
    $("kpiMaxDensity").style.color = alert.color;
    $("kpiAvgDensity").textContent = `全域均密 ${d.avg_density} 人/㎡ · ${d.zones.length} 个区域`;
    $("kpiLevelMini").innerHTML = `<span class="badge-level" style="background:${alert.color};">${alert.label.split(" ")[0]}</span>`;

    // Gate summary
    const g0 = d.gates && d.gates[0];
    const hasCross = d.gates && d.gates.some((g) => g.mode === "cross_frame");
    const totalBuf = (d.gates || []).reduce((s, g) => s + (g.buffer_total || 0), 0);
    if (hasCross || state.sessionGateTotals.in > 0 || state.sessionGateTotals.out > 0) {
      const net = state.sessionGateTotals.in - state.sessionGateTotals.out;
      $("kpiGateMode").textContent = "连续帧越线累计";
      $("kpiGateFlow").textContent = `进 +${state.sessionGateTotals.in} / 出 -${state.sessionGateTotals.out}`;
      $("kpiGateSub").textContent = `净流入 ${net >= 0 ? "+" : ""}${net} 人 · 门区当前 ${totalBuf} 人`;
    } else if (g0) {
      $("kpiGateMode").textContent = "单帧门区快照";
      $("kpiGateFlow").textContent = `门区 ${totalBuf} 人`;
      $("kpiGateSub").textContent = `内侧 ${g0.buffer_in_side} 人 / 外侧 ${g0.buffer_out_side} 人（连续帧可测越线）`;
    } else {
      $("kpiGateMode").textContent = "未设通道线";
      $("kpiGateFlow").textContent = "--";
      $("kpiGateSub").textContent = "点击“划定出入口线”即可监测";
    }

    // Timing
    const t = d.timing || {};
    $("kpiLatency").textContent = `${t.total_ms ?? t.inference_ms ?? "--"} ms`;
    $("kpiLatencySub").textContent = `模型推理 ${t.inference_ms ?? "--"} ms · 100% 本地离线`;
    const speedOk = t.under_1s !== false;
    $("kpiSpeedBadge").className = `gt-badge ${speedOk ? "pass" : "warn"}`;
    $("kpiSpeedBadge").textContent = speedOk ? "≤1s 达标" : "超时警告";

    // Gauge pointer
    const metricVal = state.metricMode === "density" ? d.max_zone_density : Math.max(...d.zones.map((z) => z.count));
    $("currentMetricReadout").textContent = `当前最高：${metricVal.toFixed(state.metricMode === "density" ? 2 : 0)} ${state.metricMode === "density" ? "人/㎡" : "人"}`;
    updateGaugePointer(metricVal);

    // Zones & Gates lists
    renderZoneList(d.zones || []);
    renderGateList(d.gates || []);

    // Forecast chart
    renderForecastChart(d.forecast_10min);

    // Canvas
    renderCanvas();
  }

  function updateGaugePointer(val) {
    const { blue, yellow, orange, red } = state.thresholds;
    let pct = 10;
    if (val < blue) {
      pct = blue > 0 ? (val / blue) * 20 : 10;
    } else if (val < yellow) {
      pct = 20 + ((val - blue) / Math.max(yellow - blue, 1e-5)) * 20;
    } else if (val < orange) {
      pct = 40 + ((val - yellow) / Math.max(orange - yellow, 1e-5)) * 20;
    } else if (val < red) {
      pct = 60 + ((val - orange) / Math.max(red - orange, 1e-5)) * 20;
    } else {
      pct = 80 + Math.min(18, ((val - red) / Math.max(red * 0.5, 1e-5)) * 18);
    }
    $("gaugePointer").style.left = `${Math.max(2, Math.min(98, pct))}%`;
  }

  function renderZoneList(zones) {
    const box = $("zoneList");
    box.innerHTML = "";
    zones.forEach((z, idx) => {
      const row = document.createElement("div");
      row.className = "entity-row";
      row.style.borderLeftColor = z.alert.color;
      row.innerHTML = `
        <div class="entity-main">
          <div class="entity-name">
            <span>${z.name}</span>
            <span class="badge-level" style="background:${z.alert.color};">${z.alert.label.split(" ")[0]}</span>
          </div>
          <div class="entity-meta tabular">人数 <strong style="color:#fff;">${z.count_int} 人</strong>（${z.count}） · 密度 <strong style="color:${z.alert.color};">${z.density} 人/㎡</strong></div>
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <input type="number" class="area-input tabular" min="1" step="5" value="${z.area_m2}" title="区域面积(㎡)" />
          <span class="muted" style="font-size:11px;">㎡</span>
          ${zones.length > 1 ? `<button class="btn sm danger" title="删除区域">✕</button>` : ""}
        </div>
      `;
      const areaInput = row.querySelector(".area-input");
      areaInput.addEventListener("change", async () => {
        const v = parseFloat(areaInput.value);
        if (Number.isFinite(v) && v >= 1 && state.zones[idx]) {
          state.zones[idx].area_m2 = v;
          await triggerRecalculate();
        }
      });
      const delBtn = row.querySelector("button");
      if (delBtn) {
        delBtn.addEventListener("click", async () => {
          state.zones.splice(idx, 1);
          await triggerRecalculate();
        });
      }
      box.appendChild(row);
    });
  }

  function renderGateList(gates) {
    const box = $("gateList");
    box.innerHTML = "";
    const dirs = ["up", "down", "left", "right"];
    const dirNames = { up: "↑向内", down: "↓向内", left: "←向内", right: "→向内" };
    gates.forEach((g, idx) => {
      const row = document.createElement("div");
      row.className = "entity-row";
      row.style.borderLeftColor = "#38bdf8";
      const statText = g.mode === "cross_frame"
        ? `本帧越线：进 <strong style="color:#6ee7b7;">+${g.in_count}</strong> / 出 <strong style="color:#fca5a5;">-${g.out_count}</strong> · 门区缓冲 ${g.buffer_total} 人`
        : `单帧门区缓冲：<strong style="color:#fff;">${g.buffer_total} 人</strong>（内侧 ${g.buffer_in_side} / 外侧 ${g.buffer_out_side}）`;
      row.innerHTML = `
        <div class="entity-main">
          <div class="entity-name">⇄ ${g.name}</div>
          <div class="entity-meta tabular">${statText}</div>
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <button class="btn sm dir-btn" title="切换进/出方向">${dirNames[g.in_side] || "↑向内"}</button>
          <button class="btn sm danger del-btn" title="删除出入口线">✕</button>
        </div>
      `;
      row.querySelector(".dir-btn").addEventListener("click", async () => {
        if (state.gates[idx]) {
          const next = dirs[(dirs.indexOf(state.gates[idx].in_side || "up") + 1) % dirs.length];
          state.gates[idx].in_side = next;
          await triggerRecalculate();
        }
      });
      row.querySelector(".del-btn").addEventListener("click", async () => {
        state.gates.splice(idx, 1);
        await triggerRecalculate();
      });
      box.appendChild(row);
    });
  }

  // --- 10-Min Trend SVG Chart ---
  function renderForecastChart(fc) {
    const svg = $("forecastSvg");
    if (!fc || !fc.points) return;

    $("trendBadge").textContent = `${fc.trend_label} (${fc.slope_per_min >= 0 ? "+" : ""}${fc.slope_per_min} 人/分)`;
    $("forecastSummary").textContent = fc.summary;

    const W = 420, H = 175;
    const pad = { l: 38, r: 16, t: 18, b: 26 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;

    const hist = state.history.slice(-6);
    const future = fc.points;
    const totalArea = (state.analysis && state.analysis.zones)
      ? state.analysis.zones.reduce((s, z) => s + z.area_m2, 0)
      : 100;

    // Convert orange & red thresholds into equivalent total headcount lines for reference
    const orangeRef = state.metricMode === "density" ? state.thresholds.orange * totalArea : state.thresholds.orange;
    const redRef = state.metricMode === "density" ? state.thresholds.red * totalArea : state.thresholds.red;

    const allVals = [
      ...hist.map((h) => h.count),
      ...future.map((p) => p.high_count),
      ...future.map((p) => p.low_count),
    ];
    let yMax = Math.max(...allVals, 20) * 1.18;
    // Include orange reference line if reasonably close
    if (orangeRef > 0 && orangeRef <= yMax * 1.35) yMax = Math.max(yMax, orangeRef * 1.12);
    if (redRef > 0 && redRef <= yMax * 1.25) yMax = Math.max(yMax, redRef * 1.1);

    const totalSlots = Math.max(1, hist.length - 1) + future.length;
    const xAt = (slotIdx) => pad.l + (slotIdx / totalSlots) * plotW;
    const yAt = (val) => pad.t + plotH - (Math.max(0, val) / Math.max(yMax, 1)) * plotH;

    let parts = [];

    // Horizontal grid lines
    for (let i = 0; i <= 4; i++) {
      const v = (yMax / 4) * i;
      const y = yAt(v);
      parts.push(`<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#1e2f4d" stroke-width="1" />`);
      parts.push(`<text x="${pad.l - 5}" y="${y + 3}" fill="#7f96bc" font-size="9.5" text-anchor="end">${Math.round(v)}</text>`);
    }

    // Reference threshold lines (Orange / Red)
    if (orangeRef > 0 && orangeRef <= yMax) {
      const oy = yAt(orangeRef);
      parts.push(`<line x1="${pad.l}" y1="${oy}" x2="${W - pad.r}" y2="${oy}" stroke="#f97316" stroke-width="1" stroke-dasharray="4,3" opacity="0.8"/>`);
      parts.push(`<text x="${W - pad.r}" y="${oy - 3}" fill="#fb923c" font-size="9" text-anchor="end">橙色参考线</text>`);
    }
    if (redRef > 0 && redRef <= yMax) {
      const ry = yAt(redRef);
      parts.push(`<line x1="${pad.l}" y1="${ry}" x2="${W - pad.r}" y2="${ry}" stroke="#ef4444" stroke-width="1" stroke-dasharray="4,3" opacity="0.85"/>`);
      parts.push(`<text x="${W - pad.r}" y="${ry - 3}" fill="#f87171" font-size="9" text-anchor="end">红色参考线</text>`);
    }

    // Current-time divider
    const nowSlot = Math.max(0, hist.length - 1);
    const nowX = xAt(nowSlot);
    parts.push(`<line x1="${nowX}" y1="${pad.t}" x2="${nowX}" y2="${H - pad.b}" stroke="#475569" stroke-width="1" stroke-dasharray="3,3"/>`);
    parts.push(`<text x="${nowX}" y="${pad.t - 5}" fill="#94a3b8" font-size="9.5" text-anchor="middle">当前</text>`);

    // Uncertainty band polygon
    const nowCount = hist.length ? hist[hist.length - 1].count : (state.analysis ? state.analysis.total_count : 0);
    const upperPts = [[nowX, yAt(nowCount)], ...future.map((p, i) => [xAt(nowSlot + i + 1), yAt(p.high_count)])];
    const lowerPts = [[nowX, yAt(nowCount)], ...future.map((p, i) => [xAt(nowSlot + i + 1), yAt(p.low_count)])].reverse();
    const bandPath = [...upperPts, ...lowerPts].map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    parts.push(`<polygon points="${bandPath}" fill="rgba(249,115,22,0.16)" />`);

    // Historical line
    if (hist.length >= 2) {
      const hPath = hist.map((h, i) => `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(h.count).toFixed(1)}`).join(" ");
      parts.push(`<path d="${hPath}" fill="none" stroke="#38bdf8" stroke-width="2.4" />`);
    }
    hist.forEach((h, i) => {
      parts.push(`<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(h.count).toFixed(1)}" r="3.2" fill="#38bdf8" />`);
    });

    // Future dashed prediction line
    const fPts = [[nowX, yAt(nowCount)], ...future.map((p, i) => [xAt(nowSlot + i + 1), yAt(p.pred_count)])];
    const fPath = fPts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    parts.push(`<path d="${fPath}" fill="none" stroke="#fb923c" stroke-width="2.4" stroke-dasharray="6,4" />`);

    // Future nodes & X labels
    future.forEach((p, i) => {
      const x = xAt(nowSlot + i + 1);
      const y = yAt(p.pred_count);
      parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="${p.alert_color}" stroke="#08101d" stroke-width="1.2" />`);
      parts.push(`<text x="${x.toFixed(1)}" y="${(y - 7).toFixed(1)}" fill="#f8fafc" font-size="9.5" font-weight="700" text-anchor="middle">${Math.round(p.pred_count)}</text>`);
      parts.push(`<text x="${x.toFixed(1)}" y="${H - 8}" fill="#8ea4c8" font-size="9.5" text-anchor="middle">+${p.offset_min}m</text>`);
    });

    if (hist.length > 0) {
      parts.push(`<text x="${xAt(0).toFixed(1)}" y="${H - 8}" fill="#8ea4c8" font-size="9.5" text-anchor="middle">实测</text>`);
    }

    svg.innerHTML = parts.join("");
  }

  // --- Human-in-the-Loop Review ---
  async function submitReview(decision) {
    if (!state.analysis) return;
    const d = state.analysis;
    try {
      const res = await fetch("/api/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          analysis_id: d.analysis_id,
          source_name: state.currentSourceName || d.source_name || "当前画面",
          alert_code: d.overall_alert.code,
          alert_label: d.overall_alert.label,
          total_count: d.total_count,
          max_zone_density: d.max_zone_density,
          decision,
          reviewer: $("reviewerInput").value || "值守民警01",
          note: $("reviewNoteInput").value || "",
        }),
      });
      if (!res.ok) throw new Error("保存复核记录失败");
      $("reviewNoteInput").value = "";
      await loadReviews();
    } catch (e) {
      alert(e.message);
    }
  }

  function renderReviews(items) {
    $("reviewCountLabel").textContent = `${items.length} 条复核记录`;
    const box = $("reviewLog");
    if (!items.length) {
      box.innerHTML = `<div class="review-item muted">暂无人工复核记录。点击上方按钮提交复核结论（系统不作自动处置）。</div>`;
      return;
    }
    box.innerHTML = items.slice(0, 12).map((it) => `
      <div class="review-item">
        <div><strong>${it.decision_label}</strong> · ${it.alert_label} · <span class="tabular">${it.total_count}人 / ${it.max_zone_density}人/㎡</span></div>
        <div class="muted">${it.time} · 复核人：${it.reviewer} · ${it.source_name}${it.note ? " · 备注：" + it.note : ""}</div>
      </div>
    `).join("");
  }

  init();
})();
