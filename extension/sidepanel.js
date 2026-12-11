"use strict";

/* =========================================================================
   Vocalis Call — side panel (MV3)

   Quatro áreas: Início (worker + placar), Discar (ligação avulsa com áudio ou
   ao vivo), Campanhas e Histórico. Todo o estado real vem do service worker
   pelo snapshot; as ações do painel usam mensagens "api", "preview", "login",
   "logout", "openWa", "reloadWa", "prepare" e "hangup".
   ========================================================================= */

(() => {
  const API_DEFAULT = (window.VOCALIS_SERVER || "").trim().replace(/\/$/, "") || "http://127.0.0.1:8787";
  const POLL_MS = 1500;
  const LS_FORM = "vocalis.form";

  const PHASE_LABEL = {
    preparing: "Preparando",
    dialing: "Discando",
    ringing: "Chamando",
    connected: "Atendeu",
    playing: "Tocando áudio",
    talking: "Ao vivo",
    ended: "Encerrando"
  };

  const STATUS_LABEL = {
    open: "conectado",
    qr: "aguardando QR",
    connecting: "conectando",
    blocked: "bloqueado",
    offline: "offline",
    loading: "carregando",
    no_tab: "WhatsApp fechado"
  };

  const RESULT_LABEL = {
    listened: "Ouviu tudo",
    partial: "Ouviu parte",
    answered: "Atendeu",
    no_answer: "Não atendeu",
    busy: "Ocupado",
    not_on_whatsapp: "Sem WhatsApp",
    talked: "Conversou",
    hangup_panel: "Desligado",
    error: "Falhou"
  };

  const RESULT_KIND = {
    listened: "ok",
    partial: "info",
    answered: "info",
    talked: "violet",
    no_answer: "warn",
    busy: "warn",
    not_on_whatsapp: "bad",
    hangup_panel: "muted",
    error: "bad"
  };

  const ICONS = {
    home: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    dial: '<path d="M5.2 3.8h3.4l1.6 4.6-2.1 1.4a10.8 10.8 0 0 0 6.1 6.1l1.4-2.1 4.6 1.6v3.4c0 1.2-1 2.2-2.2 2.2A16.9 16.9 0 0 1 3 6c0-1.2 1-2.2 2.2-2.2Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    mega: '<path d="M4 10v4h3l7 4V6l-7 4H4Zm12.5-1.5a5 5 0 0 1 0 7M19 6.5a9 9 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    clock: '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    qr: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><rect x="9" y="9" width="6" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="2"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    play: '<path d="M8 5.5v13l11-6.5Z" fill="currentColor"/>',
    hangup: '<path d="M3.5 14.5c2.6-2.4 5.6-3.6 8.5-3.6s5.9 1.2 8.5 3.6l-1.9 2.3c-.5.6-1.3.7-2 .3l-2.2-1.3a1.6 1.6 0 0 1-.7-1.7l.2-1.1a10.4 10.4 0 0 0-3.8 0l.2 1.1c.1.7-.2 1.3-.7 1.7l-2.2 1.3c-.7.4-1.5.3-2-.3Z" fill="currentColor"/>',
    logout: '<path d="M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4M15 8l4 4-4 4M19 12H9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    spark: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
    chevron: '<path d="m9 6 6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    back: '<path d="M20 12H5l5-5m-5 5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    info: '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v5.5M12 7.8v.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    speaker: '<path d="M4 9.5h3L12 6v12L7 14.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Zm12-1.2a5 5 0 0 1 0 7.4M18.5 5.8a8.5 8.5 0 0 1 0 12.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 6V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    x: '<path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    gear: '<path d="M4 7h8M16 7h4M4 12h3M11 12h9M4 17h9M17 17h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="14" cy="7" r="2.1" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="12" r="2.1" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="15" cy="17" r="2.1" fill="none" stroke="currentColor" stroke-width="2"/>',
    reply: '<path d="M20 11.5a8.5 8.5 0 0 1-12.7 7.4L3.6 20.4l1.6-3.8A8.5 8.5 0 1 1 20 11.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8.5 10.6h6M8.5 14h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    check: '<path d="m5 12.5 4.6 4.5L19 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    upload: '<path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 18v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
  };

  const app = document.getElementById("app");
  let mode = "";
  let tab = "home";
  let refs = {};
  let views = {};
  let snap = null;
  let busy = false;
  let pollTimer = 0;
  let tickTimer = 0;
  let logKey = "";
  let dial = { kind: "audio", audioId: "", ring: 25 };
  let cache = { audios: [], lists: [], numbers: [], preview: null, campaigns: [], recent: [] };
  let reply = { config: {}, log: [], document: null, audios: [] };
  let previewAudio = null;
  const callState = { minimized: false, photo: "", jobId: null, nodes: null };

  const LS_SETUP = "vocalis.setupDone";
  const LS_SETTINGS = "vocalis.settings";
  const SETTINGS_DEFAULT = { mode: "audio", audioId: "", ringSeconds: 25, record: true, monitor: true, monitorLevel: 85 };
  let settings = Object.assign({}, SETTINGS_DEFAULT);
  const wizard = { step: 0, body: null, foot: null, hint: null, from: "auto" };

  const WIZARD = [
    { label: "WhatsApp", title: "Conecte o WhatsApp Web" },
    { label: "Permissões", title: "Libere o microfone e o áudio" },
    { label: "Áudio", title: "Como as ligações tocam" },
    { label: "Verificação", title: "Tudo funcionando?" }
  ];

  /* ---------------------------------------------------------------- *
   * util
   * ---------------------------------------------------------------- */

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value == null || value === false) continue;
        if (key === "class") el.className = value;
        else if (key === "text") el.textContent = value;
        else if (key === "html") el.innerHTML = value;
        else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
        else if (value === true) el.setAttribute(key, "");
        else el.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function icon(name, size) {
    const s = size || 16;
    const span = h("span", { class: "ico" });
    span.innerHTML = `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true">${ICONS[name] || ""}</svg>`;
    return span;
  }

  const BRAND_SVG = '<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">' +
    '<path d="M12 7.5h6.2l3 8.6-4 2.6a20 20 0 0 0 12.1 12.1l2.6-4 8.6 3v6.2c0 2.2-1.8 4-4 4A29.4 29.4 0 0 1 8 15.5c0-2.2 1.8-4 4-4Z" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/>' +
    '<path d="M31 9.5c4.6 1.6 7.9 5 9.5 9.5M30.2 16.4c2.4.8 4.1 2.5 4.9 4.9" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>' +
    "</svg>";

  function send(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message).then(resolve, reject);
      } catch (err) {
        reject(err);
      }
    });
  }

  async function api(method, path, body) {
    const res = await send({ type: "api", method: method, path: path, body: body });
    if (res && res.ok === false && res.error) throw new Error(res.error);
    return res;
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function fmtClock(ms) {
    const d = new Date(ms);
    return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }

  function fmtElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return pad(Math.floor(total / 60)) + ":" + pad(total % 60);
  }

  function fmtAgo(ms) {
    if (!ms) return "—";
    const diff = Math.max(0, Date.now() - ms);
    if (diff < 5000) return "agora";
    if (diff < 60000) return Math.round(diff / 1000) + "s atrás";
    if (diff < 3600000) return Math.round(diff / 60000) + "min atrás";
    return Math.round(diff / 3600000) + "h atrás";
  }

  function fmtDuration(ms) {
    const total = Math.round((Number(ms) || 0) / 1000);
    if (!total) return "—";
    return Math.floor(total / 60) ? Math.floor(total / 60) + ":" + pad(total % 60) : total + "s";
  }

  function fmtPhone(raw) {
    const d = String(raw || "").replace(/\D/g, "");
    if (d.length === 13) return "+" + d.slice(0, 2) + " " + d.slice(2, 4) + " " + d.slice(4, 9) + "-" + d.slice(9);
    if (d.length === 12) return "+" + d.slice(0, 2) + " " + d.slice(2, 4) + " " + d.slice(4, 8) + "-" + d.slice(8);
    if (d.length === 11) return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + "-" + d.slice(7);
    if (d.length === 10) return "(" + d.slice(0, 2) + ") " + d.slice(2, 6) + "-" + d.slice(6);
    return d ? "+" + d : "";
  }

  function initials(name, phone) {
    const text = String(name || "").trim();
    if (text) return text.split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
    const digits = String(phone || "").replace(/\D/g, "");
    return digits.slice(-2) || "WA";
  }

  function pill(text, kind) {
    return h("span", { class: "pill " + (kind || ""), text: text });
  }

  function saveForm(email, apiUrl) {
    try { localStorage.setItem(LS_FORM, JSON.stringify({ email: email, apiUrl: apiUrl })); } catch (err) { /* privado */ }
  }

  function readForm() {
    try { return JSON.parse(localStorage.getItem(LS_FORM) || "{}") || {}; } catch (err) { return {}; }
  }

  /* ---------------------------------------------------------------- *
   * casca
   * ---------------------------------------------------------------- */

  function shell() {
    app.replaceChildren();
    const dot = h("i", { class: "dot idle" });
    const connLabel = h("span", { class: "conn-label", text: "iniciando" });
    const topbar = h("header", { class: "topbar" },
      h("div", { class: "brand" },
        h("span", { class: "mark", html: BRAND_SVG }),
        h("div", { class: "brand-text" },
          h("strong", null, "Vocalis ", h("em", null, "Call")),
          h("span", { class: "brand-sub", text: "ligações pelo WhatsApp" }))),
      h("div", { class: "conn" }, dot, connLabel));

    const stage = h("main", { class: "stage" });
    const nav = h("nav", { class: "tabbar" });

    const tabs = [
      { id: "home", label: "Início", icon: "home" },
      { id: "dial", label: "Discar", icon: "dial" },
      { id: "campaigns", label: "Campanhas", icon: "mega" },
      { id: "reply", label: "Responder", icon: "reply" },
      { id: "history", label: "Histórico", icon: "clock" }
    ];
    const buttons = {};
    for (const item of tabs) {
      const btn = h("button", {
        class: "tab",
        type: "button",
        onClick: () => showTab(item.id)
      }, icon(item.icon, 20), h("span", { text: item.label }));
      buttons[item.id] = btn;
      nav.append(btn);
    }

    app.append(topbar, stage, nav);
    refs = { dot, connLabel, stage, nav, buttons };
  }

  function showTab(name) {
    tab = name;
    for (const [id, view] of Object.entries(views)) view.hidden = id !== name;
    for (const [id, btn] of Object.entries(refs.buttons || {})) btn.classList.toggle("on", id === name);
    if (name === "campaigns") loadCampaigns();
    if (name === "reply") loadReply();
    if (name === "history") loadHistory();
    if (name === "dial") loadDialAssets();
    refs.stage.scrollTop = 0;
  }

  function mountApp(snapshot) {
    mode = "app";
    if (refs.stage) refs.stage.replaceChildren();
    viewHome();
    viewDial();
    viewCampaigns();
    viewReply();
    viewHistory();
    if (refs.nav) refs.nav.hidden = false;
    showTab(tab === "home" ? "home" : tab);
    update(snapshot);
  }

  /* ---------------------------------------------------------------- *
   * preferencias locais
   * ---------------------------------------------------------------- */

  function localGet(key) {
    try {
      return chrome.storage.local.get(key).then((bag) => bag[key]);
    } catch (err) {
      return Promise.resolve(undefined);
    }
  }

  function localSet(patch) {
    try {
      return chrome.storage.local.set(patch);
    } catch (err) {
      return Promise.resolve();
    }
  }

  async function loadSettings() {
    const saved = await localGet(LS_SETTINGS);
    settings = Object.assign({}, SETTINGS_DEFAULT, saved && typeof saved === "object" ? saved : {});
    dial.ring = Number(settings.ringSeconds) || 25;
    dial.audioId = settings.audioId ? String(settings.audioId) : "";
  }

  function saveSettings(patch) {
    settings = Object.assign({}, settings, patch);
    localSet({ [LS_SETTINGS]: settings });
  }

  /* ---------------------------------------------------------------- *
   * assistente de configuracao (4 etapas)
   * ---------------------------------------------------------------- */

  function wizardState() {
    const wa = (snap && snap.wa) || {};
    const engine = (snap && snap.engine) || {};
    const auth = (snap && snap.auth) || {};
    const statusKey = wa.phase === "open" && !wa.wppReady ? "connecting" : (wa.phase || "no_tab");
    return {
      wa: wa,
      engine: engine,
      auth: auth,
      statusKey: statusKey,
      open: wa.phase === "open",
      ready: wa.phase === "open" && !!wa.wppReady,
      mic: wa.micSetting === "granted" || wa.mic === "granted",
      micBlocked: wa.mic === "denied" || wa.micSetting === "denied",
      canCall: !!wa.canCall,
      audio: !!wa.audioActive,
      server: Date.now() - (engine.lastHeartbeatAt || 0) < 45000 && !engine.blocked
    };
  }

  function canContinue(step) {
    const S = wizardState();
    if (step === 0) return true; // pode seguir e conectar depois
    if (step === 1) return true; // microfone pode ser liberado depois
    return true;
  }

  function renderWizard(step, from) {
    mode = "wizard";
    views = {};
    wizard.step = Math.max(0, Math.min(WIZARD.length - 1, step));
    wizard.painted = null;
    wizard.from = from || wizard.from;
    if (refs.nav) refs.nav.hidden = true;

    const bars = h("div", { class: "wiz-bars" });
    const labels = h("div", { class: "wiz-labels" });
    WIZARD.forEach((item, index) => {
      bars.append(h("i", { class: index <= wizard.step ? "on" : "" }));
      labels.append(h("span", { class: index === wizard.step ? "on" : "" }, item.label));
    });

    const head = h("header", { class: "wiz-head" },
      h("div", { class: "wiz-title" },
        h("span", { class: "wiz-mark", html: BRAND_SVG }),
        h("div", { class: "wiz-title-text" },
          h("span", { class: "kicker", text: "Configuração · passo " + (wizard.step + 1) + " de " + WIZARD.length }),
          h("h1", { text: WIZARD[wizard.step].title }))),
      bars,
      labels);

    wizard.body = h("div", { class: "wiz-body" });
    wizard.foot = h("footer", { class: "wiz-foot" });

    refs.stage.replaceChildren(h("div", { class: "wizard" }, head, wizard.body, wizard.foot));
    refs.stage.scrollTop = 0;
    paintWizard();
  }

  function paintWizard() {
    if (!wizard.body) return;
    const step = wizard.step;
    const S = wizardState();

    if (step === 2) {
      // a etapa de áudio tem selects: monta uma vez e mantém a escolha do usuário
      if (wizard.painted !== 2) {
        wizard.painted = 2;
        wizard.body.replaceChildren(stepAudio());
      }
    } else {
      wizard.painted = step;
      wizard.body.replaceChildren(
        step === 0 ? stepWhatsApp(S)
          : step === 1 ? stepPermissions(S)
            : stepVerify(S)
      );
    }
    paintWizardFoot(S);
  }

  function paintWizardFoot(S) {
    const step = wizard.step;
    const last = step === WIZARD.length - 1;
    const ok = canContinue(step);
    const ready = step === 0 ? S.open : step === 1 ? S.mic : true;
    const foot = wizard.foot;
    foot.replaceChildren();

    if (!ready) {
      foot.append(h("p", { class: "wiz-hint" },
        step === 0
          ? "O WhatsApp ainda não está conectado. Você pode continuar e conectar depois."
          : "O microfone ainda não foi liberado. Você pode continuar e liberar depois."));
    }

    const row = h("div", { class: "wiz-row" });
    if (step > 0) {
      row.append(h("button", {
        class: "btn ghost",
        type: "button",
        title: "Voltar",
        onClick: () => renderWizard(step - 1, wizard.from)
      }, icon("back", 15)));
    }
    const next = h("button", {
      class: "btn primary block lg",
      type: "button",
      disabled: !ok,
      onClick: () => {
        if (last) return finishWizard();
        renderWizard(step + 1, wizard.from);
      }
    }, last ? "Concluir" : "Continuar", icon("chevron", 15));
    row.append(next);
    foot.append(row);
  }

  function stateRow(opts) {
    return h("div", { class: "state-row " + (opts.state || "idle") },
      h("span", { class: "state-dot" }),
      h("div", { class: "state-main" },
        h("strong", { text: opts.title }),
        h("span", { class: "micro", text: opts.sub || "" })),
      opts.action || null);
  }

  function stepWhatsApp(S) {
    const wa = S.wa;
    const tabOpen = wa.tabId != null && wa.phase !== "no_tab";
    const wrap = h("div", { class: "wiz-section" });

    wrap.append(h("p", { class: "muted" },
      "O Vocalis Call liga dentro da aba do WhatsApp Web. Se ela ainda não estiver conectada, escaneie o QR com o celular."));

    wrap.append(stateRow({
      state: tabOpen ? (wa.phase === "loading" ? "warn" : "ok") : "idle",
      title: "Aba do WhatsApp Web",
      sub: tabOpen ? (wa.phase === "loading" ? "Carregando a aba…" : "Aberta neste navegador") : "A aba ainda não está aberta",
      action: h("button", {
        class: "btn sm ghost",
        type: "button",
        onClick: () => act("openWa")
      }, icon("external", 13), tabOpen ? "Ir para a aba" : "Abrir")
    }));

    wrap.append(stateRow({
      state: S.ready ? "ok" : wa.phase === "blocked" ? "bad" : wa.phase === "qr" ? "warn" : "idle",
      title: "Sessão do WhatsApp",
      sub: S.ready
        ? "Conectado como " + (wa.phone ? fmtPhone(wa.phone) : "este número")
        : wa.phase === "qr" ? "Aguardando a leitura do QR Code"
          : wa.phase === "blocked" ? "O WhatsApp Web pediu para atualizar o navegador."
            : wa.phase === "loading" ? "Carregando o WhatsApp Web…"
              : "Esperando o WhatsApp Web carregar",
      action: h("button", {
        class: "btn sm ghost",
        type: "button",
        onClick: () => send({ type: "reloadWa" }).catch(() => null).then(() => setTimeout(refresh, 600))
      }, icon("refresh", 13), "Recarregar")
    }));

    if (wa.phase === "qr" && typeof wa.qr === "string" && wa.qr.startsWith("data:image")) {
      wrap.append(h("div", { class: "wiz-qr" },
        h("img", { src: wa.qr, alt: "QR Code do WhatsApp Web" }),
        h("span", { class: "micro", text: "O mesmo QR que está na aba do WhatsApp Web." })));
    }

    if (!S.ready) {
      wrap.append(h("ol", { class: "howto" },
        h("li", null, h("span", { class: "howto-n" }, "1"), "Na aba do WhatsApp Web aparece um QR se ainda não estiver conectado."),
        h("li", null, h("span", { class: "howto-n" }, "2"), "No celular: Configurações → Dispositivos conectados → Conectar dispositivo."),
        h("li", null, h("span", { class: "howto-n" }, "3"), "Aponte para o QR. A sessão fica salva no Chrome; não precisa repetir.")));
    }

    if (wa.phase === "open" && !S.ready && wa.detail) {
      wrap.append(h("p", { class: "micro" }, wa.detail));
    }

    return wrap;
  }

  function stepPermissions(S) {
    const wrap = h("div", { class: "wiz-section" });
    const note = h("p", { class: "micro", text: "" });

    wrap.append(h("p", { class: "muted" },
      "O WhatsApp Web só faz ligações com o microfone liberado. Nas ligações ao vivo é por ele que você fala; nas com áudio gravado, o Vocalis Call toca o áudio no lugar do microfone."));

    const btnMic = h("button", {
      class: "btn sm primary",
      type: "button",
      onClick: async () => {
        btnMic.disabled = true;
        btnMic.textContent = "Pedindo…";
        try {
          const res = await send({ type: "micAllow" });
          if (!res || res.ok === false) throw new Error((res && res.error) || "Não foi possível liberar o microfone.");
          if (res.granted) note.textContent = "Microfone liberado para o WhatsApp Web.";
          else if (res.state === "prompt") note.textContent = "Clique em “Permitir” no aviso do Chrome que apareceu na aba do WhatsApp.";
          else note.textContent = "O Chrome não confirmou a permissão. Libere no cadeado do endereço → Microfone → Permitir.";
        } catch (err) {
          note.textContent = err.message || "Não foi possível liberar o microfone.";
        } finally {
          btnMic.disabled = false;
          btnMic.textContent = "Permitir";
          await refresh();
        }
      }
    }, "Permitir");

    wrap.append(stateRow({
      state: S.mic ? "ok" : S.micBlocked ? "bad" : "idle",
      title: "Microfone do WhatsApp Web",
      sub: S.mic ? "Liberado" : S.micBlocked ? "Bloqueado no Chrome para o WhatsApp Web" : "Ainda não liberado",
      action: S.mic ? null : btnMic
    }));

    wrap.append(stateRow({
      state: S.canCall ? "ok" : S.ready ? "bad" : "idle",
      title: "Ligações pelo WhatsApp Web",
      sub: S.canCall ? "Disponíveis neste navegador"
        : S.ready ? "O WhatsApp Web não liberou ligações para esta conta/navegador." : "Aparece quando o WhatsApp terminar de conectar"
    }));

    const btnAudio = h("button", {
      class: "btn sm ghost",
      type: "button",
      onClick: async () => {
        btnAudio.disabled = true;
        await send({ type: "activateAudio" }).catch(() => null);
        btnAudio.disabled = false;
        await refresh();
      }
    }, icon("spark", 13), "Ativar");

    wrap.append(stateRow({
      state: S.audio ? "ok" : "idle",
      title: "Áudio na aba",
      sub: S.audio ? "Liberado" : "O Chrome só libera áudio na aba depois de um clique nela. Use o botão ou a faixa no topo do WhatsApp Web.",
      action: S.audio ? null : btnAudio
    }));

    wrap.append(note);
    wrap.append(h("p", { class: "hint-line" },
      "Se o botão não resolver: no cadeado ao lado do endereço do WhatsApp → Microfone → Permitir, e recarregue a página."));
    return wrap;
  }

  function stepAudio() {
    const wrap = h("div", { class: "wiz-section" });

    const segAudio = h("button", { class: settings.mode === "audio" ? "on" : "", type: "button" }, icon("spark", 15), h("span", { text: "Tocar áudio" }));
    const segLive = h("button", { class: settings.mode === "live" ? "on" : "", type: "button" }, icon("dial", 15), h("span", { text: "Falar ao vivo" }));
    const hint = h("p", { class: "micro", text: "" });

    function apply(mode) {
      settings.mode = mode;
      segAudio.classList.toggle("on", mode === "audio");
      segLive.classList.toggle("on", mode === "live");
      hint.textContent = mode === "audio"
        ? "Quando atenderem, toca o áudio escolhido e desliga no fim."
        : "Ligação normal: você fala pelo microfone do computador.";
      saveSettings({ mode: mode });
    }

    segAudio.addEventListener("click", () => apply("audio"));
    segLive.addEventListener("click", () => apply("live"));
    apply(settings.mode);

    wrap.append(h("p", { class: "muted" },
      "Padrão do Discador (dá para trocar em cada ligação). As campanhas usam o áudio escolhido no painel web."));

    wrap.append(h("section", { class: "wiz-card" },
      h("span", { class: "kicker", text: "Modo padrão" }),
      h("div", { class: "seg" }, segAudio, segLive),
      hint));

    const audioSelect = h("select");
    const btnListen = h("button", { class: "btn sm ghost", type: "button" }, icon("play", 13), "Ouvir");
    const audioHint = h("p", { class: "micro", text: "Toca quando a pessoa atende (modo “Tocar áudio”)." });

    function fillAudios() {
      const audios = cache.audios || [];
      audioSelect.replaceChildren();
      if (!audios.length) {
        audioSelect.append(h("option", { value: "", text: "Nenhum áudio — envie no painel" }));
        return;
      }
      for (const audio of audios) {
        const option = h("option", { value: String(audio.id), text: (audio.name || "Áudio " + audio.id) + (audio.kind === "tts" ? " (IA)" : "") });
        if (String(audio.id) === String(settings.audioId)) option.selected = true;
        audioSelect.append(option);
      }
      if (!settings.audioId) {
        settings.audioId = String(audios[0].id);
        saveSettings({ audioId: settings.audioId });
      }
    }

    audioSelect.addEventListener("change", () => saveSettings({ audioId: audioSelect.value }));
    btnListen.addEventListener("click", async () => {
      const id = audioSelect.value;
      if (!id) return;
      try {
        const res = await send({ type: "preview", id: Number(id) });
        if (!res || !res.ok || !res.dataUrl) throw new Error((res && res.error) || "Áudio indisponível.");
        if (previewAudio) { previewAudio.pause(); previewAudio = null; }
        previewAudio = new Audio(res.dataUrl);
        await previewAudio.play();
      } catch (err) {
        audioHint.textContent = err.message || "Não foi possível ouvir o áudio.";
      }
    });

    wrap.append(h("section", { class: "wiz-card" },
      h("span", { class: "kicker", text: "Áudio padrão" }),
      h("div", { class: "wiz-inline" }, audioSelect, btnListen),
      audioHint));

    // sempre busca: audios gravados no painel precisam aparecer aqui na hora
    api("GET", "/api/app/audios").then((data) => {
      cache.audios = (data && data.audios) || [];
      fillAudios();
    }).catch(() => fillAudios());

    const ringSelect = h("select", { class: "select-sm" });
    for (const value of [15, 20, 25, 30, 40, 60, 90]) {
      const option = h("option", { value: String(value), text: value + " s" });
      if (Number(settings.ringSeconds) === value) option.selected = true;
      ringSelect.append(option);
    }
    ringSelect.addEventListener("change", () => saveSettings({ ringSeconds: Number(ringSelect.value) }));

    wrap.append(h("section", { class: "wiz-card row-between" },
      h("div", null,
        h("strong", null, "Tempo chamando"),
        h("div", { class: "micro", text: "Depois disso, conta como “não atendeu”." })),
      ringSelect));

    const recToggle = h("input", { type: "checkbox", class: "switch-input" });
    recToggle.checked = settings.record !== false;
    recToggle.addEventListener("change", () => saveSettings({ record: recToggle.checked }));

    wrap.append(h("section", { class: "wiz-card row-between" },
      h("div", null,
        h("strong", null, "Gravar as ligações"),
        h("div", { class: "micro", text: "Salva o áudio das duas pontas para ouvir depois no painel." })),
      h("label", { class: "switch" }, recToggle, h("i"))));

    const monitorToggle = h("input", { type: "checkbox", class: "switch-input" });
    monitorToggle.checked = settings.monitor !== false;
    monitorToggle.addEventListener("change", () => {
      saveSettings({ monitor: monitorToggle.checked });
      send({ type: "monitor", on: monitorToggle.checked, level: settings.monitorLevel }).catch(() => {});
    });

    wrap.append(h("section", { class: "wiz-card row-between" },
      h("div", null,
        h("strong", null, "Ouvir o áudio junto"),
        h("div", { class: "micro", text: "O áudio que o contato escuta também sai na sua caixa de som." })),
      h("label", { class: "switch" }, monitorToggle, h("i"))));

    const volRow = h("div", { class: "wiz-card" },
      h("div", { class: "row between" },
        h("strong", null, "Volume do monitor"),
        h("span", { class: "micro", text: (Number(settings.monitorLevel) || 85) + "%" })),
      h("input", { class: "range", type: "range", min: "0", max: "100", step: "5", value: String(Number(settings.monitorLevel) || 85) }));
    const volInput = volRow.querySelector("input");
    const volLabel = volRow.querySelector(".micro");
    volInput.addEventListener("input", () => {
      const level = Number(volInput.value);
      volLabel.textContent = level + "%";
      saveSettings({ monitorLevel: level });
      send({ type: "monitor", on: settings.monitor !== false, level: level }).catch(() => {});
    });
    wrap.append(volRow);

    return wrap;
  }

  function stepVerify(S) {
    const wrap = h("div", { class: "wiz-section" });
    const checks = [
      {
        ok: !!S.auth.email && !S.engine.blocked,
        title: "Conta conectada",
        sub: S.engine.blocked ? String(S.engine.blocked) : (S.auth.email || "Entre na sua conta")
      },
      {
        ok: S.server,
        title: "Servidor do Vocalis Call",
        sub: S.engine.blocked || S.engine.lastError || (S.server ? "Respondendo" : "Aguardando o primeiro contato…")
      },
      {
        ok: S.auth.numberId != null,
        title: "Número deste navegador",
        sub: S.auth.numberId != null ? "Pronto para receber as ligações da fila" : "O servidor ainda não liberou o número para este navegador"
      },
      {
        ok: S.ready,
        title: "WhatsApp conectado",
        sub: S.ready ? "Como " + (S.wa.phone ? fmtPhone(S.wa.phone) : "este número") : "Volte ao passo 1"
      },
      {
        ok: S.canCall,
        title: "Ligações pelo WhatsApp Web",
        sub: S.canCall ? "Disponíveis" : "Indisponíveis nesta conta/navegador"
      },
      {
        ok: S.mic,
        title: "Microfone liberado",
        sub: S.mic ? "Liberado para o WhatsApp Web" : "Volte ao passo 2"
      },
      {
        ok: S.audio,
        title: "Áudio liberado na aba",
        sub: S.audio ? "Liberado" : "Clique na faixa da aba do WhatsApp (refaça se recarregar a página)",
        warnOnly: true
      }
    ];

    wrap.append(h("p", { class: "muted" }, "A lista se atualiza sozinha."));
    for (const item of checks) {
      wrap.append(stateRow({
        state: item.ok ? "ok" : item.warnOnly ? "idle" : "bad",
        title: item.title,
        sub: item.sub
      }));
    }

    const allOk = checks.every((item) => item.ok || item.warnOnly);
    wrap.append(h("div", { class: "notice " + (allOk ? "ok" : "warn") },
      allOk
        ? "Pronto. O Vocalis Call já pode ligar por este navegador."
        : "Ainda há itens pendentes. Você pode concluir e resolver depois; as ligações só saem com tudo verde."));
    wrap.append(h("p", { class: "hint-line" },
      "A ligação acontece na aba do WhatsApp Web, com o microfone e a saída que o Chrome usa nela."));
    return wrap;
  }

  async function finishWizard() {
    await send({ type: "finishSetup" }).catch(() => null);
    await localSet({ [LS_SETUP]: true });
    mode = "";
    if (refs.nav) refs.nav.hidden = false;
    if (snap) mountApp(snap);
    else refresh();
  }

  /* ---------------------------------------------------------------- *
   * login
   * ---------------------------------------------------------------- */

  function renderLogin(note) {
    mode = "login";
    tab = "home";
    views = {};
    refs.stage.replaceChildren();
    if (refs.nav) refs.nav.hidden = true;

    const saved = readForm();
    const errEl = h("p", { class: "form-err", text: note || "" });
    const apiInput = h("input", { type: "text", value: saved.apiUrl || API_DEFAULT, spellcheck: "false", autocomplete: "off" });
    const mailInput = h("input", { type: "email", value: saved.email || "", placeholder: "voce@empresa.com", autocomplete: "username", spellcheck: "false" });
    const passInput = h("input", { type: "password", placeholder: "Sua senha", autocomplete: "current-password" });
    const button = h("button", { class: "btn primary block lg", type: "submit", text: "Entrar" });

    const form = h("form", { class: "login-form" },
      h("label", { class: "field" }, h("span", { text: "Servidor" }), apiInput),
      h("label", { class: "field" }, h("span", { text: "E-mail" }), mailInput),
      h("label", { class: "field" }, h("span", { text: "Senha" }), passInput),
      button,
      errEl);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      const email = mailInput.value.trim();
      const password = passInput.value;
      const apiUrl = apiInput.value.trim() || API_DEFAULT;
      if (!email || !password) {
        errEl.textContent = "Informe e-mail e senha.";
        return;
      }
      busy = true;
      button.disabled = true;
      button.textContent = "Entrando…";
      errEl.textContent = "";
      saveForm(email, apiUrl);
      send({ type: "login", email: email, password: password, apiUrl: apiUrl })
        .then((res) => {
          if (!res || !res.ok) {
            errEl.textContent = (res && res.error) || "Não foi possível entrar.";
            passInput.value = "";
            return;
          }
          if (res.warning) errEl.textContent = res.warning;
          return refresh();
        })
        .catch(() => {
          errEl.textContent = "A extensão não respondeu. Recarregue o painel e tente de novo.";
        })
        .finally(() => {
          busy = false;
          button.disabled = false;
          button.textContent = "Entrar";
        });
    });

    const feature = (title, text) =>
      h("div", { class: "feat" },
        h("span", { class: "feat-dot" }),
        h("div", null, h("b", { text: title }), h("span", { text: text })));

    const hero = h("div", { class: "hero" },
      h("div", { class: "hero-mark", html: BRAND_SVG }),
      h("h1", null, "Vocalis ", h("em", null, "Call")),
      h("p", { text: "Ligações pelo WhatsApp com áudio no atendimento. Entre com a mesma conta do painel." }),
      h("div", { class: "feats" },
        feature("Tocar áudio", "áudio da campanha no atendimento"),
        feature("Ao vivo", "fale você mesmo na chamada"),
        feature("Fila", "campanhas rodando sozinhas")));

    const hint = h("p", { class: "hint" }, "Servidor padrão: http://127.0.0.1:8787");
    refs.stage.replaceChildren(h("div", { class: "login" }, hero, h("div", { class: "card form-card" }, form), hint));
    refs.connLabel.textContent = "desconectado";
    refs.dot.className = "dot idle";
    mailInput.focus();
  }

  /* ---------------------------------------------------------------- *
   * início
   * ---------------------------------------------------------------- */

  function viewHome() {
    const view = h("section", { class: "view", id: "view-home" });

    const scoreRing = h("div", { class: "score-ring" },
      h("b", { class: "score-num", text: "--" }),
      h("span", { class: "score-cap", text: "de 100" }));
    const scoreGrade = h("span", { class: "pill", text: "—" });
    const todayCalls = h("b", { class: "stat-value", text: "0" });
    const todayAnswered = h("b", { class: "stat-value", text: "0%" });
    const madeVal = h("b", { class: "stat-value", text: "0" });
    const notMadeVal = h("b", { class: "stat-value", text: "0" });

    const accName = h("div", { class: "acc-name", text: "Conta" });
    const accMail = h("div", { class: "acc-mail", text: "" });
    const accPlan = h("span", { class: "pill violet", text: "—" });
    const accLeft = h("span", { class: "pill", text: "—" });
    const btnSetup = h("button", { class: "icon-btn", type: "button", title: "Configuração" }, icon("gear", 15));
    const btnLogout = h("button", { class: "icon-btn", type: "button", title: "Sair da conta" }, icon("logout", 15));

    const account = h("section", { class: "card account" },
      h("div", { class: "avatar", text: "WA" }),
      h("div", { class: "acc-main" }, accName, accMail, h("div", { class: "acc-meta" }, accPlan, accLeft)),
      btnSetup,
      btnLogout);

    const numPhone = h("div", { class: "number-phone", text: "—" });
    const numName = h("strong", { class: "id-name", text: "Nenhum WhatsApp conectado" });
    const numDevice = h("span", { class: "id-device", text: "Abra o WhatsApp Web nesta máquina" });
    const idAvatar = h("div", { class: "avatar id-avatar", text: "WA" });
    const numMeta = h("div", { class: "number-meta", text: "servidor —" });
    const numPill = h("span", { class: "pill", text: "offline" });
    const btnId = h("button", { class: "icon-btn", type: "button", title: "Identificar o WhatsApp conectado" }, icon("info", 15));
    const qrImg = h("img", { class: "qr-img", alt: "QR do WhatsApp Web" });
    const qrHint = h("div", { class: "qr-hint", text: "" });
    const qrBox = h("div", { class: "qr", hidden: true }, qrImg, qrHint);
    const btnWa = h("button", { class: "btn primary sm", type: "button" }, icon("external", 14), h("span", { class: "btn-label", text: "Abrir WhatsApp" }));
    const btnPrep = h("button", { class: "btn ghost sm", type: "button" }, icon("spark", 14), h("span", { class: "btn-label", text: "Preparar" }));

    const numberCard = h("section", { class: "card number" },
      h("div", { class: "card-top" },
        h("div", { class: "num-main" },
          h("span", { class: "kicker", text: "WhatsApp conectado" }),
          numPhone),
        h("div", { class: "num-side" }, numPill, btnId)),
      h("div", { class: "id-row" }, idAvatar, h("div", { class: "id-text" }, numName, numDevice)),
      qrBox,
      numMeta,
      h("div", { class: "row gap" }, btnWa, btnPrep));

    const statsCard = h("section", { class: "card stats" },
      h("div", { class: "score" }, scoreRing,
        h("div", { class: "score-legend" },
          h("div", { class: "score-title" }, "Placar do dia", scoreGrade),
          h("p", { class: "micro", text: "Atendimento, audição e fila em uma nota só." }))),
      h("div", { class: "stat-grid" },
        h("div", { class: "cell" }, h("span", { class: "kicker", text: "Ligações" }), todayCalls),
        h("div", { class: "cell" }, h("span", { class: "kicker", text: "Atendimento" }), todayAnswered),
        h("div", { class: "cell" }, h("span", { class: "kicker", text: "Feitas" }), madeVal),
        h("div", { class: "cell" }, h("span", { class: "kicker", text: "Não feitas" }), notMadeVal)));

    const jobCampaign = h("strong", { class: "job-campaign", text: "" });
    const jobPhase = h("span", { class: "pill accent", text: "" });
    const jobName = h("span", { class: "job-name", text: "" });
    const jobPhone = h("span", { class: "job-phone", text: "" });
    const jobTimer = h("strong", { class: "timer", text: "00:00" });
    const jobAudio = h("span", { class: "micro", text: "—" });
    const audioFill = h("i");
    const recBadge = h("span", { class: "rec", hidden: true }, h("i"), "REC");
    const btnHangup = h("button", { class: "btn danger block", type: "button" }, icon("hangup", 15), h("span", { class: "btn-label", text: "Desligar ligação" }));
    const jobCard = h("section", { class: "card job", hidden: true },
      h("div", { class: "card-top" },
        h("div", { class: "job-id" }, h("span", { class: "kicker", text: "Em ligação" }), jobCampaign),
        h("div", { class: "job-tags" }, recBadge, jobPhase)),
      h("div", { class: "job-contact" },
        h("div", { class: "avatar accent", text: "WA" }),
        h("div", { class: "job-main" }, jobName, jobPhone),
        jobTimer),
      h("div", { class: "wave", "aria-hidden": "true" },
        ...Array.from({ length: 24 }, (_, i) => h("b", { style: "animation-delay:" + (i * 0.09).toFixed(2) + "s" }))),
      h("div", { class: "audio-line" }, h("div", { class: "bar" }, audioFill), jobAudio),
      btnHangup);

    /* ---- tela de ligacao: o painel inteiro vira um celular ---- */
    const callBack = h("button", { class: "call-back", type: "button", title: "Voltar ao painel" }, icon("back", 17));
    const callName = h("strong", { class: "call-name", text: "Contato" });
    const callPhone = h("span", { class: "call-phone", text: "" });
    const callTimer = h("span", { class: "call-timer", text: "00:00" });
    const callPhase = h("span", { class: "call-phase", text: "Chamando" });
    const callCampaign = h("span", { class: "call-campaign", text: "" });
    const callRings = h("div", { class: "call-rings", "aria-hidden": "true" }, h("i"), h("i"), h("i"));
    const callAvatar = h("div", { class: "call-avatar", text: "WA" });
    const callCount = h("strong", { class: "call-count", text: "" });
    const callTotal = h("span", { class: "call-total", text: "" });
    const callNext = h("span", { class: "call-next", text: "" });
    const callBarFill = h("i");
    const callAudioLabel = h("span", { class: "call-audio-label", text: "ao vivo" });
    const callNote = h("div", { class: "call-note", text: "" });
    const callPause = h("button", { class: "call-act", type: "button" },
      h("span", { class: "call-act-icon", html: '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M9 5v14M15 5v14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>' }),
      h("span", { class: "call-act-label", text: "Pausar" }));
    const callCancel = h("button", { class: "call-act stop", type: "button" },
      h("span", { class: "call-act-icon", html: '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.4" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>' }),
      h("span", { class: "call-act-label", text: "Cancelar" }));
    const callHangup = h("button", { class: "call-hangup", type: "button" },
      icon("hangup", 24), h("span", { class: "call-act-label", text: "Desligar" }));
    const callOverlay = h("section", { class: "call", hidden: true },
      h("div", { class: "call-head" },
        callBack,
        h("div", { class: "call-secure" },
          h("span", { html: '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 10V7.6a3.5 3.5 0 0 1 7 0V10" fill="none" stroke="currentColor" stroke-width="2"/></svg>' }),
          h("span", { text: "Protegida com criptografia de ponta a ponta" })),
        h("span", { class: "call-net" }, h("i"), h("i"), h("i"))),
      h("div", { class: "call-id" },
        callName,
        callPhone,
        h("div", { class: "call-status" }, callTimer, callPhase),
        callCampaign),
      h("div", { class: "call-queue" },
        h("div", { class: "call-queue-main" },
          callCount,
          callTotal),
        callNext),
      h("div", { class: "call-face" }, callRings, callAvatar),
      h("div", { class: "call-audio" },
        h("div", { class: "bar" }, callBarFill),
        callAudioLabel),
      callNote,
      h("div", { class: "call-actions" }, callPause, callCancel, callHangup));
    const callPill = h("button", { class: "call-pill", type: "button", hidden: true },
      h("span", { class: "call-pill-dot" }), h("span", { class: "call-pill-text", text: "Em ligação" }));

    callState.nodes = { callOverlay, callPill };

    const lastLabel = h("strong", { class: "last-label", text: "" });
    const lastPhone = h("span", { class: "job-phone", text: "" });
    const lastPill = h("span", { class: "pill muted", text: "" });
    const lastMeta = h("div", { class: "micro", text: "" });
    const lastCard = h("section", { class: "card last", hidden: true },
      h("div", { class: "card-top" },
        h("span", { class: "kicker", text: "Último resultado" }),
        lastPill),
      h("div", { class: "last-row" }, h("div", { class: "avatar", text: "WA" }), h("div", { class: "last-main" }, lastLabel, lastPhone)),
      lastMeta);

    const logList = h("ul", { class: "log" });
    const btnProbe = h("button", { class: "link", type: "button", text: "atualizar" });
    const logCard = h("section", { class: "card log-card" },
      h("div", { class: "card-top" }, h("span", { class: "kicker", text: "Atividade" }), btnProbe),
      logList);

    const footVersion = h("div", { class: "foot-version", text: "" });

    view.append(account, numberCard, statsCard, jobCard, lastCard, logCard, footVersion);
    refs.stage.append(view);
    views.home = view;

    app.append(callOverlay, callPill);

    refs.home = {
      scoreRing, scoreGrade, todayCalls, todayAnswered, madeVal, notMadeVal,
      accName, accMail, accPlan, accLeft, btnSetup, btnLogout,
      numPhone, numMeta, numPill, numName, numDevice, idAvatar, btnId, qrImg, qrHint, qrBox, btnWa, btnPrep,
      jobCard, jobCampaign, jobPhase, recBadge, jobName, jobPhone, jobTimer, jobAudio, audioFill, btnHangup,
      callOverlay, callPill, callBack, callName, callPhone, callTimer, callPhase, callCampaign,
      callAvatar, callCount, callTotal, callNext, callBarFill, callAudioLabel, callNote,
      callPause, callCancel, callHangup,
      lastCard, lastLabel, lastPhone, lastPill, lastMeta, logList, btnProbe, footVersion
    };

    btnWa.addEventListener("click", () => act("openWa"));
    btnPrep.addEventListener("click", () => act("prepare"));
    btnId.addEventListener("click", () => openIdentity());
    btnHangup.addEventListener("click", () => act("hangup"));
    btnProbe.addEventListener("click", () => refresh());
    btnSetup.addEventListener("click", () => renderWizard(0, "home"));
    btnLogout.addEventListener("click", () => {
      btnLogout.disabled = true;
      send({ type: "logout" }).then(() => refresh()).catch(() => {}).finally(() => { btnLogout.disabled = false; });
    });

    callBack.addEventListener("click", () => {
      callState.minimized = true;
      paintCall(snap || {});
    });
    callPill.addEventListener("click", () => {
      callState.minimized = false;
      paintCall(snap || {});
    });
    callHangup.addEventListener("click", () => act("hangup"));
    callPause.addEventListener("click", () => campaignCallAction("pause"));
    callCancel.addEventListener("click", () => campaignCallAction("stop"));
  }

  async function campaignCallAction(action) {
    const job = snap && snap.job;
    const campaign = job && job.campaign;
    if (!campaign || !campaign.id) return;
    if (action === "stop" && !window.confirm(
      "Cancelar a campanha? A fila para e a ligação em curso é encerrada. A fila volta quando você iniciar de novo.")) return;
    const R = refs.home;
    const button = action === "pause" ? R.callPause : R.callCancel;
    button.disabled = true;
    try {
      await api("POST", "/api/app/campaigns/" + campaign.id + "/" + action, {});
      if (action === "stop") await send({ type: "hangup" }).catch(() => null);
      R.callNote.textContent = action === "pause"
        ? "Campanha pausada — esta ligação segue até o fim."
        : "Campanha cancelada. A fila volta quando você iniciar de novo.";
      await refresh();
    } catch (err) {
      R.callNote.textContent = err.message || "Não foi possível concluir a ação.";
    } finally {
      button.disabled = false;
    }
  }

  function cleanName(name, phone) {
    const raw = String(name || "").trim();
    const junk = !raw || raw.length < 2 || !/[0-9A-Za-zÀ-ÿ]/.test(raw);
    return junk ? (phone ? fmtPhone(phone) : "Contato") : raw;
  }

  function paintCall(snapshot) {
    const R = refs.home;
    if (!R || !R.callOverlay) return;
    const live = snapshot.live;
    const job = snapshot.job;
    const active = !!(job && (!live || live.phase !== "ended"));

    if (!active) {
      callState.minimized = false;
      callState.photo = "";
      callState.jobId = null;
      R.callOverlay.hidden = true;
      R.callPill.hidden = true;
      return;
    }

    if (callState.jobId !== job.id) {
      callState.jobId = job.id;
      R.callNote.textContent = "";
      callState.photo = "";
    }

    const contact = (live && live.contact) || job.contact || {};
    const campaign = job.campaign || (live && live.campaign) || null;
    const phase = (live && live.phase) || "dialing";
    const single = !!(campaign && campaign.single_call);
    const rawPhone = contact.phone || (job.contact && job.contact.phone) || "";
    const phone = rawPhone ? fmtPhone(rawPhone) : "";
    const liveName = String((live && live.contact && live.contact.name) || "").trim();
    const jobName = String((job.contact && job.contact.name) || "").trim();
    const sourceName = /[0-9A-Za-zÀ-ÿ]/.test(liveName) && liveName.length >= 2 ? liveName : jobName;
    const hasName = /[0-9A-Za-zÀ-ÿ]/.test(sourceName) && sourceName.length >= 2;
    const name = hasName ? sourceName : (phone || "Contato");

    R.callName.textContent = name;
    R.callPhone.textContent = hasName ? phone : "sem nome no WhatsApp";
    R.callPhone.hidden = !hasName && !phone;
    R.callPhase.textContent = PHASE_LABEL[phase] || "Iniciando";
    R.callCampaign.textContent = single
      ? "Ligação avulsa"
      : (campaign && campaign.name ? campaign.name : "Ligação avulsa");
    R.callCampaign.hidden = single;
    R.callOverlay.dataset.phase = phase;
    R.callOverlay.hidden = callState.minimized;
    R.callPill.hidden = !callState.minimized;

    const queue = job.queue || null;
    if (single) {
      R.callCount.textContent = "Ligação avulsa";
      R.callTotal.textContent = "";
    } else {
      const position = Number(queue && queue.position) || 1;
      const total = Number(queue && queue.total) || 0;
      R.callCount.textContent = String(position).padStart(3, "0");
      R.callTotal.textContent = total ? " de " + total + (total === 1 ? " contato" : " contatos") : "";
    }
    const next = queue && queue.next;
    if (single) {
      R.callNext.textContent = "Discagem única";
    } else if (next) {
      const nextName = cleanName(next.name, next.phone);
      R.callNext.textContent = "PRÓXIMO: " + (next.phone ? (nextName === fmtPhone(next.phone) ? nextName : nextName + " · " + fmtPhone(next.phone)) : nextName);
    } else {
      R.callNext.textContent = "ÚLTIMO DA FILA";
    }

    const startedAt = (live && live.startedAt) || job.startedAt || Date.now();
    R.callTimer.textContent = fmtElapsed(Date.now() - startedAt);

    const position = Number((live && live.audioPosMs) || 0);
    const total = Number((live && live.audioMs) || 0);
    R.callAudioLabel.textContent = total ? fmtDuration(position) + " / " + fmtDuration(total) : "ao vivo";
    R.callBarFill.style.width = total ? Math.min(100, (position / total) * 100) + "%" : "100%";

    const photo = (job.contact && job.contact.photo) || "";
    const photoKey = photo + "|" + initials(name, contact.phone);
    if (callState.photo !== photoKey) {
      callState.photo = photoKey;
      R.callAvatar.replaceChildren();
      R.callAvatar.classList.toggle("has-photo", !!photo);
      if (photo) {
        const img = h("img", { src: photo, alt: name });
        img.addEventListener("error", () => {
          img.remove();
          R.callAvatar.classList.remove("has-photo");
          R.callAvatar.textContent = initials(name, contact.phone);
        }, { once: true });
        R.callAvatar.append(img);
      } else {
        R.callAvatar.textContent = initials(name, contact.phone);
      }
    }

    const hangupPending = !!(live && live.hangupRequested);
    R.callHangup.disabled = hangupPending;
    R.callHangup.querySelector(".call-act-label").textContent = hangupPending ? "Desligando…" : "Desligar";
    R.callPill.querySelector(".call-pill-text").textContent = "Em ligação · " + fmtElapsed(Date.now() - startedAt);
  }

  function updateHome(snapshot) {
    const R = refs.home;
    if (!R) return;
    const auth = snapshot.auth || {};
    const wa = snapshot.wa || {};
    const engine = snapshot.engine || {};
    const statusKey = wa.phase === "open" && !wa.wppReady ? "connecting" : (wa.phase || "no_tab");
    const st = STATUS_LABEL[statusKey] || "offline";

    R.accName.textContent = auth.name || auth.email || "Conta";
    R.accMail.textContent = auth.email || "";
    R.accPlan.textContent = "Acesso completo";
    R.accLeft.textContent = auth.callsLeft != null && auth.callsLeft >= 0 ? auth.callsLeft + " ligações" : "sem limite";
    R.accLeft.className = "pill";

    R.numPhone.textContent = wa.phone ? fmtPhone(wa.phone) : "Nenhum número conectado";
    R.numName.textContent = wa.name || (wa.phone ? "WhatsApp Web conectado" : "Nenhum WhatsApp conectado");
    R.numDevice.textContent = wa.device || (wa.phase === "open" ? "WhatsApp Web nesta máquina" : "Abra o WhatsApp Web nesta máquina");
    R.idAvatar.textContent = initials(wa.name);
    R.idAvatar.classList.toggle("live", statusKey === "open");
    R.numPill.textContent = st;
    R.numPill.className = "pill " + (statusKey === "open" ? "ok" : statusKey === "qr" ? "warn" : statusKey === "blocked" ? "bad" : "muted");
    const server = snapshot.serverOnline ? "servidor ok · " + fmtAgo(engine.lastHeartbeatAt) : "sem heartbeat";
    R.numMeta.textContent = (auth.apiUrl ? auth.apiUrl.replace(/^https?:\/\//, "") : "servidor —") + " · " + server;

    const qr = wa.phase === "qr" && typeof wa.qr === "string" && wa.qr.startsWith("data:image");
    R.qrBox.hidden = !qr;
    if (qr) {
      R.qrImg.src = wa.qr;
      R.qrHint.textContent = "Leia o QR na aba do WhatsApp Web.";
    } else {
      R.qrImg.removeAttribute("src");
      if (wa.phase === "qr") R.qrHint.textContent = "O QR está na aba do WhatsApp Web.";
    }
    R.btnWa.querySelector(".btn-label").textContent = wa.phase === "no_tab" ? "Conectar WhatsApp" : "Ver WhatsApp Web";

    const stats = snapshot.stats;
    if (stats) {
      const score = Math.max(0, Math.min(100, Number(stats.score) || 0));
      R.scoreRing.style.setProperty("--p", score / 100);
      R.scoreRing.querySelector(".score-num").textContent = String(score);
      R.scoreGrade.textContent = stats.grade || "—";
      R.scoreGrade.className = "pill " + (score >= 85 ? "ok" : score >= 70 ? "info" : score >= 50 ? "warn" : "bad");
      R.todayCalls.textContent = String(stats.callsToday || 0);
      R.todayAnswered.textContent = Math.round(stats.answeredRate || 0) + "%";
      R.madeVal.textContent = String(stats.made || 0);
      R.notMadeVal.textContent = String(stats.notMade || 0);
    }

    const live = snapshot.live;
    const job = snapshot.job;
    const active = job && (!live || live.phase !== "ended");
    R.jobCard.hidden = !active;
    if (active) {
      const contact = (live && live.contact) || job.contact || {};
      const campaign = (live && live.campaign) || job.campaign || null;
      R.jobCampaign.textContent = (campaign && campaign.name) || "Ligação avulsa";
      R.jobPhase.textContent = PHASE_LABEL[live && live.phase] || "Iniciando";
      R.jobPhase.className = "pill " + (live && live.phase === "playing" ? "ok" : "accent");
      R.recBadge.hidden = job.record !== true;
      R.jobName.textContent = contact.name || "Contato";
      R.jobPhone.textContent = contact.phone ? fmtPhone(contact.phone) : "";
      const startedAt = (live && live.startedAt) || job.startedAt || Date.now();
      R.jobTimer.textContent = fmtElapsed(Date.now() - startedAt);
      const position = (live && live.audioPosMs) || 0;
      const total = (live && live.audioMs) || 0;
      R.jobAudio.textContent = total ? fmtDuration(position) + " / " + fmtDuration(total) : "ao vivo";
      R.audioFill.style.width = total ? Math.min(100, (position / total) * 100) + "%" : "100%";
      R.btnHangup.disabled = !!(live && live.hangupRequested);
      R.btnHangup.querySelector(".btn-label").textContent = live && live.hangupRequested ? "Desligando…" : "Desligar ligação";
    }

    paintCall(snapshot);

    const last = snapshot.last;
    R.lastCard.hidden = !last;
    if (last) {
      R.lastLabel.textContent = last.name || (last.phone ? fmtPhone(last.phone) : "Contato");
      R.lastLabel.className = "last-label " + (last.result === "error" ? "bad" : "");
      R.lastPhone.textContent = [last.phone ? fmtPhone(last.phone) : "", last.campaign || ""].filter(Boolean).join(" · ");
      R.lastPill.textContent = last.label || RESULT_LABEL[last.result] || "Sem resultado";
      R.lastPill.className = "pill " + (RESULT_KIND[last.result] || "muted");
      const bits = [];
      if (last.ringMs) bits.push("chamou " + fmtDuration(last.ringMs));
      if (last.listenedMs) bits.push("ouviu " + fmtDuration(last.listenedMs));
      bits.push(fmtAgo(last.at));
      R.lastMeta.textContent = bits.join(" · ");
    }

    renderLog(snapshot.log || []);
    R.footVersion.textContent = "Vocalis Call v" + (snapshot.version || "1.0.0") + " · " + (auth.plan || "extensão");
  }

  function openSheet(title, rows, actions) {
    const close = () => overlay.remove();
    const overlay = h("div", { class: "sheet-veil", onClick: (event) => { if (event.target === overlay) close(); } },
      h("div", { class: "sheet", role: "dialog", "aria-label": title },
        h("div", { class: "sheet-head" },
          h("span", { class: "kicker", text: "Identificação" }),
          h("strong", { class: "sheet-title", text: title }),
          h("button", { class: "icon-btn", type: "button", title: "Fechar", onClick: close }, icon("x", 15))),
        h("div", { class: "sheet-body" },
          rows.map(([label, value]) => h("div", { class: "sheet-row" },
            h("span", { class: "sheet-key", text: label }),
            h("span", { class: "sheet-val", text: value || "—" })))),
        actions ? h("div", { class: "sheet-foot" }, actions) : null));
    app.append(overlay);
    return close;
  }

  function openIdentity() {
    if (!snap) return;
    const auth = snap.auth || {};
    const wa = snap.wa || {};
    const engine = snap.engine || {};
    const statusKey = wa.phase === "open" && !wa.wppReady ? "connecting" : (wa.phase || "no_tab");
    const close = openSheet(
      wa.name || (wa.phone ? fmtPhone(wa.phone) : "WhatsApp Web"),
      [
        ["Número conectado", wa.phone ? fmtPhone(wa.phone) : "Nenhum número conectado"],
        ["Nome do perfil", wa.name || "Não informado pelo WhatsApp"],
        ["Aparelho", wa.device || "Não identificado"],
        ["Identificador (wid)", wa.wid || "Sem wid"],
        ["Status", STATUS_LABEL[statusKey] || statusKey],
        ["Aba", wa.tabId != null ? "aba " + wa.tabId + " do Chrome" : "nenhuma aba do WhatsApp Web"],
        ["Servidor", auth.apiUrl || "—"],
        ["Conta", auth.email || "—"],
        ["Heartbeat", engine.lastHeartbeatAt ? fmtAgo(engine.lastHeartbeatAt) : "sem contato"]
      ],
      h("div", { class: "row gap" },
        h("button", { class: "btn primary sm", type: "button", onClick: () => { close(); act("openWa"); } },
          icon("external", 14), h("span", { class: "btn-label", text: "Ver WhatsApp Web" })),
        h("button", { class: "btn ghost sm", type: "button", onClick: () => { close(); refresh(); } },
          icon("refresh", 14), h("span", { class: "btn-label", text: "Atualizar" })))
    );
  }

  function renderLog(entries) {
    const R = refs.home;
    if (!R || !R.logList) return;
    const key = entries.map((e) => e.at + "|" + e.text).join("~");
    if (key === logKey) return;
    logKey = key;
    if (!entries.length) {
      R.logList.replaceChildren(h("li", { class: "log-empty", text: "Sem eventos ainda." }));
      return;
    }
    R.logList.replaceChildren(...entries.slice(0, 8).map((entry) =>
      h("li", { class: "log-item " + (entry.kind || "info") },
        h("span", { class: "log-time", text: fmtClock(entry.at) }),
        h("span", { class: "log-text", text: entry.text }))));
  }

  /* ---------------------------------------------------------------- *
   * discar
   * ---------------------------------------------------------------- */

  function viewDial() {
    const view = h("section", { class: "view", id: "view-dial", hidden: true });

    const keypad = h("div", { class: "keypad" });
    const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "+", "0", "⌫"];
    const subs = { "1": "", "2": "ABC", "3": "DEF", "4": "GHI", "5": "JKL", "6": "MNO", "7": "PQRS", "8": "TUV", "9": "WXYZ", "+": "", "0": "+", "⌫": "" };
    for (const key of keys) {
      const btn = h("button", { class: "key", type: "button" },
        h("b", { text: key }),
        key === "⌫" ? null : h("span", { text: subs[key] }));
      btn.addEventListener("click", () => pressKey(key));
      keypad.append(btn);
    }

    const phoneInput = h("input", {
      id: "dial-phone",
      type: "tel",
      class: "dial-display",
      placeholder: "Digite o número",
      inputmode: "tel",
      autocomplete: "off"
    });
    const nameInput = h("input", { type: "text", class: "dial-name", placeholder: "Nome do contato (opcional)" });

    const segAudio = h("button", { class: "on", type: "button" }, icon("spark", 15), h("span", { text: "Tocar áudio" }));
    const segLive = h("button", { type: "button" }, icon("dial", 15), h("span", { text: "Falar ao vivo" }));
    const seg = h("div", { class: "seg" }, segAudio, segLive);

    const audioSelect = h("select");
    const ringSelect = h("select");
    for (const value of [15, 20, 25, 30, 40, 60, 90]) {
      const option = h("option", { value: String(value), text: value + "s" });
      if (Number(settings.ringSeconds) === value) option.selected = true;
      ringSelect.append(option);
    }

    const audioField = h("label", { class: "field" }, h("span", { text: "Áudio" }), audioSelect);
    const ringField = h("label", { class: "field" }, h("span", { text: "Tempo chamando" }), ringSelect);
    const selects = h("div", { class: "selects" }, audioField, ringField);

    const btnListen = h("button", { class: "btn ghost", type: "button" }, icon("play", 14), h("span", { text: "Ouvir" }));
    const btnCall = h("button", { class: "btn primary block lg", type: "button" }, icon("dial", 17), h("span", { text: "Ligar" }));
    const status = h("p", { class: "dial-status", text: "" });

    view.append(
      seg,
      h("div", { class: "dial-card" },
        phoneInput,
        nameInput,
        keypad,
        selects,
        h("div", { class: "dial-actions" }, btnListen, btnCall),
        status));

    refs.stage.append(view);
    views.dial = view;

    refs.dial = { phoneInput, nameInput, segAudio, segLive, audioField, audioSelect, ringSelect, btnListen, btnCall, status };
    applyDialKind(settings.mode === "live" ? "live" : "audio");
    loadDialAssets();

    segAudio.addEventListener("click", () => { applyDialKind("audio"); saveSettings({ mode: "audio" }); });
    segLive.addEventListener("click", () => { applyDialKind("live"); saveSettings({ mode: "live" }); });
    audioSelect.addEventListener("change", () => saveSettings({ audioId: audioSelect.value }));
    ringSelect.addEventListener("change", () => saveSettings({ ringSeconds: Number(ringSelect.value) }));
    phoneInput.addEventListener("input", () => {
      phoneInput.value = phoneInput.value.replace(/[^\d+]/g, "");
    });
    btnListen.addEventListener("click", listen);
    btnCall.addEventListener("click", dialNow);
  }

  function pressKey(key) {
    const input = refs.dial && refs.dial.phoneInput;
    if (!input) return;
    if (key === "⌫") input.value = input.value.slice(0, -1);
    else if (key === "+" && input.value.length > 0) return;
    else input.value += key;
  }

  function applyDialKind(kind) {
    dial.kind = kind;
    const D = refs.dial;
    if (!D) return;
    D.segAudio.classList.toggle("on", kind === "audio");
    D.segLive.classList.toggle("on", kind === "live");
    D.audioField.hidden = kind !== "audio";
    D.btnListen.hidden = kind !== "audio";
  }

  function fillDialAudios() {
    const D = refs.dial;
    if (!D) return;
    D.audioSelect.replaceChildren();
    if (!cache.audios.length) {
      D.audioSelect.append(h("option", { value: "", text: "Nenhum áudio — envie no painel" }));
      return;
    }
    for (const audio of cache.audios) {
      D.audioSelect.append(h("option", { value: String(audio.id), text: audio.name || "Áudio " + audio.id }));
    }
    const wanted = settings.audioId && cache.audios.find((a) => String(a.id) === String(settings.audioId));
    dial.audioId = String(wanted ? wanted.id : cache.audios[0].id);
    D.audioSelect.value = dial.audioId;
    saveSettings({ audioId: dial.audioId });
  }

  async function loadDialAssets() {
    const D = refs.dial;
    if (!D || !snap || !snap.auth) return;
    try {
      const audios = await api("GET", "/api/app/audios");
      cache.audios = (audios && audios.audios) || [];
      fillDialAudios();
    } catch (err) {
      D.status.textContent = err.message || "Não foi possível carregar os áudios.";
      fillDialAudios();
    }
  }

  async function listen() {
    const D = refs.dial;
    if (!D) return;
    const id = D.audioSelect.value;
    if (!id) { D.status.textContent = "Escolha um áudio primeiro."; return; }
    D.status.textContent = "Carregando prévia…";
    try {
      const res = await send({ type: "preview", id: Number(id) });
      if (!res || !res.ok || !res.dataUrl) throw new Error((res && res.error) || "Áudio indisponível.");
      if (previewAudio) { previewAudio.pause(); previewAudio = null; }
      previewAudio = new Audio(res.dataUrl);
      await previewAudio.play();
      D.status.textContent = "Tocando prévia…";
      previewAudio.addEventListener("ended", () => { D.status.textContent = ""; }, { once: true });
    } catch (err) {
      D.status.textContent = err.message || "Não foi possível ouvir o áudio.";
    }
  }

  async function dialNow() {
    const D = refs.dial;
    if (!D || busy) return;
    const digits = D.phoneInput.value.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 13) {
      D.status.textContent = "Informe DDD + número (10 a 13 dígitos).";
      return;
    }
    if (dial.kind === "audio" && !D.audioSelect.value) {
      D.status.textContent = "Escolha o áudio da ligação.";
      return;
    }
    busy = true;
    D.btnCall.disabled = true;
    D.status.textContent = "Preparando a ligação…";
    try {
      const listId = await ensureList();
      const contactId = await ensureContact(listId, D.nameInput.value.trim(), digits);
      const campaign = await api("POST", "/api/app/campaigns", {
        name: "Avulsa · " + (D.nameInput.value.trim() || fmtPhone(digits)),
        kind: dial.kind,
        list_id: listId,
        audio_id: dial.kind === "audio" ? Number(D.audioSelect.value) : null,
        number_id: (snap && snap.auth && snap.auth.numberId) || null,
        ring_ms: Number(D.ringSelect.value) * 1000,
        interval_min: 5,
        interval_max: 5,
        window_start: "00:00",
        window_end: "23:59",
        days: [1, 2, 3, 4, 5, 6, 7],
        daily_cap: 0,
        retry_no_answer: 0,
        record_audio: settings.record === false ? 0 : 1,
        post_rules: {},
        single_call: 1,
        single_contact_id: contactId
      });
      const id = campaign && campaign.campaign && campaign.campaign.id;
      if (!id) throw new Error("A campanha não foi criada.");
      await api("POST", "/api/app/campaigns/" + id + "/start", {});
      D.status.textContent = "Ligação enfileirada. Acompanhe em Início.";
      D.phoneInput.value = "";
      D.nameInput.value = "";
      tab = "home";
      showTab("home");
      await refresh();
    } catch (err) {
      D.status.textContent = err.message || "Não foi possível ligar.";
    } finally {
      busy = false;
      D.btnCall.disabled = false;
    }
  }

  async function ensureList() {
    if (cache.listId) return cache.listId;
    const lists = await api("GET", "/api/app/lists");
    const found = ((lists && lists.lists) || []).find((l) => String(l.name || "").toLowerCase() === "avulsos");
    if (found) { cache.listId = found.id; return cache.listId; }
    const made = await api("POST", "/api/app/lists", { name: "Avulsos" });
    cache.listId = made && made.list && made.list.id;
    return cache.listId;
  }

  async function ensureContact(listId, name, phone) {
    try {
      const made = await api("POST", "/api/app/contacts", {
        name: name || fmtPhone(phone),
        phone: phone,
        list_id: listId,
        vars: {},
        tags: ""
      });
      return made && made.contact && made.contact.id;
    } catch (err) {
      const search = await api("GET", "/api/app/contacts?q=" + encodeURIComponent(phone));
      const list = (search && search.contacts) || [];
      const found = list.find((c) => String(c.phone || "").replace(/\D/g, "") === phone) || list[0];
      if (found) return found.id;
      throw err;
    }
  }

  /* ---------------------------------------------------------------- *
   * campanhas
   * ---------------------------------------------------------------- */

  function viewCampaigns() {
    const view = h("section", { class: "view", id: "view-campaigns", hidden: true });
    const list = h("div", { class: "camp-list" });
    const status = h("p", { class: "micro", text: "" });
    const btnRefresh = h("button", { class: "icon-btn", type: "button", title: "Atualizar" }, icon("refresh", 15));
    view.append(
      h("div", { class: "section-head" },
        h("div", null, h("h2", null, "Campanhas"), h("p", { class: "micro", text: "Fila e progresso de cada disparo" })),
        btnRefresh),
      list, status);
    refs.stage.append(view);
    views.campaigns = view;
    refs.campaigns = { list, status };
    btnRefresh.addEventListener("click", () => loadCampaigns());
  }

  async function loadCampaigns() {
    const C = refs.campaigns;
    if (!C) return;
    C.status.textContent = "Carregando…";
    try {
      const data = await api("GET", "/api/app/campaigns");
      cache.campaigns = (data && data.campaigns) || [];
      renderCampaigns();
      C.status.textContent = "";
    } catch (err) {
      C.status.textContent = err.message || "Não foi possível carregar as campanhas.";
    }
  }

  function renderCampaigns() {
    const C = refs.campaigns;
    if (!C) return;
    if (!cache.campaigns.length) {
      C.list.replaceChildren(h("div", { class: "empty" },
        icon("mega", 26),
        h("b", { text: "Nenhuma campanha ainda" }),
        h("p", { class: "micro", text: "Monte uma campanha no painel para a fila aparecer aqui." })));
      return;
    }
    C.list.replaceChildren(...cache.campaigns.map((campaign) => {
      const stats = campaign.stats || {};
      const total = Number(stats.total) || 0;
      const done = Number(stats.done) || 0;
      const answered = Number(stats.answered) || 0;
      const left = Math.max(0, total - done);
      const pct = total ? Math.round((done / total) * 100) : 0;
      const status = campaign.status || "draft";
      const live = campaign.kind === "live";
      const kind = live ? "Ao vivo" : "Áudio";
      const pillKind = status === "running" ? "ok" : status === "paused" ? "warn" : status === "done" ? "muted" : "info";
      const action = status === "running" ? "pause" : status === "paused" ? "resume" : status === "draft" ? "start" : "";
      const actionLabel = action === "pause" ? "Pausar" : action === "resume" ? "Retomar" : action === "start" ? "Iniciar" : "";
      const stateText = status === "running" ? "discando agora"
        : status === "paused" ? "pausada"
        : status === "done" ? "fila encerrada"
        : total ? "pronta para iniciar" : "sem contatos na fila";
      return h("article", {
        class: "camp " + status,
        title: [campaign.name, campaign.list_name, campaign.audio_name].filter(Boolean).join(" · ")
      },
        h("div", { class: "camp-head" },
          h("div", { class: "camp-id" },
            h("strong", { class: "camp-name", title: campaign.name || "Campanha" }, campaign.name || "Campanha"),
            h("div", { class: "camp-chips" },
              h("span", { class: "camp-chip" }, icon(live ? "dial" : "speaker", 10), kind),
              campaign.audio_name ? h("span", { class: "camp-chip plain truncate", title: campaign.audio_name }, campaign.audio_name) : null)),
          pill(status === "running" ? "Em andamento" : status === "paused" ? "Pausada" : status === "draft" ? "Rascunho" : "Concluída", pillKind)),
        h("div", { class: "camp-progress" },
          h("div", { class: "camp-bar" }, h("i", { style: "width:" + pct + "%" })),
          h("span", { class: "camp-pct", text: pct + "%" })),
        h("div", { class: "camp-stats" },
          h("div", { class: "cell" }, h("b", { text: String(done) }), h("span", { text: "feitas" })),
          h("div", { class: "cell" }, h("b", { text: String(answered) }), h("span", { text: "atenderam" })),
          h("div", { class: "cell" }, h("b", { text: String(left) }), h("span", { text: "na fila" }))),
        campaign.remarketing_campaign_id
          ? h("div", { class: "camp-tag" }, icon("refresh", 11), "Não atendidos vão para " + (campaign.remarketing_name || "remarketing"))
          : null,
        h("div", { class: "camp-foot" },
          h("span", { class: "camp-foot-note" },
            icon(status === "done" ? "check" : "clock", 11),
            stateText),
          action
            ? h("button", {
                class: "btn sm " + (action === "pause" ? "ghost" : "primary"),
                type: "button",
                text: actionLabel,
                onClick: () => campaignAction(campaign.id, action)
              })
            : null));
    }));
  }

  async function campaignAction(id, action) {
    try {
      await api("POST", "/api/app/campaigns/" + id + "/" + action, {});
      await loadCampaigns();
    } catch (err) {
      if (refs.campaigns) refs.campaigns.status.textContent = err.message || "Ação não concluída.";
    }
  }

  /* ---------------------------------------------------------------- *
   * histórico
   * ---------------------------------------------------------------- */

  function viewHistory() {
    const view = h("section", { class: "view", id: "view-history", hidden: true });
    const list = h("div", { class: "hist-list" });
    const status = h("p", { class: "micro", text: "" });
    view.append(
      h("div", { class: "section-head" },
        h("div", null, h("h2", null, "Histórico"), h("p", { class: "micro", text: "Últimas ligações finalizadas" }))),
      list, status);
    refs.stage.append(view);
    views.history = view;
    refs.history = { list, status };
  }

  async function loadHistory() {
    const H = refs.history;
    if (!H) return;
    H.status.textContent = "Carregando…";
    try {
      const summary = await api("GET", "/api/app/dashboard/summary");
      const recent = (summary && summary.recent) || [];
      H.list.replaceChildren();
      if (!recent.length) {
        H.list.append(h("div", { class: "empty" }, icon("clock", 26),
          h("b", { text: "Sem ligações ainda" }),
          h("p", { class: "micro", text: "As chamadas finalizadas aparecem aqui." })));
      } else {
        for (const call of recent) {
          const contact = call.contact || {};
          H.list.append(h("div", { class: "hist" },
            h("div", { class: "avatar", text: initials(contact.name, contact.phone) }),
            h("div", { class: "hist-main" },
              h("strong", { text: contact.name || fmtPhone(contact.phone) }),
              h("span", { class: "micro", text: fmtPhone(contact.phone) + (call.campaign && call.campaign.name ? " · " + call.campaign.name : "") })),
            pill(RESULT_LABEL[call.result] || call.result || "—", RESULT_KIND[call.result] || "muted"),
            h("span", { class: "micro hist-ago", text: fmtAgo(call.ended_at ? new Date(call.ended_at).getTime() : 0) })));
        }
      }
      H.status.textContent = "";
    } catch (err) {
      H.status.textContent = err.message || "Não foi possível carregar o histórico.";
    }
  }

  /* ---------------------------------------------------------------- *
   * responder quem ligou
   * ---------------------------------------------------------------- */

  function viewReply() {
    const view = h("section", { class: "view", id: "view-reply", hidden: true });

    const statusPill = pill("Desligada", "muted");
    const toggle = h("input", { type: "checkbox", class: "switch-input" });
    const textArea = h("textarea", {
      class: "reply-text",
      rows: "3",
      placeholder: "Oi {nome}! Vi que você me chamou. Segue o áudio e a proposta."
    });
    const audioSelect = h("select");
    const delayInput = h("input", { type: "number", min: "0", max: "120", inputmode: "numeric" });
    const repeatInput = h("input", { type: "number", min: "0", max: "720", inputmode: "numeric" });
    const onlyCalled = h("input", { type: "checkbox" });
    const fileInput = h("input", { type: "file", accept: ".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png", hidden: true });
    const docName = h("span", { class: "micro", text: "Nenhum PDF anexado" });
    const docBtn = h("button", { class: "btn ghost sm", type: "button" }, icon("upload", 13), h("span", { text: "PDF" }));
    const docClear = h("button", { class: "btn ghost sm", type: "button", hidden: true }, icon("x", 13), h("span", { text: "Tirar" }));
    const saveBtn = h("button", { class: "btn primary block", type: "button" }, icon("check", 15), h("span", { text: "Salvar resposta" }));
    const logList = h("div", { class: "reply-log" });
    const status = h("p", { class: "micro", text: "" });
    const hookLine = h("p", { class: "micro", text: "Conferindo o WhatsApp Web…" });
    const testInput = h("input", { placeholder: "11999998888", inputmode: "tel" });
    const testBtn = h("button", { class: "btn ghost sm", type: "button" }, h("span", { text: "Testar" }));
    const testOut = h("p", { class: "micro", text: "" });

    view.append(
      h("div", { class: "section-head" },
        h("div", null,
          h("h2", null, "Responder quem ligou"),
          h("p", { class: "micro", text: "Quem você chamou e voltar a falar recebe mensagem, áudio e PDF." })),
        statusPill),

      h("div", { class: "card stack" },
        h("div", { class: "row-between" },
          h("div", null,
            h("strong", { text: "Resposta automática" }),
            h("p", { class: "micro", text: "Sai pelo WhatsApp Web deste navegador." })),
          h("label", { class: "switch" }, toggle, h("i"))),

        h("label", { class: "field" }, h("span", { text: "Mensagem" }), textArea),
        h("label", { class: "field" }, h("span", { text: "Áudio" }), audioSelect),
        hookLine,

        h("div", { class: "reply-doc" }, docName, docBtn, docClear),

        h("div", { class: "reply-row" },
          h("label", { class: "field" }, h("span", { text: "Atraso (s)" }), delayInput),
          h("label", { class: "field" }, h("span", { text: "Não repetir (h)" }), repeatInput)),

        h("label", { class: "reply-check" }, onlyCalled, h("span", { text: "Só quem eu liguei e mandou mensagem" })),

        h("div", { class: "reply-row" },
          h("label", { class: "field" }, h("span", { text: "Testar número" }), testInput),
          testBtn),
        testOut,

        saveBtn, fileInput, status),

      h("div", { class: "card stack" },
        h("div", { class: "row-between" },
          h("strong", { text: "Últimas respostas" }),
          h("button", { class: "btn ghost sm", type: "button", title: "Atualizar", onClick: () => loadReply() }, icon("refresh", 13))),
        logList));

    refs.stage.append(view);
    views.reply = view;

    refs.reply = {
      statusPill, toggle, textArea, audioSelect, delayInput, repeatInput,
      onlyCalled, fileInput, docName, docBtn, docClear, saveBtn, logList, status, hookLine
    };

    toggle.addEventListener("change", () => {
      statusPill.textContent = toggle.checked ? "Ativa" : "Desligada";
      statusPill.className = "pill " + (toggle.checked ? "ok" : "muted");
      status.textContent = toggle.checked === !!reply.config.enabled ? "" : "Toque em salvar para aplicar.";
    });
    docBtn.addEventListener("click", () => fileInput.click());
    docClear.addEventListener("click", () => {
      reply.document = null;
      saveReply();
    });
    fileInput.addEventListener("change", () => uploadReplyDocument());
    saveBtn.addEventListener("click", () => saveReply());
    testBtn.addEventListener("click", async () => {
      const phone = testInput.value.replace(/\D/g, "");
      if (!phone) {
        testOut.textContent = "Digite o telefone com DDD.";
        return;
      }
      testBtn.disabled = true;
      testOut.textContent = "Conferindo…";
      try {
        const res = await api("POST", "/api/app/autoreply/test", { phone });
        const who = (res && res.contact && (res.contact.name || fmtPhone(res.contact.phone))) || fmtPhone(phone);
        testOut.textContent = res && res.would_reply
          ? "Vai responder " + who + " agora."
          : (res && res.message) || "Não vai responder este contato.";
      } catch (err) {
        testOut.textContent = err.message || "Não foi possível testar.";
      } finally {
        testBtn.disabled = false;
      }
    });
  }

  function paintReply() {
    const R = refs.reply;
    if (!R) return;
    const cfg = reply.config || {};
    R.toggle.checked = !!cfg.enabled;
    R.statusPill.textContent = cfg.enabled ? "Ativa" : "Desligada";
    R.statusPill.className = "pill " + (cfg.enabled ? "ok" : "muted");
    if (document.activeElement !== R.textArea) R.textArea.value = cfg.text || "";
    R.delayInput.value = String(cfg.delay_seconds == null ? 15 : cfg.delay_seconds);
    R.repeatInput.value = String(cfg.repeat_hours == null ? 24 : cfg.repeat_hours);
    R.onlyCalled.checked = cfg.only_called !== false;

    R.audioSelect.replaceChildren(h("option", { value: "", text: "Sem áudio" }));
    for (const audio of reply.audios) {
      R.audioSelect.append(h("option", { value: String(audio.id), text: audio.name || "Áudio " + audio.id }));
    }
    R.audioSelect.value = cfg.audio_id ? String(cfg.audio_id) : "";

    const doc = reply.document;
    R.docName.textContent = doc
      ? (doc.name || "Documento") + " · " + Math.max(1, Math.round(Number(doc.size_bytes || 0) / 1024)) + " KB"
      : "Nenhum PDF anexado";
    R.docClear.hidden = !doc;
    R.docBtn.querySelector("span").textContent = doc ? "Trocar" : "PDF";

    paintReplyLog();
  }

  function paintReplyLog() {
    const R = refs.reply;
    if (!R) return;
    const rows = reply.log || [];
    R.logList.replaceChildren();
    if (!rows.length) {
      R.logList.append(h("p", { class: "micro", text: "Nenhuma resposta ainda. Quando um contato que você chamou escrever, o envio aparece aqui." }));
      return;
    }
    for (const row of rows.slice(0, 8)) {
      const kind = row.status === "failed" ? "bad" : row.status === "pending" ? "warn" : "ok";
      const when = row.sent_at ? fmtAgo(new Date(row.sent_at).getTime()) : "";
      R.logList.append(h("div", { class: "item" },
        h("div", { class: "who" },
          h("span", { class: "avatar", text: initials(row.contact_name, row.phone) }),
          h("b", { text: row.contact_name || fmtPhone(row.phone) })),
        h("div", { class: "row" },
          pill(row.status === "failed" ? "Falhou" : row.status === "pending" ? "Pendente" : "Enviada", kind),
          h("span", { class: "micro", text: when }))));
    }
  }

  async function loadReply() {
    const R = refs.reply;
    if (!R || !snap || !snap.auth) return;
    R.status.textContent = "Carregando…";
    try {
      const cfg = await api("GET", "/api/app/autoreply");
      reply.config = (cfg && cfg.config) || {};
      reply.log = (cfg && cfg.log) || [];
      reply.document = (cfg && cfg.document) || null;
      if (!reply.audios.length) {
        const audios = await api("GET", "/api/app/audios");
        reply.audios = (audios && audios.audios) || [];
      }
      paintReply();
      R.status.textContent = "";
    } catch (err) {
      R.status.textContent = err.message || "Não foi possível carregar.";
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Não foi possível ler o arquivo."));
      reader.readAsDataURL(file);
    });
  }

  async function uploadReplyDocument() {
    const R = refs.reply;
    if (!R) return;
    const file = R.fileInput.files && R.fileInput.files[0];
    R.fileInput.value = "";
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      R.status.textContent = "O PDF precisa ter até 15 MB.";
      return;
    }
    R.status.textContent = "Enviando PDF…";
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await send({ type: "uploadDoc", name: file.name, mime: file.type, dataUrl: dataUrl });
      if (!res || res.ok === false) throw new Error((res && res.error) || "Falha no envio do PDF.");
      reply.document = res.data.document;
      await saveReply({ document_id: reply.document.id });
      R.status.textContent = "PDF anexado.";
    } catch (err) {
      R.status.textContent = err.message || "Falha no envio do PDF.";
    }
  }

  async function saveReply(patch) {
    const R = refs.reply;
    if (!R) return;
    const body = Object.assign({
      enabled: R.toggle.checked,
      text: R.textArea.value,
      audio_id: R.audioSelect.value ? Number(R.audioSelect.value) : null,
      document_id: reply.document ? reply.document.id : null,
      delay_seconds: Number(R.delayInput.value) || 0,
      repeat_hours: Number(R.repeatInput.value) || 0,
      only_called: R.onlyCalled.checked
    }, patch || {});
    R.saveBtn.disabled = true;
    try {
      const res = await api("POST", "/api/app/autoreply", body);
      reply.config = (res && res.config) || {};
      reply.log = (res && res.log) || [];
      reply.document = (res && res.document) || null;
      paintReply();
      R.status.textContent = reply.config.enabled ? "Resposta automática ativa." : "Resposta automática desligada.";
      R.statusPill.textContent = reply.config.enabled ? "Ativa" : "Desligada";
      R.statusPill.className = "pill " + (reply.config.enabled ? "ok" : "muted");
    } catch (err) {
      R.status.textContent = err.message || "Não foi possível salvar.";
    } finally {
      R.saveBtn.disabled = false;
    }
  }

  /* ---------------------------------------------------------------- *
   * cabeçalho / ciclo
   * ---------------------------------------------------------------- */

  function updateHeader(snapshot) {
    const engine = snapshot.engine || {};
    const wa = snapshot.wa || {};
    let cls = "dot idle";
    let text = "parado";

    if (engine.blocked) { cls = "dot bad"; text = "assinatura inativa"; }
    else if (wa.phase === "open" && wa.wppReady) { cls = "dot ok"; text = "WhatsApp conectado"; }
    else if (wa.phase === "qr") { cls = "dot warn"; text = "aguardando QR"; }
    else if (wa.phase === "no_tab") { cls = "dot idle"; text = "WhatsApp fechado"; }
    else if (wa.phase === "blocked") { cls = "dot bad"; text = "navegador desatualizado"; }
    else { cls = "dot warn"; text = PHASE_LABEL[wa.phase] || "conectando"; }

    if (snapshot.job && snapshot.live && snapshot.live.phase !== "ended") {
      cls = "dot accent live";
      text = PHASE_LABEL[snapshot.live.phase] || "em ligação";
    }
    refs.dot.className = cls;
    refs.connLabel.textContent = text;
  }

  function updateTick() {
    if (!snap || !refs.home) return;
    const live = snap.live;
    const job = snap.job;
    if (!job || (live && live.phase === "ended")) return;
    const startedAt = (live && live.startedAt) || job.startedAt || Date.now();
    const elapsed = fmtElapsed(Date.now() - startedAt);
    refs.home.jobTimer.textContent = elapsed;
    if (refs.home.callTimer) refs.home.callTimer.textContent = elapsed;
    if (refs.home.callPill) {
      refs.home.callPill.querySelector(".call-pill-text").textContent = "Em ligação · " + elapsed;
    }
  }

  function update(snapshot) {
    if (!snapshot || !snapshot.ok) return;
    snap = snapshot;
    if (!snapshot.auth) {
      if (mode !== "login") renderLogin((snapshot.engine && snapshot.engine.lastError) || "");
      return;
    }

    if (mode === "wizard") {
      updateHeader(snapshot);
      paintWizard();
      return;
    }

    if (mode !== "app") {
      if (snapshot.setupDone !== true) {
        const S = wizardState();
        renderWizard(S.ready ? (S.mic ? 2 : 1) : 0, "auto");
        updateHeader(snapshot);
        return;
      }
      mountApp(snapshot);
      return;
    }

    if (refs.nav) refs.nav.hidden = false;
    updateHome(snapshot);
    updateHeader(snapshot);
    paintHook(snapshot);
  }

  function paintHook(snapshot) {
    const R = refs.reply;
    if (!R || !R.hookLine) return;
    const wa = (snapshot && snapshot.wa) || {};
    const open = wa.phase === "open";
    const ok = open && !!wa.inboundHook;
    R.hookLine.textContent = !open
      ? "Abra o WhatsApp Web para ouvir as mensagens."
      : ok
        ? "Ouvindo mensagens diretas do WhatsApp Web."
        : "WhatsApp Web aberto, mas ainda conectando ao motor de mensagens.";
  }

  function act(type) {
    send({ type: type }).catch(() => null).finally(() => setTimeout(refresh, 250));
  }

  async function refresh() {
    try {
      const snapshot = await send({ type: "snapshot" });
      update(snapshot);
    } catch (err) {
      if (refs.dot) refs.dot.className = "dot bad";
      if (refs.connLabel) refs.connLabel.textContent = "sem resposta";
    }
  }

  async function start() {
    shell();
    await loadSettings();
    renderLogin();
    refresh();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(refresh, POLL_MS);
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(updateTick, 1000);
  }

  start();
})();
