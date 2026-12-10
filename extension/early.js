"use strict";

/* =========================================================================
   Vocalis Call — early hook (MAIN world, document_start)

   Roda antes do WhatsApp Web montar a aplicação e apenas coleta os erros do
   wa-js (vendor/wppconnect-wa.js) para o painel explicar quando o motor não
   carrega. Nada aqui altera o comportamento da página.
   ========================================================================= */

(() => {
  if (window.__vocalisWppErrors) return;
  window.__vocalisWppErrors = [];

  const keep = (message) => {
    const list = window.__vocalisWppErrors;
    if (list.length >= 5) list.shift();
    list.push(String(message).slice(0, 200));
  };

  window.addEventListener(
    "error",
    (event) => {
      const stack = String((event.error && event.error.stack) || "");
      const file = event.filename || "";
      if (/wppconnect-wa\.js/.test(file) || /wppconnect-wa\.js/.test(stack)) {
        keep(event.message || String(event.error));
      }
    },
    true
  );

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const stack = String((reason && reason.stack) || "");
    if (/wppconnect-wa\.js/.test(stack)) {
      keep(String((reason && reason.message) || reason));
    }
  });
})();
