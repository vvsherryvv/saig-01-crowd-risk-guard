import { state, $ } from "../core/context.js";
import { triggerRecalculate } from "../api/analysis.js";
import { renderCanvas } from "../components/canvas.js";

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
  $("alertTitle").textContent =
    `${alert.label} · 约 ${d.total_count_int} 人 · 最挤 ${d.max_zone_density}\u00A0人/㎡`;
  $("alertHint").textContent = alert.hint;

  // 2. Canvas Meta
  $("canvasMeta").textContent =
    `${state.currentSourceName || d.source_name || "当前画面"} · ${d.image_size.width}×${d.image_size.height}`;

  // 3. KPI Cards
  $("kpiTotalCount").textContent = `${d.total_count_int} 人`;
  $("kpiTotalSub").textContent = `系统估算 ${d.total_count} 人 · 本地离线`;

  if (d.ground_truth_eval) {
    const ge = d.ground_truth_eval;
    $("gtEvalBadge").innerHTML =
      `<span class="gt-badge ${ge.within_10pct ? "pass" : "warn"}">实数${ge.ground_truth} · 误差${ge.pct_error}%</span>`;
  } else {
    $("gtEvalBadge").innerHTML = "";
  }

  $("kpiMaxDensity").textContent = `${d.max_zone_density} 人/㎡`;
  $("kpiMaxDensity").style.color = alert.color;
  $("kpiAvgDensity").textContent =
    `全域均密 ${d.avg_density} 人/㎡ · ${d.zones.length} 个区域`;
  $("kpiLevelMini").innerHTML =
    `<span class="badge-level" style="background:${alert.color};">${alert.label.split(" ")[0]}</span>`;

  // Gate summary
  const g0 = d.gates && d.gates[0];
  const hasCross = d.gates && d.gates.some((g) => g.mode === "cross_frame");
  const totalBuf = (d.gates || []).reduce(
    (s, g) => s + (g.buffer_total || 0),
    0,
  );
  if (
    hasCross ||
    state.sessionGateTotals.in > 0 ||
    state.sessionGateTotals.out > 0
  ) {
    const net = state.sessionGateTotals.in - state.sessionGateTotals.out;
    $("kpiGateMode").textContent = "连续帧越线累计";
    $("kpiGateFlow").textContent =
      `进 +${state.sessionGateTotals.in} / 出 -${state.sessionGateTotals.out}`;
    $("kpiGateSub").textContent =
      `净流入 ${net >= 0 ? "+" : ""}${net} 人 · 门区当前 ${totalBuf} 人`;
  } else if (g0) {
    $("kpiGateMode").textContent = "当前门区";
    $("kpiGateFlow").textContent = `门口 ${totalBuf} 人`;
    $("kpiGateSub").textContent =
      `门内 ${g0.buffer_in_side} 人 / 门外 ${g0.buffer_out_side} 人（点“自动演示”看进出）`;
  } else {
    $("kpiGateMode").textContent = "未设通道线";
    $("kpiGateFlow").textContent = "--";
    $("kpiGateSub").textContent = "点击“划定出入口线”即可监测";
  }

  // Timing
  const t = d.timing || {};
  $("kpiLatency").textContent = `${t.total_ms ?? t.inference_ms ?? "--"} ms`;
  $("kpiLatencySub").textContent =
    `本机离线识别 · 用时 ${((t.inference_ms ?? 0) / 1000).toFixed(2)} 秒`;
  const speedOk = t.under_1s !== false;
  $("kpiSpeedBadge").className = `gt-badge ${speedOk ? "pass" : "warn"}`;
  $("kpiSpeedBadge").textContent = speedOk ? "≤1s 达标" : "超时警告";

  // Gauge pointer
  const metricVal =
    state.metricMode === "density"
      ? d.max_zone_density
      : Math.max(...d.zones.map((z) => z.count));
  $("currentMetricReadout").textContent =
    `当前最高：${metricVal.toFixed(state.metricMode === "density" ? 2 : 0)} ${state.metricMode === "density" ? "人/㎡" : "人"}`;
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
  const dirNames = {
    up: "↑向内",
    down: "↓向内",
    left: "←向内",
    right: "→向内",
  };
  gates.forEach((g, idx) => {
    const row = document.createElement("div");
    row.className = "entity-row";
    row.style.borderLeftColor = "#38bdf8";
    const statText =
      g.mode === "cross_frame"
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
        const next =
          dirs[
            (dirs.indexOf(state.gates[idx].in_side || "up") + 1) % dirs.length
          ];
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

  $("trendBadge").textContent =
    `${fc.trend_label} (${fc.slope_per_min >= 0 ? "+" : ""}${fc.slope_per_min} 人/分)`;
  $("forecastSummary").textContent = fc.summary;

  const W = 420,
    H = 175;
  const pad = { l: 38, r: 16, t: 18, b: 26 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const hist = state.history.slice(-6);
  const future = fc.points;
  const totalArea =
    state.analysis && state.analysis.zones
      ? state.analysis.zones.reduce((s, z) => s + z.area_m2, 0)
      : 100;

  // Convert orange & red thresholds into equivalent total headcount lines for reference
  const orangeRef =
    state.metricMode === "density"
      ? state.thresholds.orange * totalArea
      : state.thresholds.orange;
  const redRef =
    state.metricMode === "density"
      ? state.thresholds.red * totalArea
      : state.thresholds.red;

  const allVals = [
    ...hist.map((h) => h.count),
    ...future.map((p) => p.high_count),
    ...future.map((p) => p.low_count),
  ];
  let yMax = Math.max(...allVals, 20) * 1.18;
  // Include orange reference line if reasonably close
  if (orangeRef > 0 && orangeRef <= yMax * 1.35)
    yMax = Math.max(yMax, orangeRef * 1.12);
  if (redRef > 0 && redRef <= yMax * 1.25) yMax = Math.max(yMax, redRef * 1.1);

  const totalSlots = Math.max(1, hist.length - 1) + future.length;
  const xAt = (slotIdx) => pad.l + (slotIdx / totalSlots) * plotW;
  const yAt = (val) =>
    pad.t + plotH - (Math.max(0, val) / Math.max(yMax, 1)) * plotH;

  let parts = [];

  // Horizontal grid lines
  for (let i = 0; i <= 4; i++) {
    const v = (yMax / 4) * i;
    const y = yAt(v);
    parts.push(
      `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="#1e2f4d" stroke-width="1" />`,
    );
    parts.push(
      `<text x="${pad.l - 5}" y="${y + 3}" fill="#7f96bc" font-size="9.5" text-anchor="end">${Math.round(v)}</text>`,
    );
  }

  // Reference threshold lines (Orange / Red)
  if (orangeRef > 0 && orangeRef <= yMax) {
    const oy = yAt(orangeRef);
    parts.push(
      `<line x1="${pad.l}" y1="${oy}" x2="${W - pad.r}" y2="${oy}" stroke="#f97316" stroke-width="1" stroke-dasharray="4,3" opacity="0.8"/>`,
    );
    parts.push(
      `<text x="${W - pad.r}" y="${oy - 3}" fill="#fb923c" font-size="9" text-anchor="end">橙色参考线</text>`,
    );
  }
  if (redRef > 0 && redRef <= yMax) {
    const ry = yAt(redRef);
    parts.push(
      `<line x1="${pad.l}" y1="${ry}" x2="${W - pad.r}" y2="${ry}" stroke="#ef4444" stroke-width="1" stroke-dasharray="4,3" opacity="0.85"/>`,
    );
    parts.push(
      `<text x="${W - pad.r}" y="${ry - 3}" fill="#f87171" font-size="9" text-anchor="end">红色参考线</text>`,
    );
  }

  // Current-time divider
  const nowSlot = Math.max(0, hist.length - 1);
  const nowX = xAt(nowSlot);
  parts.push(
    `<line x1="${nowX}" y1="${pad.t}" x2="${nowX}" y2="${H - pad.b}" stroke="#475569" stroke-width="1" stroke-dasharray="3,3"/>`,
  );
  parts.push(
    `<text x="${nowX}" y="${pad.t - 5}" fill="#94a3b8" font-size="9.5" text-anchor="middle">当前</text>`,
  );

  // Uncertainty band polygon
  const nowCount = hist.length
    ? hist[hist.length - 1].count
    : state.analysis
      ? state.analysis.total_count
      : 0;
  const upperPts = [
    [nowX, yAt(nowCount)],
    ...future.map((p, i) => [xAt(nowSlot + i + 1), yAt(p.high_count)]),
  ];
  const lowerPts = [
    [nowX, yAt(nowCount)],
    ...future.map((p, i) => [xAt(nowSlot + i + 1), yAt(p.low_count)]),
  ].reverse();
  const bandPath = [...upperPts, ...lowerPts]
    .map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`)
    .join(" ");
  parts.push(`<polygon points="${bandPath}" fill="rgba(249,115,22,0.16)" />`);

  // Historical line
  if (hist.length >= 2) {
    const hPath = hist
      .map(
        (h, i) =>
          `${i === 0 ? "M" : "L"}${xAt(i).toFixed(1)},${yAt(h.count).toFixed(1)}`,
      )
      .join(" ");
    parts.push(
      `<path d="${hPath}" fill="none" stroke="#38bdf8" stroke-width="2.4" />`,
    );
  }
  hist.forEach((h, i) => {
    parts.push(
      `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(h.count).toFixed(1)}" r="3.2" fill="#38bdf8" />`,
    );
  });

  // Future dashed prediction line
  const fPts = [
    [nowX, yAt(nowCount)],
    ...future.map((p, i) => [xAt(nowSlot + i + 1), yAt(p.pred_count)]),
  ];
  const fPath = fPts
    .map(
      (p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`,
    )
    .join(" ");
  parts.push(
    `<path d="${fPath}" fill="none" stroke="#fb923c" stroke-width="2.4" stroke-dasharray="6,4" />`,
  );

  // Future nodes & X labels
  future.forEach((p, i) => {
    const x = xAt(nowSlot + i + 1);
    const y = yAt(p.pred_count);
    parts.push(
      `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="${p.alert_color}" stroke="#08101d" stroke-width="1.2" />`,
    );
    parts.push(
      `<text x="${x.toFixed(1)}" y="${(y - 7).toFixed(1)}" fill="#f8fafc" font-size="9.5" font-weight="700" text-anchor="middle">${Math.round(p.pred_count)}</text>`,
    );
    parts.push(
      `<text x="${x.toFixed(1)}" y="${H - 8}" fill="#8ea4c8" font-size="9.5" text-anchor="middle">+${p.offset_min}m</text>`,
    );
  });

  if (hist.length > 0) {
    parts.push(
      `<text x="${xAt(0).toFixed(1)}" y="${H - 8}" fill="#8ea4c8" font-size="9.5" text-anchor="middle">实测</text>`,
    );
  }

  svg.innerHTML = parts.join("");
}

export { updateUI };
