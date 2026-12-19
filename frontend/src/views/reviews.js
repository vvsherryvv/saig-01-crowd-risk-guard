import { state, $ } from "../core/context.js";

async function loadReviews() {
  try {
    const res = await fetch("/api/reviews");
    const data = await res.json();
    renderReviews(data.items || []);
  } catch (e) {
    console.error(e);
  }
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
  box.innerHTML = items
    .slice(0, 12)
    .map(
      (it) => `
      <div class="review-item">
        <div><strong>${it.decision_label}</strong> · ${it.alert_label} · <span class="tabular">${it.total_count}人 / ${it.max_zone_density}人/㎡</span></div>
        <div class="muted">${it.time} · 复核人：${it.reviewer} · ${it.source_name}${it.note ? " · 备注：" + it.note : ""}</div>
      </div>
    `,
    )
    .join("");
}

export { loadReviews, submitReview };
