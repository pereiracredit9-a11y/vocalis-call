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
        .then((page) => sendResponse({ dom: dom, page: page }))
        .catch(() => sendResponse({ dom: dom, page: null }));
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

  toBackground({ type: "waHello" });
})();
