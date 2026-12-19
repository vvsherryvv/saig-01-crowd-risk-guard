import { state, $, canvas, ctx } from "../core/context.js";
import { triggerRecalculate } from "../api/analysis.js";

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
  if (
    $("togglePoints").checked &&
    state.analysis &&
    state.analysis.anonymous_points
  ) {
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
    const zonesToDraw =
      state.analysis && state.analysis.zones
        ? state.analysis.zones
        : state.zones;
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
    const gatesToDraw =
      state.analysis && state.analysis.gates
        ? state.analysis.gates
        : state.gates;
    gatesToDraw.forEach((g) => {
      const x1 = g.p1[0] * W,
        y1 = g.p1[1] * H;
      const x2 = g.p2[0] * W,
        y2 = g.p2[1] * H;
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
      for (const [px, py] of [
        [x1, y1],
        [x2, y2],
      ]) {
        ctx.fillStyle = "#38bdf8";
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#08101d";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Direction arrow indicating "进 (In)"
      const mx = (x1 + x2) * 0.5,
        my = (y1 + y2) * 0.5;
      const dirs = {
        up: [0, -24],
        down: [0, 24],
        left: [-24, 0],
        right: [24, 0],
      };
      const [dx, dy] = dirs[g.in_side || "up"] || [0, -24];
      drawArrow(ctx, mx, my, mx + dx, my + dy, "#38bdf8");

      const gText =
        g.mode === "cross_frame"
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
  ctx.font =
    "700 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif";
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
  ctx.lineTo(
    x2 - head * Math.cos(ang - Math.PI / 6),
    y2 - head * Math.sin(ang - Math.PI / 6),
  );
  ctx.lineTo(
    x2 - head * Math.cos(ang + Math.PI / 6),
    y2 - head * Math.sin(ang + Math.PI / 6),
  );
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
    $("drawTipText").textContent =
      "在画面上依次点击至少 3 个顶点绘制监测区域，双击或点击“完成闭合”生效";
    $("finishDrawBtn").style.display = "inline-flex";
  } else if (mode === "gate") {
    tip.classList.add("visible");
    $("drawTipText").textContent =
      "在画面上点击 2 个端点划定出入口检测线（自动生成进/出方向）";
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

export {
  loadImageToCanvas,
  loadHeatmapImage,
  renderCanvas,
  setDrawMode,
  onCanvasClick,
  finishDraftZone,
};
