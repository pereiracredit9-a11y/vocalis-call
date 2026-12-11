"use strict";

/* =========================================================================
   Vocalis Call — content script (isolated world)

   Ponte entre a pagina (window.postMessage) e o service worker
   (chrome.runtime). Tambem le o DOM do WhatsApp Web para descobrir a fase da
   conexao (aberto, QR, bloqueado) e oferece a faixa "Ativar audio".
   ========================================================================= */

(() => {
  const GUARD = "__vocalisContent";
  if (window[GUARD]) return;
  window[GUARD] = true;

  const ORIGIN = location.origin;
  const pending = new Map();
  let seq = 0;

  /* ---------------------------------------------------------------- *
   * ponte com a pagina
   * ---------------------------------------------------------------- */

  function toPage(payload) {
    window.postMessage(Object.assign({ __vocalis: true, dir: "toPage" }, payload), ORIGIN);
  }

  function request(method, args, timeoutMs) {
    const id = "c" + Date.now().toString(36) + (seq++).toString(36);
    const limit = timeoutMs || 20000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("A página do WhatsApp não respondeu (" + method + ")."));
      }, limit);
      pending.set(id, { resolve, reject, timer });
      toPage({ id, method, args: args || [] });
    });
  }

  function toBackground(msg) {
    try {
      const result = chrome.runtime.sendMessage(msg);
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch (err) {
      /* service worker dormindo: a proxima mensagem resolve */
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.__vocalis !== true) return;
    const msg = event.data;
    if (msg.dir === "toPage") return;

    if (msg.kind === "res" && msg.id) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.value);
      else entry.reject(new Error(msg.error || "Erro na página do WhatsApp."));
      return;
    }
    if (msg.kind === "live" && msg.jobId) {
      toBackground({ type: "callLive", jobId: msg.jobId, snap: msg.snap });
      return;
    }
    if (msg.kind === "done" && msg.jobId) {
      toBackground({ type: "callDone", jobId: msg.jobId, outcome: msg.outcome });
      return;
    }
    if (msg.kind === "inboundReady") {
      toBackground({ type: "inboundReady", chats: msg.chats });
      return;
    }
    if (msg.kind === "inbound") {
      toBackground({ type: "inbound", chatId: msg.chatId, phone: msg.phone, preview: msg.preview });
      return;
    }
    if (msg.kind === "photo" && msg.url) {
      toBackground({ type: "photo", jobId: msg.jobId, phone: msg.phone, url: msg.url });
    }
  });

  /* ---------------------------------------------------------------- *
   * leitura do DOM
   * ---------------------------------------------------------------- */

  function hasAny(selectors) {
    for (const selector of selectors) {
      try {
        if (document.querySelector(selector)) return true;
      } catch (err) {
        /* seletor invalido em algum build: ignora */
      }
    }
    return false;
  }

  function canvasDataUrl(canvas) {
    try {
      const url = canvas.toDataURL("image/png");
      return url && url.length > 900 ? url : null;
    } catch (err) {
      return null;
    }
  }

  function captureQr() {
    const holder = document.querySelector("div[data-ref]") || document.querySelector("[data-ref]");

    if (holder) {
      if (holder.tagName === "CANVAS") {
        const direct = canvasDataUrl(holder);
        if (direct) return direct;
      }
      const inner = holder.querySelector("canvas");
      if (inner) {
        const url = canvasDataUrl(inner);
        if (url) return url;
      }
      const img = holder.querySelector("img");
      const src = img && img.getAttribute("src");
      if (src && /^data:image\//.test(src)) return src;
    }

    const canvases = Array.from(document.querySelectorAll("canvas"));
    for (const canvas of canvases) {
      if (canvas.width < 120 || canvas.height < 120) continue;
      const ratio = Math.abs(canvas.width - canvas.height) / Math.max(canvas.width, canvas.height);
      if (ratio > 0.2) continue;
      const url = canvasDataUrl(canvas);
      if (url) return url;
    }
    return null;
  }

  function domPhase() {
    try {
      const connected = hasAny([
        "#pane-side",
        "#side",
        '[data-testid="chat-list"]',
        '[aria-label="Chat list"]',
        '[aria-label="Lista de conversas"]',
        'header [data-icon="menu"]',
        'div[aria-label][role="grid"]'
      ]);
      if (connected) return { phase: "open" };

      const qr = captureQr();
      if (qr) return { phase: "qr", qr: qr };

      const text = (document.body && document.body.textContent) || "";
      if (/não foi possível|unable to|atualize o google chrome|update google chrome/i.test(text.slice(0, 20000))) {
        return { phase: "blocked" };
      }
      return { phase: "connecting" };
    } catch (err) {
      return { phase: "connecting" };
    }
  }

  /* ---------------------------------------------------------------- *
   * faixa "Ativar audio"
   * ---------------------------------------------------------------- */

  const BANNER_ID = "vocalis-activate";
  let bannerShown = false;

  function setBanner(show) {
    const existing = document.getElementById(BANNER_ID);
    if (!show) {
      if (existing) existing.remove();
      bannerShown = false;
      return;
    }
    if (existing || bannerShown || !document.body) return;
    bannerShown = true;

    const button = document.createElement("button");
    button.id = BANNER_ID;
    button.type = "button";
    button.setAttribute("aria-label", "Ativar o áudio das ligações do Vocalis Call nesta aba");

    const title = document.createElement("span");
    title.textContent = "Vocalis Call";
    title.style.fontWeight = "700";

    const label = document.createElement("span");
    label.textContent = "Clique aqui para liberar o áudio das ligações nesta aba";

    const call = document.createElement("span");
    call.textContent = "Ativar →";
    call.style.fontWeight = "700";
    call.style.color = "#8ab4ff";

    button.append(title, label, call);
    Object.assign(button.style, {
      position: "fixed",
      top: "12px",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: "2147483647",
      display: "flex",
      alignItems: "center",
      gap: "12px",
      padding: "10px 16px",
      borderRadius: "14px",
      border: "1px solid rgba(59, 130, 246, 0.5)",
      background: "linear-gradient(180deg, #0d1524, #080d16)",
      color: "#eaf1ff",
      cursor: "pointer",
      font: "500 14px/1.3 Inter, Sora, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      boxShadow: "0 14px 34px rgba(0,0,0,.55), 0 0 24px -12px rgba(59, 130, 246, .8)"
    });

    button.addEventListener("click", () => {
      request("resumeAudio", [], 5000)
        .catch(() => false)
        .finally(() => {
          button.remove();
          bannerShown = false;
          toBackground({ type: "audioActivated" });
        });
    });

    document.body.appendChild(button);
  }

  /* ---------------------------------------------------------------- *
   * mensagens do service worker
   * ---------------------------------------------------------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === "probe") {
      const dom = domPhase();
      request("status", [], 8000)
        .then((page) => sendResponse({ dom: dom, page: page, quick: quickDiag() }))
        .catch(() => sendResponse({ dom: dom, page: null, quick: quickDiag() }));
      return true;
    }

    if (msg.type === "page") {
      const slow = msg.method === "requestMic";
      request(msg.method, msg.args || [], slow ? 60000 : 25000)
        .then((value) => sendResponse({ ok: true, data: value }))
        .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
      return true;
    }

    if (msg.type === "call") {
      toPage({ method: "call", jobId: msg.jobId, opts: msg.opts });
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "banner") {
      setBanner(msg.show === true);
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  /* ---------------------------------------------------------------- *
   * mensagem rapida: botao para mandar o audio configurado na conversa aberta
   * ---------------------------------------------------------------- */

  const QUICK_ID = "vocalis-quick-audio";
  // rotulo inicial: o botao nasce na hora seguinte a conversa abrir; o
  // servidor corrige para "audio", "audio + PDF" ou "PDF" depois
  let quickLabelText = "Enviar mensagem";
  let quickBusy = false;
  let quickWhy = "";
  let quickLoggedAt = 0;

  /* manda o motivo da ausencia para o log da extensao (throttle: 60s) */
  function quickWhyIs(text) {
    if (text === quickWhy) return;
    quickWhy = text;
    const now = Date.now();
    if (now - quickLoggedAt < 60000) return;
    quickLoggedAt = now;
    toBackground({ type: "quickLog", text: "Mensagem rápida: " + text, kind: "info" });
  }

  function quickAnchor() {
    const footer = document.querySelector("footer");
    if (footer) {
      const r = footer.getBoundingClientRect();
      if (r.height > 30 && r.width > 80) return { left: r.left, top: r.top };
    }
    // sem footer: ancora no proprio campo de digitacao, mas so dentro da conversa
    const main = document.querySelector("#main");
    const input = (main || document).querySelector(
      'div[contenteditable="true"][data-tab="10"], div[contenteditable="true"][data-tab="6"], ' +
      'div[contenteditable="true"][role="textbox"], div[contenteditable="true"]'
    );
    if (input) {
      const r = input.getBoundingClientRect();
      // o campo de busca da lista fica a esquerda: so aceita a metade direita
      const direita = r.left > window.innerWidth * 0.3;
      if (r.width > 40 && r.height > 8 && (!main || direita)) return { left: r.left, top: r.top };
    }
    // ultimo recurso: rodape da conversa
    if (main) {
      const r = main.getBoundingClientRect();
      if (r.height > 160) return { left: r.left, top: Math.round(r.bottom - 74) };
    }
    return null;
  }

  function quickPlace(btn) {
    const anchor = quickAnchor();
    if (!anchor || anchor.top < 60) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.style.left = Math.round(anchor.left + 10) + "px";
    btn.style.top = Math.round(anchor.top - 44) + "px";
  }

  function quickText(btn, text) {
    const label = btn.querySelector("[data-vq-label]");
    if (label) label.textContent = text;
  }

  function quickMount() {
    const existing = document.getElementById(QUICK_ID);
    if (existing) {
      quickPlace(existing);
      return;
    }
    if (!quickLabelText) return;
    if (!document.body) return;
    if (!quickAnchor()) {
      quickWhyIs("nenhuma conversa aberta (abra a conversa de quem respondeu).");
      return;
    }
    quickWhyIs("botão visível.");

    const btn = document.createElement("button");
    btn.id = QUICK_ID;
    btn.type = "button";
    btn.title = quickLabelText + " na conversa aberta";
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">' +
      '<path d="M12 15.5a3.2 3.2 0 0 0 3.2-3.2V6.4a3.2 3.2 0 1 0-6.4 0v5.9A3.2 3.2 0 0 0 12 15.5Z" fill="currentColor"/>' +
      '<path d="M6.6 11.6a5.4 5.4 0 0 0 10.8 0M12 17v3.2M9 20.2h6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>' +
      "</svg><span data-vq-label></span>";
    Object.assign(btn.style, {
      position: "fixed",
      zIndex: "2147483646",
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      padding: "7px 13px 7px 11px",
      borderRadius: "999px",
      border: "1px solid rgba(255, 255, 255, 0.18)",
      background: "linear-gradient(180deg, #0aa37f, #008069)",
      color: "#ffffff",
      font: "600 12.5px/1.1 Inter, Sora, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      cursor: "pointer",
      boxShadow: "0 10px 24px rgba(0, 0, 0, 0.45)",
      whiteSpace: "nowrap"
    });
    quickText(btn, quickLabelText);

    btn.addEventListener("click", async () => {
      if (quickBusy) return;
      quickBusy = true;
      btn.disabled = true;
      btn.style.opacity = "0.75";
      quickText(btn, "Enviando…");
      let ok = false;
      let message = "";
      try {
        const res = await chrome.runtime.sendMessage({ type: "quickReply" });
        ok = !!(res && res.ok);
        message = (res && res.error) || "";
      } catch (err) {
        message = "sem resposta da extensão.";
      }
      if (ok) {
        quickText(btn, "Enviado ✓");
        btn.title = "Enviado na conversa aberta";
      } else {
        const motivo = String(message || "falhou").replace(/\s+/g, " ").trim();
        quickText(btn, "Falha: " + motivo.slice(0, 26));
        btn.title = "Não enviou: " + motivo;
        quickWhyIs("envio falhou: " + motivo);
      }
      setTimeout(() => {
        quickBusy = false;
        btn.disabled = false;
        btn.style.opacity = "1";
        quickText(btn, quickLabelText);
        btn.title = quickLabelText + " na conversa aberta";
      }, 4200);
    });

    document.body.appendChild(btn);
    quickPlace(btn);
  }

  async function quickAsk() {
    try {
      const res = await chrome.runtime.sendMessage({ type: "quickInfo" });
      if (!res) return { offline: true, error: "a extensão demorou a responder" };
      if (res.ok === false) return { offline: true, error: String(res.error || "sem resposta") };
      return { offline: false, label: String(res.label || "") };
    } catch (err) {
      return { offline: true, error: "sem contato com o plano de fundo da extensão" };
    }
  }

  async function quickRefresh() {
    let answer = await quickAsk();
    // servidor acordando ou deploy: uma segunda tentativa antes de assumir falha
    if (answer.offline) answer = await quickAsk();

    let label = answer.label || "";
    if (answer.offline) quickWhyIs("servidor: " + answer.error + ".");
    else if (!label) quickWhyIs("nada configurado em Responder (texto, áudio ou PDF).");
    // sem servidor o botao aparece mesmo assim: o clique tenta de novo
    if (answer.offline) label = "Enviar mensagem";

    if (label !== quickLabelText) {
      quickLabelText = label;
      const old = document.getElementById(QUICK_ID);
      if (old) old.remove();
    }
    if (!quickLabelText) return;
    const btn = document.getElementById(QUICK_ID);
    if (btn) {
      btn.title = quickLabelText + " na conversa aberta";
      quickText(btn, quickLabelText);
      return;
    }
    quickMount();
  }

  function quickDiag() {
    const btn = document.getElementById(QUICK_ID);
    let version = "?";
    try {
      version = chrome.runtime.getManifest().version;
    } catch (err) {
      version = "sem_manifesto";
    }
    return {
      v: version,
      mounted: !!btn,
      hidden: btn ? btn.hidden === true : null,
      label: quickLabelText,
      why: quickWhy,
      main: !!document.querySelector("#main"),
      footer: !!document.querySelector("footer"),
      tela: location.pathname + location.hash
    };
  }

  quickRefresh();
  setInterval(quickRefresh, 20000);
  setInterval(quickMount, 1500);
  window.addEventListener("resize", () => {
    const btn = document.getElementById(QUICK_ID);
    if (btn) quickPlace(btn);
  });
  document.addEventListener(
    "scroll",
    () => {
      const btn = document.getElementById(QUICK_ID);
      if (btn) quickPlace(btn);
    },
    { capture: true, passive: true }
  );

  toBackground({ type: "waHello" });
})();
