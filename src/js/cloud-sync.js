/**
 * Cloud Sync Notes (Beta — Lightweight Supabase REST Client).
 *
 * Pure REST fetch() — zero proprietary SDKs (F-Droid clean).
 * Allows signing in with one Email/Password account and manually Pushing/Pulling
 * `.snote` files (`library/`) and Obsidian `.md` files (`vault/`) to a private
 * per-user folder in a Supabase Storage bucket.
 */

import {
  listLibrarySnotes,
  listObsidianVaultNotes,
  readFileBase64,
  readObsidianVaultNote,
  saveImportedSnoteFile,
  saveObsidianVaultNote,
} from "./bridge.js";

const CLOUD_CFG_KEY = "autonotes.cloud_sync_beta.v1";

const $ = (id) => document.getElementById(id);

function loadCloudConfig() {
  try {
    const raw = localStorage.getItem(CLOUD_CFG_KEY);
    return raw
      ? JSON.parse(raw)
      : { url: "", anon_key: "", bucket: "autonotes-sync", email: "", access_token: "", user_id: "" };
  } catch {
    return { url: "", anon_key: "", bucket: "autonotes-sync", email: "", access_token: "", user_id: "" };
  }
}

function saveCloudConfig(cfg) {
  localStorage.setItem(CLOUD_CFG_KEY, JSON.stringify(cfg));
}

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function renderAuthState(cfg) {
  const statusEl = $("cloud-auth-status");
  if (!statusEl) return;
  const loggedIn = Boolean(cfg.access_token && cfg.user_id);
  statusEl.textContent = loggedIn
    ? `Signed in as ${cfg.email} (Beta manual sync ready)`
    : "Not signed in (100% offline mode)";
  if ($("cloud-push-btn")) $("cloud-push-btn").disabled = !loggedIn;
  if ($("cloud-pull-btn")) $("cloud-pull-btn").disabled = !loggedIn;
  if ($("cloud-signout-btn")) $("cloud-signout-btn").disabled = !loggedIn;
}

async function authRequest(cfg, endpoint, email, password) {
  const base = cfg.url.replace(/\/+$/, "");
  const resp = await fetch(`${base}/auth/v1/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.anon_key,
    },
    body: JSON.stringify({ email, password }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error_description || data.msg || `Auth failed (${resp.status})`);
  }
  return data;
}

export function initCloudSyncUi(showBanner, onAfterPull) {
  if (!$("cloud-sync-card")) return;

  let cfg = loadCloudConfig();
  if ($("cloud-url")) $("cloud-url").value = cfg.url || "";
  if ($("cloud-anon-key")) $("cloud-anon-key").value = cfg.anon_key || "";
  if ($("cloud-bucket")) $("cloud-bucket").value = cfg.bucket || "autonotes-sync";
  if ($("cloud-email")) $("cloud-email").value = cfg.email || "";
  renderAuthState(cfg);

  const readInputs = () => {
    cfg.url = ($("cloud-url")?.value || "").trim();
    cfg.anon_key = ($("cloud-anon-key")?.value || "").trim();
    cfg.bucket = ($("cloud-bucket")?.value || "autonotes-sync").trim() || "autonotes-sync";
    cfg.email = ($("cloud-email")?.value || "").trim();
    saveCloudConfig(cfg);
  };

  $("cloud-signin-btn")?.addEventListener("click", async () => {
    readInputs();
    const password = $("cloud-password")?.value || "";
    if (!cfg.url || !cfg.anon_key || !cfg.email || !password) {
      showBanner("Enter Supabase URL, Anon Key, Email, and Password to sign in.", "warn");
      return;
    }
    try {
      const data = await authRequest(cfg, "token?grant_type=password", cfg.email, password);
      cfg.access_token = data.access_token || "";
      cfg.user_id = data.user?.id || "";
      saveCloudConfig(cfg);
      renderAuthState(cfg);
      showBanner(`Signed in to Cloud Sync (Beta) as ${cfg.email}.`, "ok");
    } catch (err) {
      showBanner(`Cloud Sign In failed: ${err.message || err}`, "err");
    }
  });

  $("cloud-signup-btn")?.addEventListener("click", async () => {
    readInputs();
    const password = $("cloud-password")?.value || "";
    if (!cfg.url || !cfg.anon_key || !cfg.email || password.length < 6) {
      showBanner("Enter Supabase URL, Anon Key, Email, and a 6+ char Password to create an account.", "warn");
      return;
    }
    try {
      const data = await authRequest(cfg, "signup", cfg.email, password);
      if (data.access_token && data.user?.id) {
        cfg.access_token = data.access_token;
        cfg.user_id = data.user.id;
        saveCloudConfig(cfg);
        renderAuthState(cfg);
        showBanner(`Account created and signed in as ${cfg.email}.`, "ok");
      } else {
        showBanner("Account created! Check your email to confirm, then tap Sign In.", "ok");
      }
    } catch (err) {
      showBanner(`Cloud Sign Up failed: ${err.message || err}`, "err");
    }
  });

  $("cloud-signout-btn")?.addEventListener("click", () => {
    cfg.access_token = "";
    cfg.user_id = "";
    saveCloudConfig(cfg);
    renderAuthState(cfg);
    showBanner("Signed out of Cloud Sync (Beta).", "ok");
  });

  $("cloud-push-btn")?.addEventListener("click", async () => {
    if (!cfg.access_token || !cfg.user_id) return;
    const base = cfg.url.replace(/\/+$/, "");
    let uploaded = 0;
    try {
      showBanner("Uploading library .snote & vault .md notes to Cloud Sync (Beta)...", "ok");
      const snotes = await listLibrarySnotes();
      for (const item of snotes) {
        const b64 = await readFileBase64(item.file_path);
        if (!b64) continue;
        const path = `${cfg.user_id}/library/${encodeURIComponent(item.file_name)}`;
        const resp = await fetch(`${base}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${path}`, {
          method: "POST",
          headers: {
            apikey: cfg.anon_key,
            Authorization: `Bearer ${cfg.access_token}`,
            "x-upsert": "true",
            "Content-Type": "application/octet-stream",
          },
          body: b64ToUint8(b64),
        });
        if (resp.ok) uploaded += 1;
      }

      const mdNotes = await listObsidianVaultNotes();
      for (const n of mdNotes) {
        const doc = await readObsidianVaultNote(n.slug);
        const path = `${cfg.user_id}/vault/${encodeURIComponent(doc.slug + ".md")}`;
        const resp = await fetch(`${base}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${path}`, {
          method: "POST",
          headers: {
            apikey: cfg.anon_key,
            Authorization: `Bearer ${cfg.access_token}`,
            "x-upsert": "true",
            "Content-Type": "text/markdown; charset=utf-8",
          },
          body: doc.content,
        });
        if (resp.ok) uploaded += 1;
      }
      showBanner(`Cloud Push complete: uploaded ${uploaded} note(s).`, "ok");
    } catch (err) {
      showBanner(`Cloud Push failed: ${err.message || err}`, "err");
    }
  });

  $("cloud-pull-btn")?.addEventListener("click", async () => {
    if (!cfg.access_token || !cfg.user_id) return;
    const base = cfg.url.replace(/\/+$/, "");
    let pulled = 0;
    try {
      showBanner("Pulling notes from Cloud Sync (Beta)...", "ok");
      for (const folder of ["library", "vault"]) {
        const listResp = await fetch(`${base}/storage/v1/object/list/${encodeURIComponent(cfg.bucket)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: cfg.anon_key,
            Authorization: `Bearer ${cfg.access_token}`,
          },
          body: JSON.stringify({ prefix: `${cfg.user_id}/${folder}`, limit: 200 }),
        });
        if (!listResp.ok) continue;
        const files = await listResp.json();
        for (const f of files || []) {
          if (!f.name || f.name.endsWith("/")) continue;
          const objResp = await fetch(
            `${base}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${cfg.user_id}/${folder}/${encodeURIComponent(f.name)}`,
            {
              headers: {
                apikey: cfg.anon_key,
                Authorization: `Bearer ${cfg.access_token}`,
              },
            }
          );
          if (!objResp.ok) continue;
          if (folder === "library" && f.name.toLowerCase().endsWith(".snote")) {
            const blob = await objResp.blob();
            const fileObj = new File([blob], f.name, { type: "application/zip" });
            await saveImportedSnoteFile(fileObj);
            pulled += 1;
          } else if (folder === "vault" && f.name.toLowerCase().endsWith(".md")) {
            const text = await objResp.text();
            await saveObsidianVaultNote(f.name.replace(/\.md$/i, ""), text);
            pulled += 1;
          }
        }
      }
      if (onAfterPull) await onAfterPull();
      showBanner(`Cloud Pull complete: synced ${pulled} note(s) to this device.`, "ok");
    } catch (err) {
      showBanner(`Cloud Pull failed: ${err.message || err}`, "err");
    }
  });
}
