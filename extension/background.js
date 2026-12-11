"use strict";

/* =========================================================================
   Vocalis Call — service worker (Manifest V3)

   Responsabilidades:
   - manter a sessao da extensao (token do login) em storage.local;
   - observar a aba do WhatsApp Web (probe via content.js) e publicar o
     estado do numero no heartbeat de 15 s;
   - pedir jobs (claim) quando o numero esta 'open' e nenhuma ligacao roda;
   - empurrar state (janela unica de throttle), result e recording;
   - tratar 401 (limpa a sessao) e 403 subscription_inactive (bloqueio).
   ========================================================================= */

const VERSION = chrome.runtime.getManifest().version;

const WA_URL = "https://web.whatsapp.com/";
const WA_PATTERN = "https://web.whatsapp.com/*";
const API_DEFAULT = "http://127.0.0.1:8787";

const HEARTBEAT_MS = 15000;
const PROBE_FRESH_MS = 2500;
const STATE_WINDOW_MS = 1200;
const CLAIM_IDLE_MS = 5000;
const CLAIM_BASE_MS = 2000;
const CLAIM_MAX_BACKOFF_MS = 60000;
const JOB_MAX_MS = 12 * 60 * 1000;
const PREPARE_TIMEOUT_MS = 90 * 1000;
const NO_TAB_GRACE_MS = 8000;
const HANGUP_GRACE_MS = 15000;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const VENDOR_RETRY_MS = 60000;
const KEEPALIVE_ALARM = "vocalis-keepalive";
const MAX_LOG = 40;

const LS_AUTH = "auth";
const LS_SETUP = "setupDone";
const LS_INSTALL = "installId";

const SS_WA = "wa";
const SS_ENGINE = "engine";
const SS_JOB = "job";
const SS_LIVE = "live";
const SS_LOG = "log";
const SS_LAST = "last";
const SS_VENDOR = "vendorStamp";
const SS_STATS = "stats";
const SS_QUICK = "quickError";

const EMPTY_WA = {
  tabId: null,
  phase: "no_tab",
  qr: null,
  phone: null,
  wppReady: false,
  canCall: false,
  mic: "unknown",
  micSetting: "unknown",
  audioActive: false,
  detail: null,
  updatedAt: 0
};

const EMPTY_ENGINE = {
  blocked: null,
  paused: false,
  lastError: null,
  lastHeartbeatAt: 0,
  claimFailures: 0,
  nextClaimAt: 0,
  capacity: 0
};

/* ------------------------------------------------------------------ *
 * storage
 * ------------------------------------------------------------------ */

async function localGet(key) {
  const bag = await chrome.storage.local.get(key);
  return bag[key];
}

async function sessionGet(key) {
  const bag = await chrome.storage.session.get(key);
  return bag[key];
}

async function sessionSet(patch) {
  await chrome.storage.session.set(patch);
}

async function sessionRemove(keys) {
  await chrome.storage.session.remove(keys);
}

async function getAuth() {
  const auth = await localGet(LS_AUTH);
  return auth && auth.token ? auth : null;
}

async function getWa() {
  return (await sessionGet(SS_WA)) || Object.assign({}, EMPTY_WA);
}

async function getEngine() {
  return Object.assign({}, EMPTY_ENGINE, (await sessionGet(SS_ENGINE)) || {});
}

async function setEngine(patch) {
  const next = Object.assign({}, await getEngine(), patch);
  await sessionSet({ [SS_ENGINE]: next });
  return next;
}

async function getJob() {
  const rec = await sessionGet(SS_JOB);
  return rec && rec.job ? rec : null;
}

async function clearJob() {
  await sessionRemove(SS_JOB);
}

async function getLive() {
  return (await sessionGet(SS_LIVE)) || null;
}

async function writeLive(obj) {
  await sessionSet({ [SS_LIVE]: obj });
  return obj;
}

async function patchLive(patch) {
  const cur = (await getLive()) || {};
  return writeLive(Object.assign({}, cur, patch, { updatedAt: Date.now() }));
}

async function getLast() {
  return (await sessionGet(SS_LAST)) || null;
}

async function getLog() {
  const log = await sessionGet(SS_LOG);
  return Array.isArray(log) ? log : [];
}

async function addLog(text, kind) {
  const entry = { at: Date.now(), text: String(text).slice(0, 300), kind: kind || "info" };
  const log = await getLog();
  log.unshift(entry);
  await sessionSet({ [SS_LOG]: log.slice(0, MAX_LOG) });
}

/* ------------------------------------------------------------------ *
 * identidade / helpers
 * ------------------------------------------------------------------ */

async function installId() {
  let id = await localGet(LS_INSTALL);
  if (!id) {
    id = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
    await chrome.storage.local.set({ [LS_INSTALL]: id });
  }
  return id;
}

async function workerId() {
  return "ext-" + (await installId());
}

function browserName() {
  const ua = navigator.userAgent || "";
  if (ua.includes("Edg/")) return "Edge";
  if (ua.includes("OPR/")) return "Opera";
  if (ua.includes("Brave")) return "Brave";
  return "Chrome";
}

function normalizeApiUrl(raw) {
  let value = String(raw || API_DEFAULT).trim();
  if (!value) value = API_DEFAULT;
  if (!/^https?:\/\//i.test(value)) value = "http://" + value;
  value = value.replace(/\/+$/, "");
  return value.replace(/\/api$/i, "");
}

function clampInt(value, lo, hi) {
  const n = Math.round(Number(value) || 0);
  return Math.min(Math.max(n, lo), hi);
}

function toBase64(bytes) {
  const chunk = 0x8000;
  let out = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

function isImageData(value) {
  return typeof value === "string" && /^data:image\//.test(value);
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code || null;
  }
}

function unwrap(payload) {
  if (payload && typeof payload === "object") {
    const enveloped = (payload.ok === true || payload.success === true) && payload.data && typeof payload.data === "object";
    if (enveloped) return payload.data;
  }
  return payload && typeof payload === "object" ? payload : {};
}

async function api(path, body) {
  const auth = await getAuth();
  if (!auth) throw new ApiError(401, "Sem sessão da extensão.", "no_auth");
  let res;
  try {
    res = await fetch(auth.apiUrl + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + auth.token
      },
      body: JSON.stringify(body || {})
    });
  } catch (err) {
    throw new ApiError(0, "Não foi possível falar com o servidor do Vocalis Call.", "network");
  }
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || "Erro " + res.status, data && data.code);
  }
  return unwrap(data);
}

async function apiGet(path) {
  const auth = await getAuth();
  if (!auth) throw new ApiError(401, "Sem sessão da extensão.", "no_auth");
  let res;
  try {
    res = await fetch(auth.apiUrl + path, {
      method: "GET",
      headers: { authorization: "Bearer " + auth.token }
    });
  } catch (err) {
    throw new ApiError(0, "Não foi possível falar com o servidor do Vocalis Call.", "network");
  }
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || "Erro " + res.status, data && data.code);
  }
  return unwrap(data);
}

const STATS_TTL_MS = 30000;
let statsInflight = null;

async function getStats() {
  const cached = await sessionGet(SS_STATS);
  if (cached && Date.now() - (cached.at || 0) < STATS_TTL_MS) return cached.data;

  if (statsInflight) return statsInflight;
  statsInflight = (async () => {
    try {
      const summary = await apiGet("/api/app/dashboard/summary");
      const k = (summary && summary.kpis) || {};
      const stats = {
        callsToday: Number(k.calls_today) || 0,
        answeredRate: Number(k.answered_rate) || 0,
        listenedRate: Number(k.listened_rate) || 0,
        made: Number(k.calls_made) || 0,
        notMade: Number(k.calls_not_made) || 0,
        queue: Number(k.queue_pending) || 0,
        score: Number(k.score) || 0,
        grade: k.score_grade || ""
      };
      await sessionSet({ [SS_STATS]: { at: Date.now(), data: stats } });
      return stats;
    } catch (err) {
      return cached ? cached.data : null;
    } finally {
      statsInflight = null;
    }
  })();
  return statsInflight;
}

function loginText(err) {
  const code = err && err.code;
  const status = err && err.status;
  if (code === "invalid_credentials" || status === 401) return "E-mail ou senha incorretos.";
  if (code === "invalid_request" || status === 400) return "Informe um e-mail válido e a senha.";
  if (code === "too_many_attempts" || status === 429) return "Muitas tentativas seguidas. Aguarde alguns minutos.";
  if (code === "sem_assinatura") return "Esta conta nao esta liberada. Fale com o responsavel pelo painel.";
  if (code === "conta_desativada") return "Esta conta esta desativada.";
  if (code === "network" || status === 0) return "Sem conexão com o servidor do Vocalis Call. Confira o endereço e se o servidor está no ar.";
  if (status === 404) return "O servidor respondeu 404. Confira a URL (ex.: http://127.0.0.1:8787).";
  if (status >= 500) return "O servidor do Vocalis Call está com problema agora. Tente de novo em instantes.";
  if (err && err.message && !/^HTTP \d+$|^Erro \d+$/.test(err.message)) return err.message;
  return "Não foi possível entrar. Tente de novo.";
}

async function loginRequest(email, password, apiUrl) {
  let res;
  try {
    res = await fetch(apiUrl + "/api/extension/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: email,
        password: password,
        install_id: await installId(),
        browser: browserName(),
        version: VERSION
      })
    });
  } catch (err) {
    throw new ApiError(0, "Não foi possível falar com o servidor do Vocalis Call.", "network");
  }
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || "Erro " + res.status, data && data.code);
  }
  const payload = unwrap(data);
  if (!payload.token) throw new ApiError(res.status, "O servidor não devolveu o token da extensão.", "bad_response");
  return payload;
}

async function handleApiError(err) {
  const status = err && err.status;
  if (status === 401) {
    await chrome.storage.local.remove(LS_AUTH);
    await sessionRemove([SS_JOB, SS_LIVE]);
    await setEngine({ blocked: null, paused: false, lastError: "Sua sessão terminou. Entre de novo.", lastHeartbeatAt: 0, capacity: 0 });
    await addLog("Sessão encerrada pelo servidor. Entre de novo.", "bad");
    return;
  }
  if (status === 403 && err.code === "subscription_inactive") {
    await setEngine({ blocked: "Esta conta foi bloqueada pelo servidor.", lastError: null, capacity: 0 });
    await addLog("Conta bloqueada: o servidor recusou este número.", "bad");
    return;
  }
  if (status !== 0) await setEngine({ lastError: err && err.message ? err.message : String(err) });
}

/* ------------------------------------------------------------------ *
 * aba do WhatsApp Web
 * ------------------------------------------------------------------ */

async function findWaTab() {
  const tabs = await chrome.tabs.query({ url: WA_PATTERN });
  if (!tabs.length) return null;
  const wa = await getWa();
  const remembered = tabs.find((tab) => tab.id === wa.tabId);
  return remembered || tabs.find((tab) => tab.active) || tabs[0];
}

async function ensureWaTab(focus) {
  const existing = await findWaTab();
  if (existing && existing.id != null) {
    if (focus) {
      await chrome.tabs.update(existing.id, { active: true }).catch(() => {});
      if (existing.windowId != null) await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    }
    await sessionSet({ [SS_WA]: Object.assign(await getWa(), { tabId: existing.id }) });
    return existing;
  }
  const created = await chrome.tabs.create({ url: WA_URL, active: true });
  await sessionSet({ [SS_WA]: Object.assign({}, EMPTY_WA, { tabId: created.id || null, phase: "loading", updatedAt: Date.now() }) });
  return created;
}

async function injectAssets(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["early.js"], world: "MAIN" }).catch(() => {});
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).catch(() => {});
  await chrome.scripting.executeScript({ target: { tabId }, files: ["page.js"], world: "MAIN" }).catch(() => {});
}

async function vendorLoaded(tabId) {
  try {
    const [hit] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => typeof window.WPP !== "undefined"
    });
    return !!(hit && hit.result);
  } catch (err) {
    return null;
  }
}

async function ensureVendor(tabId) {
  const loaded = await vendorLoaded(tabId);
  if (loaded !== false) return;
  const bag = await chrome.storage.session.get(SS_VENDOR);
  const stamps = bag[SS_VENDOR] || {};
  if (Date.now() - (stamps[tabId] || 0) < VENDOR_RETRY_MS) return;
  stamps[tabId] = Date.now();
  await chrome.storage.session.set({ [SS_VENDOR]: stamps });
  await chrome.scripting.executeScript({ target: { tabId }, files: ["vendor/wppconnect-wa.js"], world: "MAIN" }).catch((err) => {
    console.warn("[vocalis] falha ao injetar o wa-js", err);
  });
  await addLog("Motor do WhatsApp injetado na aba aberta.", "warn");
}

async function clearVendorStamp(tabId) {
  const bag = await chrome.storage.session.get(SS_VENDOR);
  const stamps = bag[SS_VENDOR] || {};
  if (!(tabId in stamps)) return;
  delete stamps[tabId];
  await chrome.storage.session.set({ [SS_VENDOR]: stamps });
}

const PHASE_TEXT = {
  no_tab: "Aba do WhatsApp Web fechada.",
  loading: "Carregando o WhatsApp Web…",
  connecting: "Conectando ao WhatsApp Web…",
  qr: "WhatsApp Web aguardando a leitura do QR.",
  blocked: "O WhatsApp Web pediu atualização do navegador.",
  open: "WhatsApp Web conectado."
};

async function saveWa(patch) {
  const prev = await getWa();
  const next = Object.assign({}, prev, patch, { updatedAt: Date.now() });
  if (next.phase !== "qr") next.qr = null;
  await sessionSet({ [SS_WA]: next });
  if (prev.phase !== next.phase) await addLog(PHASE_TEXT[next.phase] || next.phase, next.phase === "open" ? "ok" : "info");
  return next;
}

async function probeWa() {
  const tab = await findWaTab();
  if (!tab || tab.id == null) {
    return saveWa({
      tabId: null,
      phase: "no_tab",
      qr: null,
      phone: null,
      wppReady: false,
      canCall: false,
      audioActive: false,
      detail: "Abra o WhatsApp Web para conectar o número."
    });
  }
  if (tab.status === "loading") {
    return saveWa({ tabId: tab.id, phase: "loading", qr: null, wppReady: false, canCall: false, audioActive: false, detail: "Carregando a aba." });
  }

  let probe = null;
  try {
    probe = await chrome.tabs.sendMessage(tab.id, { type: "probe" });
  } catch (err) {
    await injectAssets(tab.id);
    return saveWa({
      tabId: tab.id,
      phase: "loading",
      qr: null,
      wppReady: false,
      canCall: false,
      detail: "Conectando à aba do WhatsApp Web."
    });
  }

  const dom = (probe && probe.dom) || { phase: "connecting" };
  const page = (probe && probe.page) || null;

  let phase = "connecting";
  if (dom.phase === "qr") phase = "qr";
  else if (dom.phase === "blocked") phase = "blocked";
  else if (dom.phase === "open") phase = "open";

  if (phase === "open" && page && page.wpp === false) await ensureVendor(tab.id);

  const saved = await saveWa({
    tabId: tab.id,
    phase: phase,
    qr: phase === "qr" && isImageData(dom.qr) ? dom.qr : null,
    phone: (page && page.phone) || null,
    name: (page && page.name) || null,
    device: (page && page.device) || null,
    wid: (page && page.wid) || null,
    wppReady: phase === "open" && !!(page && page.ready),
    canCall: !!(page && page.canCall),
    mic: (page && page.mic) || "unknown",
    micSetting: (page && page.mic) || "unknown",
    audioActive: !!(page && page.audioActive),
    inboundHook: !!(page && page.inboundHook),
    diag: probe && probe.quick ? JSON.stringify(probe.quick).slice(0, 380) : "",
    detail: (page && page.detail) || (phase === "qr" ? "Leia o QR na aba do WhatsApp Web." : null)
  });

  if (phase === "open") {
    chrome.tabs
      .sendMessage(tab.id, { type: "banner", show: !saved.audioActive })
      .catch(() => {});
  }
  return saved;
}

function numberState(wa) {
  let status = "connecting";
  let error = null;
  if (wa.phase === "open") status = wa.wppReady ? "open" : "connecting";
  else if (wa.phase === "qr") status = "qr";
  else if (wa.phase === "blocked") {
    status = "blocked";
    error = "O WhatsApp Web pediu para atualizar o navegador.";
  } else if (wa.phase === "no_tab") status = "offline";
  else status = "connecting";

  return {
    status: status,
    qr: status === "qr" ? wa.qr || null : null,
    phone: wa.phone || null,
    name: wa.name || null,
    device: wa.device || null,
    wid: wa.wid || null,
    diag: wa.diag || "",
    error: error
  };
}

/* ------------------------------------------------------------------ *
 * heartbeat
 * ------------------------------------------------------------------ */

async function heartbeat(wa) {
  const auth = await getAuth();
  if (!auth) return;
  const engine = await getEngine();
  const st = numberState(wa);

  if (!auth.numberId) {
    await setEngine({ capacity: 0, lastHeartbeatAt: Date.now(), lastError: "Nenhum número associado à extensão. Crie um número no painel do Vocalis Call." });
    return;
  }

  const busy = !!(await getJob());
  const capacity = st.status === "open" && !busy && !engine.blocked && !engine.paused ? 1 : 0;

  const body = {
    worker_id: await workerId(),
    kind: "user",
    version: VERSION,
    capacity: capacity,
    numbers: [
      {
        id: auth.numberId,
        status: st.status,
        qr: st.qr,
        phone: st.phone,
        name: st.name,
        device: st.device,
        wid: st.wid,
        error: st.error,
        inbound_hook: st.inboundHook ? 1 : 0,
        diag: [st.diag || "", await quickDiag()].filter(Boolean).join(" | ").slice(0, 380)
      }
    ]
  };

  try {
    const res = await api("/api/internal/worker/heartbeat", body);
    await setEngine({
      blocked: null,
      capacity: capacity,
      lastHeartbeatAt: Date.now()
    });
    await applyNumberActions(res && res.numbers);
    const rebound = res && res.number_id ? Number(res.number_id) : 0;
    if (rebound && Number(auth.numberId) !== rebound) {
      await chrome.storage.local.set({ [LS_AUTH]: Object.assign({}, auth, { numberId: rebound }) });
      await addLog("WhatsApp religado ao painel (numero " + rebound + ").", "ok");
    }
  } catch (err) {
    await handleApiError(err);
  }
}

async function applyNumberActions(actions) {
  if (!Array.isArray(actions) || !actions.length) return;
  const auth = await getAuth();
  if (!auth) return;
  for (const item of actions) {
    if (!item) continue;
    if (Number(item.id) !== Number(auth.numberId)) continue;
    if (item.action === "connect") {
      await setEngine({ paused: false });
      await ensureWaTab(true).catch(() => {});
      await addLog("O painel pediu para conectar este número.", "info");
    } else if (item.action === "disconnect") {
      await setEngine({ paused: true });
      await addLog("O painel pausou este número.", "warn");
    }
  }
}

/* ------------------------------------------------------------------ *
 * claim
 * ------------------------------------------------------------------ */

let claiming = false;

function canWork(wa) {
  return wa.phase === "open" && wa.wppReady === true;
}

async function maybeClaim(wa) {
  const auth = await getAuth();
  if (!auth || !auth.numberId) return;
  const engine = await getEngine();
  if (engine.blocked || engine.paused) return;
  if (claiming) return;
  if (Date.now() < (engine.nextClaimAt || 0)) return;
  if (!canWork(wa)) return;
  if (await getJob()) return;

  claiming = true;
  try {
    const res = await api("/api/internal/worker/claim", {
      worker_id: await workerId(),
      number_ids: [auth.numberId]
    });
    await setEngine({
      claimFailures: 0,
      nextClaimAt: Date.now() + Math.max(CLAIM_IDLE_MS, Number(res && res.next_dial_in_ms) || 0)
    });
    if (res && res.next_dial_in_ms) armTick(Number(res.next_dial_in_ms) + 250);
    const job = res && res.job;
    if (job && job.id != null) await startJob(job);
  } catch (err) {
    const failures = Math.min(6, ((await getEngine()).claimFailures || 0) + 1);
    const wait = Math.min(CLAIM_MAX_BACKOFF_MS, CLAIM_BASE_MS * Math.pow(2, failures - 1));
    const delay = wait + Math.floor(Math.random() * 750);
    await setEngine({ claimFailures: failures, nextClaimAt: Date.now() + delay });
    const transient = err.status === 0 || err.status === 429 || err.status >= 500;
    if (transient) {
      await addLog("Servidor ocupado (" + (err.status || "rede") + "). Nova tentativa em " + Math.round(delay / 1000) + "s.", "warn");
    }
    await handleApiError(err);
  } finally {
    claiming = false;
  }
}

/* ------------------------------------------------------------------ *
 * state — janela unica para TODOS os envios
 * ------------------------------------------------------------------ */

const MANDATORY_PHASES = { connected: true, ended: true };

async function emitState(phase, data, opts) {
  const rec = await getJob();
  if (!rec) return;
  const jobId = rec.job.id;
  const extra = data || {};
  const options = opts || {};
  const now = Date.now();

  const patch = {
    phase: phase || extra.phase || null,
    answeredAt: extra.answeredAt != null ? extra.answeredAt : null,
    audioMs: extra.audioMs != null ? extra.audioMs : null,
    audioPosMs: extra.audioPosMs != null ? extra.audioPosMs : null,
    result: extra.result != null ? extra.result : null,
    tick: extra.tick === true || options.tick === true
  };

  const mandatory =
    options.force === true ||
    (patch.phase && MANDATORY_PHASES[patch.phase] === true) ||
    patch.result != null;

  if (!mandatory && now - (rec.lastPushAt || 0) < STATE_WINDOW_MS) {
    rec.pending = Object.assign({}, rec.pending || {}, patch);
    await sessionSet({ [SS_JOB]: rec });
    return;
  }

  rec.pending = null;
  rec.lastPushAt = now;
  if (patch.phase) rec.lastPhase = patch.phase;
  await sessionSet({ [SS_JOB]: rec });

  await postState(jobId, patch);
}

async function postState(jobId, patch) {
  const live = (await getLive()) || {};
  const body = {
    phase: patch.phase || live.phase || null,
    answeredAt: patch.answeredAt != null ? patch.answeredAt : live.answeredAt || null,
    audioMs: patch.audioMs != null ? patch.audioMs : live.audioMs || 0,
    audioPosMs: patch.audioPosMs != null ? patch.audioPosMs : live.audioPosMs || 0,
    result: patch.result != null ? patch.result : live.result || null,
    tick: patch.tick === true && !(patch.phase && MANDATORY_PHASES[patch.phase] === true)
  };
  try {
    const res = await api("/api/internal/worker/jobs/" + jobId + "/state", body);
    if (res && res.hangup === true) await requestHangup();
  } catch (err) {
    if (err.status === 404) {
      await finishJob(jobId, { result: "error", error: "O servidor não encontrou este job.", ringMs: 0, listenedMs: 0, audioMs: 0 }, { requeue: false });
      return;
    }
    await handleApiError(err);
  }
}

async function postPhoto(msg) {
  try {
    const phone = String((msg && msg.phone) || "").replace(/\D/g, "");
    const url = String((msg && msg.url) || "");
    if (!phone || !/^https?:\/\//i.test(url)) return;
    const res = await api("/api/internal/worker/photo", {
      jobId: msg.jobId || null,
      phone: phone,
      url: url
    });
    // guarda a foto no job em curso para a tela de ligacao mostrar na hora
    if (!res || !res.ok || !res.photo) return;
    const rec = await getJob();
    if (!rec || !rec.job || !rec.job.contact) return;
    if (msg.jobId && rec.job.id !== msg.jobId) return;
    rec.job.contact.photo = res.photo;
    await sessionSet({ [SS_JOB]: rec });
  } catch (err) {
    /* silencioso: foto e enfeite, nao pode travar a fila */
  }
}

async function flushPendingState() {
  const rec = await getJob();
  if (!rec || !rec.pending) return;
  if (Date.now() - (rec.lastPushAt || 0) < STATE_WINDOW_MS) return;
  const pending = rec.pending;
  await emitState(pending.phase, pending, { tick: pending.tick === true });
}

/* ------------------------------------------------------------------ *
 * audio
 * ------------------------------------------------------------------ */

async function fetchAudioDataUrl(audio) {
  const auth = await getAuth();
  if (!auth) throw new Error("Sessão encerrada.");
  let url = String(audio.url || "");
  if (!/^https?:\/\//i.test(url)) url = auth.apiUrl + (url.startsWith("/") ? url : "/" + url);
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    throw new Error("Endereço de áudio inválido.");
  }
  if (!parsed.searchParams.get("token")) parsed.searchParams.set("token", auth.token);

  let res;
  try {
    res = await fetch(parsed.toString());
  } catch (err) {
    throw new Error("Não foi possível baixar o áudio da ligação.");
  }
  if (!res.ok) throw new Error("Não foi possível baixar o áudio da ligação (HTTP " + res.status + ").");
  const buffer = await res.arrayBuffer();
  if (!buffer.byteLength) throw new Error("O áudio da ligação está vazio.");
  if (buffer.byteLength > MAX_AUDIO_BYTES) throw new Error("O áudio é grande demais para a extensão.");

  const mime = String(audio.mime || res.headers.get("content-type") || "audio/mpeg").split(";")[0].trim() || "audio/mpeg";
  return "data:" + mime + ";base64," + toBase64(new Uint8Array(buffer));
}

/* ------------------------------------------------------------------ *
 * resposta automatica (quem ligou e respondeu)
 * ------------------------------------------------------------------ */

const AUTO_REPLY_INFLIGHT = new Set();
const AUTO_REPLY_SKIP_AT = new Map();

const REASON_TEXT = {
  disabled: "Resposta automatica desligada no painel.",
  group: "Mensagem de grupo: nao responde.",
  unknown_contact: "Contato fora da base: nao responde.",
  not_called: "Contato nao foi chamado por voce: nao responde.",
  duplicate: "Mensagem repetida do mesmo contato: ja respondeu.",
  recent: "Ja respondeu este contato dentro do intervalo.",
  empty: "Sem mensagem, audio ou PDF configurado."
};

async function noteInboundSkip(chatId, reason, text) {
  const key = chatId + "|" + reason;
  const now = Date.now();
  if (now - (AUTO_REPLY_SKIP_AT.get(key) || 0) < 5 * 60 * 1000) return;
  AUTO_REPLY_SKIP_AT.set(key, now);
  if (AUTO_REPLY_SKIP_AT.size > 120) AUTO_REPLY_SKIP_AT.clear();
  await addLog("Nao respondeu " + chatId.split("@")[0] + ": " + text, "warn");
}

async function handleInbound(payload) {
  const chatId = String((payload && payload.chatId) || "");
  if (!chatId) return { ok: false, error: "Conversa sem identificador." };
  if (AUTO_REPLY_INFLIGHT.has(chatId)) return { ok: true, replied: false, reason: "inflight" };

  let logId = null;
  AUTO_REPLY_INFLIGHT.add(chatId);
  try {
    const res = await api("/api/internal/worker/inbound", {
      chat_id: chatId,
      phone: (payload && payload.phone) || ""
    });
    const reply = res && res.reply;
    if (!reply) {
      const reason = (res && res.reason) || "no_reply";
      const why = REASON_TEXT[reason];
      if (why) await noteInboundSkip(chatId, reason, why);
      return { ok: true, replied: false, reason: reason };
    }
    logId = reply.log_id || null;

    const tab = await findWaTab();
    if (!tab || tab.id == null) throw new Error("A aba do WhatsApp Web foi fechada.");

    let audio = null;
    let document = null;
    if (reply.audio) {
      audio = Object.assign({}, reply.audio, { dataUrl: await fetchAudioDataUrl(reply.audio) });
    }
    if (reply.document) {
      document = Object.assign({}, reply.document, { dataUrl: await fetchAudioDataUrl(reply.document) });
    }

    const answer = await sendInTab(tab.id, {
      chatId: chatId,
      text: reply.text || "",
      delayMs: Number(reply.delay_ms) || 0,
      audio: audio,
      document: document
    });
    if (!answer || answer.ok === false) throw new Error((answer && answer.error) || "O WhatsApp não confirmou o envio.");

    if (logId) await reportInbound(logId, true, "");
    await addLog("Resposta automatica enviada para " + (reply.name || chatId.split("@")[0]) + ".", "ok");
    return { ok: true, replied: true, sent: (answer && answer.sent) || [] };
  } catch (err) {
    const message = (err && err.message) || String(err);
    if (logId) await reportInbound(logId, false, message);
    await addLog("Falha na resposta automatica: " + message, "warn");
    return { ok: false, error: message };
  } finally {
    AUTO_REPLY_INFLIGHT.delete(chatId);
  }
}

async function reportInbound(logId, ok, error) {
  try {
    await api("/api/internal/worker/inbound-result", { log_id: logId, ok: ok, error: error || "" });
  } catch (err) {
    /* sem rede: o painel mostra a resposta como pendente */
  }
}

/* ------------------------------------------------------------------ *
 * mensagem rapida manual: manda o audio configurado na conversa aberta
 * ------------------------------------------------------------------ */

async function quickReplyInfo() {
  try {
    const cfg = await apiGet("/api/app/autoreply");
    const audio = cfg && cfg.audio;
    const document = cfg && cfg.document;
    const text = String((cfg && cfg.config && cfg.config.text) || "").trim();
    let label = "";
    if (audio && audio.url) label = document && document.url ? "Enviar áudio + PDF" : "Enviar áudio";
    else if (document && document.url) label = "Enviar PDF";
    else if (text) label = "Enviar mensagem";
    return {
      ok: true,
      audio: audio && audio.url ? String(audio.name || "Audio") : "",
      document: document && document.url ? String(document.name || "Documento") : "",
      label: label
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Sem resposta do servidor." };
  }
}

async function quickDiag() {
  try {
    const err = await sessionGet(SS_QUICK);
    if (!err || !err.text) return "";
    const mins = Math.max(0, Math.round((Date.now() - Number(err.at || 0)) / 60000));
    return "quick:" + String(err.text).slice(0, 120).replace(/\s+/g, " ") +
      " (" + (mins < 1 ? "agora" : mins + "min") + ")";
  } catch (e) {
    return "";
  }
}

async function quickFail(message) {
  const text = String(message || "falhou").slice(0, 200);
  await sessionSet({ [SS_QUICK]: { text: text, at: Date.now() } });
  await addLog("Mensagem rápida: " + text, "warn");
  return { ok: false, error: text };
}

/* ------------------------------------------------------------------ *
 * envio de mensagem pela aba (script proprio, nao depende do page.js
 * que pode estar velho quando a extensao e recarregada sem F5)
 * ------------------------------------------------------------------ */

async function sendInTab(tabId, payload) {
  await chrome.scripting
    .executeScript({ target: { tabId }, files: ["send.js"], world: "MAIN" })
    .catch(() => {});
  let hit = null;
  try {
    [hit] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: (data) => {
        if (typeof window.__vocalisSend !== "function") {
          return { ok: false, error: "o script de envio não carregou nesta aba." };
        }
        return window.__vocalisSend(data);
      },
      args: [payload]
    });
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
  const out = hit && hit.result;
  if (!out) return { ok: false, error: "o WhatsApp não respondeu ao envio." };
  return out;
}

async function activeChatInTab(tabId) {
  try {
    const [hit] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        try {
          const W = window.WPP;
          if (!W || !W.chat) return null;
          let chat = null;
          if (typeof W.chat.getActiveChat === "function") chat = W.chat.getActiveChat();
          if (!chat) {
            const store = W.whatsapp && W.whatsapp.ChatStore;
            const list = store && typeof store.getModelsArray === "function"
              ? store.getModelsArray()
              : store && typeof store.map === "function" ? store.map((c) => c) : null;
            chat = (list || []).find((c) => c && c.active) || null;
          }
          const id = chat && chat.id && (chat.id._serialized || chat.id);
          return id ? String(id) : null;
        } catch (err) {
          return null;
        }
      }
    });
    const id = hit && hit.result;
    return id ? String(id) : null;
  } catch (err) {
    return null;
  }
}

async function activeChatIdOf(tabId) {
  const first = await activeChatInTab(tabId);
  if (first) return first;
  // a conversa pode estar abrindo: uma segunda leitura resolve
  await new Promise((done) => setTimeout(done, 700));
  return await activeChatInTab(tabId);
}

async function sendQuickReply() {
  try {
    const cfg = await apiGet("/api/app/autoreply");
    const audio = cfg && cfg.audio;
    const document = cfg && cfg.document;
    const text = String((cfg && cfg.config && cfg.config.text) || "").trim();
    const hasAudio = !!(audio && audio.url);
    const hasDoc = !!(document && document.url);
    if (!hasAudio && !hasDoc && !text) {
      return await quickFail("nada configurado em Responder (texto, áudio ou PDF).");
    }
    const tab = await findWaTab();
    if (!tab || tab.id == null) {
      return await quickFail("a aba do WhatsApp Web não está aberta.");
    }
    const chatId = await activeChatIdOf(tab.id);
    if (!chatId) {
      return await quickFail("nenhuma conversa aberta no WhatsApp Web.");
    }

    let audioPayload = null;
    let documentPayload = null;
    if (hasAudio) audioPayload = Object.assign({}, audio, { dataUrl: await fetchAudioDataUrl(audio) });
    if (hasDoc) documentPayload = Object.assign({}, document, { dataUrl: await fetchAudioDataUrl(document) });

    const answer = await sendInTab(tab.id, {
      chatId: chatId,
      text: text,
      delayMs: 0,
      audio: audioPayload,
      document: documentPayload
    });
    if (!answer || answer.ok === false) {
      throw new Error((answer && answer.error) || "o WhatsApp não confirmou o envio.");
    }
    await sessionSet({ [SS_QUICK]: null });
    await addLog("Mensagem enviada para " + chatId.split("@")[0] + ".", "ok");
    return { ok: true, sent: (answer && answer.sent) || [] };
  } catch (err) {
    return await quickFail((err && err.message) || String(err));
  }
}

/* ------------------------------------------------------------------ *
 * mensagens pos-ligacao (outbox vindo das post_rules da campanha)
 * ------------------------------------------------------------------ */

let outboxBusy = false;

async function flushOutbox(wa) {
  if (outboxBusy) return;
  if (!canWork(wa)) return;
  if (await getJob()) return;
  const auth = await getAuth();
  if (!auth || !auth.numberId) return;
  const engine = await getEngine();
  if (engine.blocked || engine.paused) return;

  const tab = await findWaTab();
  if (!tab || tab.id == null) return;

  outboxBusy = true;
  try {
    const res = await api("/api/internal/worker/outbox/claim", { worker_id: await workerId() });
    const list = (res && res.messages) || [];
    for (const item of list) {
      const phone = String(item.phone || "").replace(/\D/g, "");
      const rawChat = String(item.chat_id || "");
      // conversa @lid nao e um destino valido para envio: o telefone manda
      const target = rawChat && !/@lid/i.test(rawChat) ? rawChat : (phone ? phone + "@c.us" : rawChat);
      try {
        if (!target) throw new Error("Mensagem sem telefone de destino.");
        const chatId = String(target).includes("@") ? String(target) : String(target) + "@c.us";
        const answer = await sendInTab(tab.id, { chatId: chatId, text: item.text });
        if (!answer || answer.ok === false) throw new Error((answer && answer.error) || "O WhatsApp nao confirmou o envio.");
        await api("/api/internal/worker/outbox/" + item.id + "/result", { ok: true });
        await addLog("Mensagem pos-ligacao enviada para " + String(target).split("@")[0] + ".", "ok");
      } catch (err) {
        const message = (err && err.message) || String(err);
        await api("/api/internal/worker/outbox/" + item.id + "/result", { ok: false, error: message }).catch(() => {});
        await addLog("Falha na mensagem pos-ligacao: " + message, "warn");
      }
    }
  } catch (err) {
    /* sem rede: tenta no proximo tick */
  } finally {
    outboxBusy = false;
  }
}

/* ------------------------------------------------------------------ *
 * resultados
 * ------------------------------------------------------------------ */

const RESULT_MAP = {
  listened_full: "listened",
  hung_up_during_audio: "partial",
  answered_no_audio: "answered",
  answered: "answered",
  talked: "talked",
  no_answer: "no_answer",
  rejected: "busy",
  canceled_by_user: "hangup_panel",
  hangup_panel: "hangup_panel",
  not_on_whatsapp: "not_on_whatsapp",
  error: "error"
};

const RESULT_LABEL = {
  listened: "Ouviu o áudio inteiro",
  partial: "Desligou no meio do áudio",
  answered: "Atendeu (sem áudio)",
  no_answer: "Não atendeu",
  busy: "Recusou / ocupado",
  not_on_whatsapp: "Número sem WhatsApp",
  talked: "Conversou (ao vivo)",
  hangup_panel: "Desligada pelo painel",
  error: "Erro"
};

function mapResult(result) {
  const key = String(result || "").trim();
  if (RESULT_LABEL[key]) return key;
  return RESULT_MAP[key] || "error";
}

function resultLabel(result) {
  return RESULT_LABEL[result] || "Sem resultado";
}

const RETRY_PATTERN = /recarreg|reload|navigation|Target page|Execution context|Another call is already being started|call_start_in_progress|não iniciou a chamada|ainda não terminou de conectar|oferec|offer/i;

function shouldRequeue(outcome) {
  if (!outcome) return false;
  if (outcome.retry === true) return true;
  if (outcome.result !== "error") return false;
  return RETRY_PATTERN.test(String(outcome.error || ""));
}

/* ------------------------------------------------------------------ *
 * job
 * ------------------------------------------------------------------ */

const finishing = new Set();

async function startJob(job) {
  const startedAt = Date.now();
  const rec = { job: job, startedAt: startedAt, lastPushAt: 0, lastPhase: null, pending: null };
  await sessionSet({ [SS_JOB]: rec });

  const contact = job.contact || {};
  await writeLive({
    jobId: job.id,
    phase: "preparing",
    contact: { name: contact.name || "", phone: contact.phone || "" },
    campaign: job.campaign ? { id: job.campaign.id, name: job.campaign.name || "" } : null,
    live: job.live === true,
    audioMs: Number(job.audio && job.audio.duration_ms) || 0,
    answeredAt: null,
    audioPosMs: 0,
    ringMs: 0,
    result: null,
    error: null,
    hangupRequested: false,
    startedAt: startedAt,
    updatedAt: startedAt
  });

  await addLog("Ligação iniciada para " + (contact.phone || "contato") + (job.campaign && job.campaign.name ? " · " + job.campaign.name : ""), "info");
  await emitState("preparing", { tick: false }, { force: true });

  try {
    const tab = await findWaTab();
    if (!tab || tab.id == null) throw new Error("A aba do WhatsApp Web foi fechada.");

    const audioDataUrl = !job.live && job.audio && job.audio.url ? await fetchAudioDataUrl(job.audio) : "";
    const chatId = job.chat_id || contact.phone || null;
    const prefs = (await localGet("vocalis.settings")) || {};

    await chrome.tabs.sendMessage(tab.id, {
      type: "call",
      jobId: job.id,
      opts: {
        chatId: chatId,
        phone: contact.phone || null,
        audioDataUrl: audioDataUrl,
        ringMs: Number(job.ring_ms) || 25000,
        live: job.live === true,
        checkExists: true,
        isVideo: false,
        record: job.record === true,
        // ouvir junto: o áudio da campanha também toca no computador
        monitor: prefs.monitor !== false,
        monitorLevel: Number(prefs.monitorLevel) || 0.85
      }
    });
  } catch (err) {
    await finishJob(job.id, {
      result: "error",
      error: err && err.message ? err.message : String(err),
      ringMs: 0,
      listenedMs: 0,
      audioMs: 0,
      chatId: job.chat_id || (job.contact && job.contact.phone) || null
    }, { requeue: true });
  }
}

async function onCallLive(jobId, snap) {
  const rec = await getJob();
  if (!rec || rec.job.id !== jobId || !snap) return;
  await patchLive({
    phase: snap.phase || "dialing",
    answeredAt: snap.answeredAt != null ? snap.answeredAt : null,
    audioMs: snap.audioMs != null ? snap.audioMs : null,
    audioPosMs: snap.audioPosMs != null ? snap.audioPosMs : null,
    ringMs: snap.ringMs != null ? snap.ringMs : null
  });
  await emitState(snap.phase, {
    answeredAt: snap.answeredAt,
    audioMs: snap.audioMs,
    audioPosMs: snap.audioPosMs
  }, { tick: true });
}

async function onCallDone(jobId, outcome) {
  const safe = outcome || { result: "error", error: "A página não devolveu o resultado da ligação." };
  await finishJob(jobId, safe, { requeue: shouldRequeue(safe) });
}

async function finishJob(jobId, outcome, opts) {
  const options = opts || {};
  if (finishing.has(jobId)) return;
  finishing.add(jobId);
  try {
    const rec = await getJob();
    if (!rec || rec.job.id !== jobId) return;
    const job = rec.job;
    const contact = job.contact || {};

    const result = mapResult(outcome.result);
    const chatId = outcome.chatId || job.chat_id || contact.phone || null;
    const ringMs = clampInt(outcome.ringMs, 0, 60 * 60 * 1000);
    const listenedMs = clampInt(outcome.listenedMs, 0, 60 * 60 * 1000);
    const audioMs = clampInt(outcome.audioMs || (job.audio && job.audio.duration_ms), 0, 60 * 60 * 1000);
    const error = outcome.error ? String(outcome.error).slice(0, 400) : null;

    // A gravacao sai antes de qualquer limpeza: o outcome continua inteiro
    // ate o ultimo envio deste job.
    const recording = outcome.recording && (outcome.recording.remote || outcome.recording.local) ? outcome.recording : null;
    if (recording) {
      try {
        await api("/api/internal/worker/jobs/" + jobId + "/recording", {
          remote: recording.remote || null,
          local: recording.local || null,
          rate: recording.rate || 16000,
          capture: recording.capture || null
        });
      } catch (err) {
        await handleApiError(err);
        await addLog("A gravação não foi enviada: " + (err && err.message ? err.message : err), "warn");
      }
    }

    await patchLive({
      phase: "ended",
      result: result,
      error: error,
      ringMs: ringMs,
      audioPosMs: listenedMs,
      audioMs: audioMs,
      hangupRequested: false
    });

    try {
      await api("/api/internal/worker/jobs/" + jobId + "/result", {
        result: result,
        error: error,
        ring_ms: ringMs,
        listened_ms: listenedMs,
        audio_ms: audioMs,
        chat_id: chatId,
        post_actions: [],
        requeue: options.requeue === true
      });
    } catch (err) {
      await handleApiError(err);
      await addLog("O resultado não chegou ao servidor: " + (err && err.message ? err.message : err), "warn");
    }

    await sessionSet({
      [SS_LAST]: {
        result: result,
        label: resultLabel(result),
        error: error,
        phone: contact.phone || "",
        name: contact.name || "",
        campaign: (job.campaign && job.campaign.name) || "",
        ringMs: ringMs,
        listenedMs: listenedMs,
        at: Date.now()
      }
    });
    await addLog(resultLabel(result) + " · " + (contact.phone || "contato"), result === "error" ? "bad" : "ok");
    await clearJob();
    // intervalo da campanha entre uma ligacao e outra (0 = padrao de 1,5 s)
    const gapMs = Math.max(0, Number((job.campaign && job.campaign.interval_sec) || 0) * 1000);
    await setEngine({ nextClaimAt: Date.now() + Math.max(1500, gapMs) });
    if (gapMs > 0) armTick(gapMs + 250);
  } catch (err) {
    console.warn("[vocalis] finishJob", err);
  } finally {
    finishing.delete(jobId);
  }
}

async function requestHangup() {
  const live = await getLive();
  if (!live || live.phase === "ended") return;
  await patchLive({ hangupRequested: true });
  const tab = await findWaTab();
  if (tab && tab.id != null) {
    await chrome.tabs.sendMessage(tab.id, { type: "page", method: "hangup", args: [] }).catch(() => {});
  }
  await addLog("Desligando a ligação…", "warn");
}

async function guardJob(wa) {
  const rec = await getJob();
  if (!rec) return;
  const live = (await getLive()) || {};
  const now = Date.now();
  const jobId = rec.job.id;
  const chatId = rec.job.chat_id || (rec.job.contact && rec.job.contact.phone) || null;

  if (wa.phase === "no_tab" && now - rec.startedAt > NO_TAB_GRACE_MS) {
    await finishJob(jobId, {
      result: "error",
      error: "A aba do WhatsApp Web foi fechada durante a ligação.",
      ringMs: 0,
      listenedMs: 0,
      audioMs: 0,
      chatId: chatId
    }, { requeue: true });
    return;
  }

  if (live.hangupRequested && now - (live.updatedAt || 0) > HANGUP_GRACE_MS) {
    await finishJob(jobId, {
      result: "hangup_panel",
      error: null,
      ringMs: live.ringMs || 0,
      listenedMs: live.audioPosMs || 0,
      audioMs: live.audioMs || 0,
      chatId: chatId
    }, { requeue: false });
    return;
  }

  if ((!live.phase || live.phase === "preparing") && now - rec.startedAt > PREPARE_TIMEOUT_MS) {
    await finishJob(jobId, {
      result: "error",
      error: "O WhatsApp Web não iniciou a chamada no tempo esperado.",
      ringMs: 0,
      listenedMs: 0,
      audioMs: 0,
      chatId: chatId
    }, { requeue: true });
    return;
  }

  if (now - rec.startedAt > JOB_MAX_MS) {
    await finishJob(jobId, {
      result: "error",
      error: "A ligação não terminou no tempo esperado.",
      ringMs: 0,
      listenedMs: live.audioPosMs || 0,
      audioMs: live.audioMs || 0,
      chatId: chatId
    }, { requeue: true });
  }
}

/* ------------------------------------------------------------------ *
 * loop
 * ------------------------------------------------------------------ */

let ticking = false;
let loopTimer = 0;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const auth = await getAuth();
    if (!auth) return;

    const wa = await probeWa();
    const engine = await getEngine();
    if (engine.blocked) return;

    if (!engine.lastHeartbeatAt || Date.now() - engine.lastHeartbeatAt >= HEARTBEAT_MS) {
      await heartbeat(wa);
    }

    await flushPendingState();
    await guardJob(wa);
    await maybeClaim(wa);
    await flushOutbox(wa);
  } catch (err) {
    console.warn("[vocalis] tick", err);
  } finally {
    ticking = false;
  }
}

function ensureLoop() {
  if (loopTimer) return;
  loopTimer = setInterval(() => {
    tick().catch(() => {});
  }, HEARTBEAT_MS);
}

/* acorda o loop no instante certo (intervalo entre ligacoes) */
function armTick(delayMs) {
  const ms = Math.max(1500, Math.min(120000, Number(delayMs) || 0));
  setTimeout(() => {
    tick().catch(() => {});
  }, ms);
}

async function setup() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 }).catch(() => {});
  ensureLoop();
}

/* ------------------------------------------------------------------ *
 * acoes do painel
 * ------------------------------------------------------------------ */

async function doLogin(email, password, apiUrlRaw) {
  const mail = String(email || "").trim();
  if (!/.+@.+\..+/.test(mail)) return { ok: false, error: "Informe um e-mail válido." };
  if (!password || String(password).length < 4) return { ok: false, error: "Informe a senha." };

  const apiUrl = normalizeApiUrl(apiUrlRaw);
  let payload;
  try {
    payload = await loginRequest(mail, password, apiUrl);
  } catch (err) {
    return { ok: false, error: loginText(err) };
  }

  const auth = {
    token: payload.token,
    apiUrl: apiUrl,
    numberId: payload.number_id != null ? payload.number_id : null,
    user: payload.user || null,
    license: payload.license || null,
    savedAt: Date.now()
  };
  await chrome.storage.local.set({ [LS_AUTH]: auth });
  await sessionRemove([SS_JOB, SS_LIVE, SS_LAST]);
  await setEngine({ blocked: null, paused: false, lastError: null, lastHeartbeatAt: 0, claimFailures: 0, nextClaimAt: 0, capacity: 0 });
  await addLog("Entrou como " + ((payload.user && payload.user.email) || mail) + ".", "ok");

  await probeWa().catch(() => {});
  if (!auth.numberId) {
    await setEngine({ lastError: "Nenhum número associado à extensão. Crie um número no painel do Vocalis Call." });
    return { ok: true, warning: "Login feito, mas nenhum número está associado a esta conta." };
  }
  await ensureWaTab(false).catch(() => {});
  setTimeout(() => tick().catch(() => {}), 400);
  return { ok: true };
}

async function doLogout() {
  await requestHangup().catch(() => {});
  await chrome.storage.local.remove([LS_AUTH, LS_SETUP]);
  await sessionRemove([SS_JOB, SS_LIVE, SS_LAST, SS_WA]);
  await setEngine({ blocked: null, paused: false, lastError: null, lastHeartbeatAt: 0, claimFailures: 0, nextClaimAt: 0, capacity: 0 });
  await addLog("Saiu da conta.", "info");
  return { ok: true };
}

async function buildSnapshot() {
  const auth = await getAuth();
  const wa = await getWa();
  const engine = await getEngine();
  const rec = await getJob();
  const live = await getLive();
  const last = await getLast();
  const log = await getLog();
  const setupDone = (await localGet(LS_SETUP)) === true;
  const stats = auth ? await getStats() : null;

  return {
    ok: true,
    version: VERSION,
    setupDone: setupDone,
    stats: stats,
    auth: auth
      ? {
          email: (auth.user && auth.user.email) || "",
          name: (auth.user && auth.user.name) || "",
          callsLeft: auth.license && auth.license.calls_left != null ? auth.license.calls_left : null,
          numberId: auth.numberId,
          apiUrl: auth.apiUrl
        }
      : null,
    wa: wa,
    engine: engine,
    job: rec
      ? {
          id: rec.job.id,
          campaign: rec.job.campaign || null,
          contact: rec.job.contact
            ? {
                name: (rec.job.contact.name || ""),
                phone: (rec.job.contact.phone || ""),
                vars: rec.job.contact.vars || {},
                photo: (() => {
                  const raw = String(rec.job.contact.photo || "");
                  if (!raw || !auth) return "";
                  if (/^https?:\/\//i.test(raw)) return raw;
                  return auth.apiUrl + raw + (raw.includes("?") ? "&" : "?") + "token=" + auth.token;
                })()
              }
            : null,
          queue: rec.job.queue || null,
          live: rec.job.live === true,
          record: rec.job.record === true,
          ringMs: Number(rec.job.ring_ms) || 0,
          startedAt: rec.startedAt
        }
      : null,
    live: live,
    last: last,
    log: log.slice(0, 12),
    serverOnline: Date.now() - (engine.lastHeartbeatAt || 0) < 45000
  };
}

async function onSnapshot() {
  const wa = await getWa();
  if (Date.now() - (wa.updatedAt || 0) > PROBE_FRESH_MS) {
    await probeWa().catch(() => {});
  }
  return buildSnapshot();
}

async function sendPage(method, args, tabId) {
  let tab = null;
  if (tabId != null) tab = { id: tabId };
  else tab = await findWaTab();
  if (!tab || tab.id == null) throw new Error("A aba do WhatsApp Web não está aberta.");
  const res = await chrome.tabs.sendMessage(tab.id, { type: "page", method: method, args: args || [] });
  if (!res || !res.ok) throw new Error((res && res.error) || "A aba do WhatsApp Web não respondeu.");
  return res.data;
}

async function prepareWa() {
  const tab = await ensureWaTab(true);
  const tabId = tab && tab.id;
  if (tabId == null) return { ok: false, error: "Não foi possível abrir a aba do WhatsApp Web." };
  let mic = "unknown";
  try {
    mic = await sendPage("requestMic", [], tabId);
  } catch (err) {
    await addLog("O microfone não foi liberado: " + (err && err.message ? err.message : err), "warn");
  }

  let probe = null;
  try {
    probe = await sendPage("probeCalling", [], tabId);
  } catch (err) {
    probe = { error: err && err.message ? err.message : String(err) };
  }

  const parts = [];
  if (probe && probe.error) {
    parts.push("Não foi possível testar a interface de chamadas.");
  } else {
    if (mic === "denied") parts.push("O Chrome está bloqueando o microfone do WhatsApp Web.");
    if (probe && probe.iface === false) parts.push("O WhatsApp Web não liberou a interface de chamadas.");
    if (probe && probe.voip === false) parts.push("O motor de chamadas do WhatsApp não respondeu.");
    if (mic !== "denied" && probe && probe.iface && probe.voip !== false) {
      parts.push("Ligações preparadas: microfone e motor de chamadas prontos.");
    } else {
      parts.push("Clique em \"Ativar\" na faixa da aba do WhatsApp Web para liberar o áudio.");
    }
  }
  const text = parts.join(" ");
  await addLog(text, mic === "denied" ? "warn" : "info");
  return { ok: true, data: { mic: mic, probe: probe, text: text } };
}

async function micAllow() {
  const tab = await ensureWaTab(true);
  const tabId = tab && tab.id;
  if (tabId == null) throw new Error("Não foi possível abrir a aba do WhatsApp Web.");
  let state = "unknown";
  try {
    state = await sendPage("requestMic", [], tabId);
  } catch (err) {
    state = "unknown";
  }
  await saveWa({ mic: state, micSetting: state });
  await addLog(
    state === "granted"
      ? "Microfone liberado para o WhatsApp Web."
      : state === "prompt"
        ? "Clique em Permitir no aviso do Chrome, na aba do WhatsApp."
        : "O Chrome ainda não liberou o microfone do WhatsApp Web.",
    state === "granted" ? "ok" : "warn"
  );
  await probeWa().catch(() => {});
  return { state: state, granted: state === "granted" };
}

async function activateAudio() {
  const tab = await ensureWaTab(true);
  const tabId = tab && tab.id;
  if (tabId == null) throw new Error("Não foi possível abrir a aba do WhatsApp Web.");
  let active = false;
  try {
    active = !!(await sendPage("resumeAudio", [], tabId));
  } catch (err) {
    active = false;
  }
  await saveWa({ audioActive: active });
  if (active) {
    await chrome.tabs.sendMessage(tabId, { type: "banner", show: false }).catch(() => {});
  }
  await addLog(
    active
      ? "Áudio liberado na aba do WhatsApp Web."
      : "Clique na faixa da aba do WhatsApp Web para liberar o áudio.",
    active ? "ok" : "warn"
  );
  return { active: active };
}

async function markSetup() {
  await chrome.storage.local.set({ [LS_SETUP]: true });
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * API do painel lateral (rotas /api/app/*)
 * ------------------------------------------------------------------ */

const PANEL_PATH = /^\/api\/app\/[A-Za-z0-9_\-/?=&.%]*$/;

async function panelApi(method, path, body) {
  if (typeof path !== "string" || !PANEL_PATH.test(path)) {
    throw new Error("Rota não permitida pela extensão.");
  }
  if (String(method || "GET").toUpperCase() === "GET") return apiGet(path);
  return api(path, body || {});
}

async function audioPreview(id) {
  const auth = await getAuth();
  if (!auth) throw new Error("Entre na conta para ouvir o áudio.");
  let res;
  try {
    res = await fetch(auth.apiUrl + "/api/app/audios/" + encodeURIComponent(id) + "/file", {
      headers: { authorization: "Bearer " + auth.token }
    });
  } catch (err) {
    throw new Error("Não foi possível falar com o servidor.");
  }
  if (!res.ok) throw new Error("Não foi possível carregar o áudio.");
  const blob = await res.blob();
  if (blob.size > 9 * 1024 * 1024) throw new Error("Áudio grande demais para a prévia.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return "data:" + (blob.type || "audio/wav") + ";base64," + toBase64(bytes);
}

async function handlePanelMessage(msg) {
  switch (msg && msg.type) {
    case "snapshot":
      return onSnapshot();
    case "api":
      return panelApi(msg.method, msg.path, msg.body);
    case "preview": {
      const dataUrl = await audioPreview(msg.id);
      return { ok: true, dataUrl: dataUrl };
    }
    case "login":
      return doLogin(msg.email, msg.password, msg.apiUrl);
    case "logout":
      return doLogout();
    case "openWa":
      await ensureWaTab(true);
      setTimeout(() => tick().catch(() => {}), 300);
      return { ok: true };
    case "probeNow":
      await probeWa().catch(() => {});
      return { ok: true, data: await buildSnapshot() };
    case "micAllow":
      return micAllow();
    case "activateAudio":
      return activateAudio();
    case "finishSetup":
      return markSetup();
    case "reloadWa": {
      const tab = await findWaTab();
      if (!tab || tab.id == null) return { ok: false, error: "A aba do WhatsApp Web não está aberta." };
      await clearVendorStamp(tab.id);
      await chrome.tabs.reload(tab.id);
      return { ok: true };
    }
    case "hangup":
      await requestHangup();
      return { ok: true };
    case "inbound":
      return handleInbound(msg);
    case "quickInfo":
      return quickReplyInfo();
    case "quickLog": {
      const text = String((msg && msg.text) || "").slice(0, 200);
      if (text) await addLog(text, msg.kind || "info");
      return { ok: true };
    }
    case "quickAudio":
    case "quickReply":
      return sendQuickReply();
    case "uploadDoc":
      return uploadDocMessage(msg);
    case "monitor": {
      // liga/desliga o áudio na caixa de som durante a ligação atual
      const level = msg.on === false ? 0 : clampInt(msg.level, 0, 100) / 100 || 0.85;
      const prefs = (await localGet("vocalis.settings")) || {};
      await chrome.storage.local.set({
        "vocalis.settings": Object.assign({}, prefs, { monitor: msg.on !== false })
      });
      try {
        await sendPage("setMonitor", [level]);
      } catch (err) {
        /* sem ligação em andamento: vale na próxima */
      }
      return { ok: true, level: level };
    }
    case "prepare":
      return prepareWa();
    case "probe":
      await probeWa();
      return buildSnapshot();
    default:
      return { ok: false, error: "Mensagem desconhecida." };
  }
}

/* ------------------------------------------------------------------ *
 * mensagens
 * ------------------------------------------------------------------ */

async function handleTabMessage(msg) {
  switch (msg && msg.type) {
    case "waHello":
      await probeWa().catch(() => {});
      await tick().catch(() => {});
      break;
    case "callLive":
      await onCallLive(msg.jobId, msg.snap);
      break;
    case "callDone":
      await onCallDone(msg.jobId, msg.outcome);
      break;
    case "photo":
      await postPhoto(msg);
      break;
    case "audioActivated":
      await probeWa().catch(() => {});
      break;
    case "inboundReady":
      await addLog("Mensagens recebidas: varredura ativa em " + (Number(msg.chats) || 0) + " conversas.", "ok");
      break;
    default:
      break;
  }
}

// o content script tambem fala com o worker: pedidos da mensagem rapida vem
// de uma aba, mas precisam de resposta (nao sao eventos soltos da pagina)
const PANEL_CALLS_FROM_TAB = new Set(["quickInfo", "quickReply", "quickLog"]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  ensureLoop();

  if (sender && sender.tab && !PANEL_CALLS_FROM_TAB.has(msg && msg.type)) {
    handleTabMessage(msg).catch((err) => console.warn("[vocalis] mensagem da aba", err));
    sendResponse({ ok: true });
    return false;
  }

  handlePanelMessage(msg).then(sendResponse, (err) => {
    sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
  });
  return true;
});

/* ------------------------------------------------------------------ *
 * ciclo de vida
 * ------------------------------------------------------------------ */

chrome.tabs.onRemoved.addListener((tabId) => {
  clearVendorStamp(tabId).catch(() => {});
  getWa().then((wa) => {
    if (wa.tabId === tabId) {
      return saveWa({ tabId: null, phase: "no_tab", qr: null, wppReady: false, canCall: false, phone: null });
    }
    return null;
  }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || (tab && tab.url) || "";
  if (!url.startsWith("https://web.whatsapp.com")) return;
  if (changeInfo.status === "loading") clearVendorStamp(tabId).catch(() => {});
  if (changeInfo.status === "complete") {
    getAuth().then((auth) => {
      if (auth) tick().catch(() => {});
    }).catch(() => {});
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== KEEPALIVE_ALARM) return;
  tick().catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  setup().catch(() => {});
  chrome.tabs.query({ url: WA_PATTERN }).then((tabs) => {
    tabs.forEach((tab) => {
      if (tab.id != null) injectAssets(tab.id).catch(() => {});
    });
  }).catch(() => {});
  tick().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  setup().catch(() => {});
  tick().catch(() => {});
});

setup().catch(() => {});
tick().catch(() => {});
