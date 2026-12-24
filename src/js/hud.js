/**
 * Desktop Always-on-Top Floating Capture Mini-HUD Controller.
 */

const $ = (id) => document.getElementById(id);

function invoke(cmd, args = {}) {
  return window.__TAURI__.core.invoke(cmd, args);
}

function fmtDur(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

let lastStatus = null;

async function refreshHud() {
  try {
    const st = await invoke("get_capture_status");
    lastStatus = st;
    const dot = $("hud-dot");
    dot.classList.remove("is-paused", "is-idle");
    if (!st.active) {
      dot.classList.add("is-idle");
    } else if (st.pause_video || st.pause_audio) {
      dot.classList.add("is-paused");
    }
    $("hud-stats").textContent = `${fmtDur(st.elapsed_seconds)} · ${st.frames_saved}f · ${st.audio_chunks_saved}a`;
    $("hud-vid").textContent = st.pause_video ? "Resume Vid" : "Pause Vid";
    $("hud-vid").classList.toggle("is-paused", Boolean(st.pause_video));
    $("hud-aud").textContent = st.pause_audio ? "Resume Aud" : "Pause Aud";
    $("hud-aud").classList.toggle("is-paused", Boolean(st.pause_audio));
  } catch {
    // ignore transient poll errors
  }
}

$("hud-vid").addEventListener("click", async () => {
  if (!lastStatus?.active) return;
  await invoke("set_capture_pause", {
    request: { pause_video: !lastStatus.pause_video, pause_audio: null, pause_both: null },
  });
  await refreshHud();
});

$("hud-aud").addEventListener("click", async () => {
  if (!lastStatus?.active) return;
  await invoke("set_capture_pause", {
    request: { pause_video: null, pause_audio: !lastStatus.pause_audio, pause_both: null },
  });
  await refreshHud();
});

$("hud-flip").addEventListener("click", async () => {
  if (!lastStatus?.active) return;
  await invoke("mark_manual_page", { note: "Desktop Floating HUD" });
  await refreshHud();
});

$("hud-stop").addEventListener("click", async () => {
  if (lastStatus?.active) {
    await invoke("stop_capture_session");
  }
  await invoke("close_floating_hud");
});

$("hud-hide").addEventListener("click", async () => {
  await invoke("close_floating_hud");
});

refreshHud();
setInterval(refreshHud, 1000);
