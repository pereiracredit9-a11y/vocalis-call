"use strict";

/* =========================================================================
   Vocalis Call — envio de mensagem dentro da pagina do WhatsApp (MAIN world)

   Fica separado do page.js de proposito: e injetado sob demanda pelo worker
   (chrome.scripting), entao funciona mesmo quando a aba foi carregada com
   uma versao antiga do page.js. Expoe window.__vocalisSend(payload).
   ========================================================================= */

(() => {
  const VERSION = "2.2.4";
  if (window.__vocalisSendVersion === VERSION && typeof window.__vocalisSend === "function") return;
  window.__vocalisSendVersion = VERSION;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function readFile(dataUrl, filename, mime) {
    const raw = String(dataUrl || "");
    const comma = raw.indexOf(",");
    const head = comma >= 0 ? raw.slice(0, comma) : "";
    const body = comma >= 0 ? raw.slice(comma + 1) : "";
    const isB64 = /;base64/i.test(head);
    let bytes;
    if (isB64) {
      const bin = atob(body);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      const text = decodeURIComponent(body);
      bytes = new TextEncoder().encode(text);
    }
    const type = mime || (head.match(/data:([^;]+)/) || [])[1] || "application/octet-stream";
    return new File([bytes], filename || "arquivo", { type: type });
  }

  window.__vocalisSend = async function (payload) {
    try {
      const W = window.WPP;
      if (!W || !W.chat || typeof W.chat.sendFileMessage !== "function") {
        return { ok: false, error: "o WhatsApp Web ainda não está pronto nesta aba." };
      }
      const data = payload || {};
      const chatId = String(data.chatId || "").trim();
      if (!chatId) return { ok: false, error: "conversa de destino ausente." };

      const delay = Math.min(120000, Math.max(0, Number(data.delayMs) || 0));
      if (delay) await sleep(delay);

      const caption = String(data.text || "").trim();
      const captionOnFile = caption && caption.length <= 900 ? caption : "";
      const sent = [];

      if (data.audio && data.audio.dataUrl) {
        const name = data.audio.name || "audio.mp3";
        const mime = data.audio.mime || "audio/mpeg";
        await W.chat.sendFileMessage(chatId, readFile(data.audio.dataUrl, name, mime), {
          type: "audio",
          filename: name,
          mimetype: mime,
          isPtt: /ogg|opus/i.test(mime)
        });
        sent.push("audio");
      }

      if (data.document && data.document.dataUrl) {
        const name = data.document.name || "documento.pdf";
        const mime = data.document.mime || "application/pdf";
        await W.chat.sendFileMessage(chatId, readFile(data.document.dataUrl, name, mime), {
          type: "document",
          filename: name,
          mimetype: mime,
          caption: captionOnFile || undefined
        });
        sent.push("documento");
        if (caption && !captionOnFile) {
          await W.chat.sendTextMessage(chatId, caption);
          sent.push("mensagem");
        }
      } else if (caption) {
        await W.chat.sendTextMessage(chatId, caption);
        sent.push("mensagem");
      }

      if (!sent.length) return { ok: false, error: "nada para enviar (sem texto, áudio ou PDF)." };
      return { ok: true, sent: sent };
    } catch (err) {
      const message = (err && (err.message || err.reason)) || String(err);
      return { ok: false, error: String(message).slice(0, 220) };
    }
  };
})();
