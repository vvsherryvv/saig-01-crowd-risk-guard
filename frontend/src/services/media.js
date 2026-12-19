import { state, $ } from "../core/context.js";
import { stopSequencePlay } from "../views/scenarios.js";
import { runAnalyze } from "../api/analysis.js";
import { loadImageToCanvas } from "../components/canvas.js";

// Extract sequential JPEG image frames from a local video purely in-browser (backend remains image-only)
let rows = [];

async function extractFramesFromVideo(file) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  video.muted = true;
  video.playsInline = true;
  function waitFor(event, start) {
    return new Promise((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(new Error("视频解码失败，请尝试 H.264 MP4"));
      };
      const timer = setTimeout(fail, 15000);
      video.onerror = fail;
      video[event] = () => {
        clearTimeout(timer);
        resolve();
      };
      start();
    });
  }
  try {
    await waitFor("onloadedmetadata", () => {
      video.src = url;
    });
    if (!Number.isFinite(video.duration) || !video.videoWidth)
      throw new Error("无法读取视频时长或尺寸");
    const canvas = document.createElement("canvas");
    const scale = Math.min(
      1,
      1920 / Math.max(video.videoWidth, video.videoHeight),
    );
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const frames = [];
    for (let t = 0; t < Math.min(30, video.duration); t += 0.5) {
      await waitFor("onseeked", () => {
        video.currentTime = t;
      });
      canvas
        .getContext("2d")
        .drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.92),
      );
      if (!blob) throw new Error("无法生成视频帧");
      const frame = new File([blob], file.name + "_" + t.toFixed(1) + "s.jpg", {
        type: "image/jpeg",
      });
      frame.videoTime = t;
      frames.push(frame);
    }
    if (!frames.length) throw new Error("视频为空");
    return frames;
  } finally {
    URL.revokeObjectURL(url);
  }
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
  if (!videoFile)
    files.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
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

export { rows, handleUploadedFiles };
