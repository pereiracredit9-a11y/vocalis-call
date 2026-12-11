/* Vocalis Call - "Responder quem ligou": mensagem + audio + PDF automaticos
   para quem voce chamou e voltou a falar no WhatsApp. */

import { get, post, h, mount, fmt, toast, pill, icon, emptyState, getToken } from "../core.js";

function uploadFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/app/documents/upload");
    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let payload = null;
      try { payload = JSON.parse(xhr.responseText || "{}"); } catch { payload = null; }
      if (xhr.status >= 200 && xhr.status < 300) { resolve(payload); return; }
      const err = new Error((payload && payload.error) || `HTTP ${xhr.status}`);
      err.status = xhr.status;
      reject(err);
    };
    xhr.onerror = () => reject(new Error("Falha de rede ao enviar o arquivo"));
    const fd = new FormData();
    fd.append("file", file);
    fd.append("name", file.name.replace(/\.[^.]+$/, ""));
    xhr.send(fd);
  });
}

function sizeText(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export async function render(view) {
  let data = { config: {}, audio: null, document: null, log: [] };
  let audios = [];

  const state = {
    enabled: false,
    text: "",
    audio_id: "",
    document_id: "",
    delay_seconds: 15,
    repeat_hours: 24,
    only_called: true,
  };

  const saveBtn = h("button", { class: "btn primary", type: "button" }, h("span", { html: icon("check", 15) }), "Salvar resposta");
  const statusPill = h("span", { class: "pill" }, "Carregando");
  const logList = h("div", { class: "stack", style: { gap: "8px" } });
  const docBox = h("div", { class: "stack", style: { gap: "8px" } });
  const audioSelect = h("select", { class: "select" });
  const textArea = h("textarea", { class: "input", rows: "7", style: { minHeight: "190px" }, placeholder: "Ex.: Oi! Vi que voce me chamou. Segue um audio e o material em PDF." });
  const delayInput = h("input", { class: "input", type: "number", min: "0", max: "120" });
  const repeatInput = h("input", { class: "input", type: "number", min: "0", max: "720" });
  const onlyCalled = h("input", { type: "checkbox" });
  const toggle = h("input", { type: "checkbox" });
  const fileInput = h("input", { type: "file", accept: ".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png", style: { display: "none" } });
  const testPhone = h("input", { class: "input", placeholder: "Telefone com DDD: 11999998888", style: { maxWidth: "260px" } });
  const testBtn = h("button", { class: "btn ghost", type: "button" }, h("span", { html: icon("search", 15) }), "Testar");
  const testOut = h("div", { class: "dim", style: { fontSize: "12px", minHeight: "16px" } }, "");

  const root = h("div", { class: "stack" },
    h("div", { class: "grid c2", style: { alignItems: "start" } },
      h("section", { class: "card" },
        h("div", { class: "card-body stack" },
          h("div", { class: "row between" },
            h("div", null,
              h("b", null, "Resposta automatica"),
              h("div", { class: "dim", style: { fontSize: "11.5px" } }, "Ligada, ela responde sozinha no WhatsApp Web da extensao.")),
            h("div", { class: "row", style: { gap: "12px" } },
              statusPill,
              h("label", { class: "sw" }, toggle, h("span", { class: "sw-track" })))),

          h("div", { class: "field" },
            h("label", null, "Mensagem"),
            textArea,
            h("span", { class: "hint" }, "Use {nome} para o primeiro nome do contato. Pode ficar vazio se for enviar so audio/PDF.")),

          h("div", { class: "grid c2" },
            h("div", { class: "field" }, h("label", null, "Audio (opcional)"), audioSelect),
            h("div", { class: "field" }, h("label", null, "PDF / documento (opcional)"), docBox)),

          h("div", { class: "grid c2" },
            h("div", { class: "field" },
              h("label", null, "Atraso do envio (segundos)"),
              delayInput,
              h("span", { class: "hint" }, "Espera esse tempo depois da mensagem do contato.")),
            h("div", { class: "field" },
              h("label", null, "Nao repetir antes de (horas)"),
              repeatInput,
              h("span", { class: "hint" }, "0 = responde toda vez que a pessoa falar."))),

          h("label", { class: "check" }, onlyCalled, "Responder apenas quem eu liguei e mandou mensagem"),

          h("div", { class: "row", style: { gap: "10px" } }, saveBtn,
            h("span", { class: "dim", style: { fontSize: "11.5px" } }, "Mensagem, audio e PDF chegam na mesma conversa.")),
          fileInput))),

    h("section", { class: "card" },
      h("div", { class: "card-body stack" },
        h("div", { class: "row between" },
          h("b", null, "Ultimas respostas automaticas"),
          h("span", { class: "dim", style: { fontSize: "11.5px" } }, "So contatos que voce chamou aparecem aqui.")),
        logList)),

    h("section", { class: "card" },
      h("div", { class: "card-body stack" },
        h("b", null, "Testar um numero"),
        h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
          testPhone,
          testBtn),
        testOut)));

  mount(view, root);

  // ------------------------------------------------------------ dados
  async function load() {
    try {
      const [cfg, audioData] = await Promise.all([get("/app/autoreply"), get("/app/audios")]);
      data = cfg;
      audios = (audioData && audioData.audios) || [];
      const c = data.config || {};
      state.enabled = !!c.enabled;
      state.text = c.text || "";
      state.audio_id = c.audio_id ? String(c.audio_id) : "";
      state.document_id = c.document_id ? String(c.document_id) : "";
      state.delay_seconds = c.delay_seconds != null ? c.delay_seconds : 15;
      state.repeat_hours = c.repeat_hours != null ? c.repeat_hours : 24;
      state.only_called = c.only_called !== false;
      paint();
    } catch (err) {
      toast(err.message || "Nao foi possivel carregar a resposta automatica", { kind: "bad" });
    }
  }

  function paint() {
    toggle.checked = state.enabled;
    textArea.value = state.text;
    delayInput.value = String(state.delay_seconds);
    repeatInput.value = String(state.repeat_hours);
    onlyCalled.checked = state.only_called;
    statusPill.textContent = state.enabled ? "Ativa" : "Desligada";
    statusPill.className = "pill " + (state.enabled ? "ok" : "muted");

    audioSelect.replaceChildren(
      h("option", { value: "" }, "Nenhum audio"),
      ...audios.map((a) => h("option", { value: String(a.id) }, `${a.name}${a.duration_ms ? " (" + fmt.dur(a.duration_ms) + ")" : ""}`)));
    audioSelect.value = state.audio_id;

    const doc = data.document;
    docBox.replaceChildren(
      h("div", { class: "row", style: { gap: "8px" } },
        h("button", { class: "btn ghost sm", type: "button", onClick: () => fileInput.click() }, h("span", { html: icon("upload", 14) }), doc ? "Trocar arquivo" : "Enviar PDF"),
        doc ? h("button", { class: "btn danger sm", type: "button", onClick: () => removeDocument() }, h("span", { html: icon("trash", 14) }), "Remover") : null),
      h("span", { class: "hint" }, doc ? `${doc.name} · ${sizeText(doc.size_bytes)}` : "Nenhum PDF anexado"));

    renderLog();
  }

  function renderLog() {
    const rows = data.log || [];
    if (!rows.length) {
      logList.replaceChildren(emptyState(icon("inbox", 32), "Nenhuma resposta ainda",
        "Quando um contato que voce chamou mandar mensagem, o envio aparece aqui."));
      return;
    }
    const REASON = {
      unknown_contact: "contato fora da base",
      not_called: "ainda nao foi chamado",
      recent: "ja respondido dentro do intervalo",
      duplicate: "mensagem repetida",
      empty: "sem texto, audio ou PDF",
    };
    logList.replaceChildren(...rows.map((row) => {
      const skipped = row.status === "skipped";
      const reason = skipped ? (REASON[row.error] || row.error || "nao respondida") : "";
      return h("div", { class: "row between", style: { gap: "10px" } },
        h("div", { class: "row", style: { gap: "8px", minWidth: 0 } },
          h("span", { class: "avatar", text: fmt.initials(row.contact_name, row.phone) }),
          h("div", { style: { minWidth: 0 } },
            h("div", { style: { fontSize: "12.5px", fontWeight: 600 } }, row.contact_name || fmt.phone(row.phone)),
            h("div", { class: "dim", style: { fontSize: "11px" } }, fmt.phone(row.phone)),
            reason ? h("div", { class: "dim", style: { fontSize: "10.5px", color: "var(--warn, #f0b45a)" } }, reason) : null)),
        h("div", { class: "row", style: { gap: "8px" } },
          row.status === "failed"
            ? pill("Falhou", "bad")
            : row.status === "pending"
              ? pill("Pendente", "warn")
              : skipped
                ? pill("Pulada", "warn")
                : pill("Enviada", "ok"),
          h("span", { class: "dim", style: { fontSize: "11px", whiteSpace: "nowrap" } }, fmt.datetime(row.sent_at))));
    }));
  }

  // ------------------------------------------------------------ acoes
  toggle.addEventListener("change", () => { state.enabled = toggle.checked; });
  textArea.addEventListener("input", () => { state.text = textArea.value; });
  audioSelect.addEventListener("change", () => { state.audio_id = audioSelect.value; });
  delayInput.addEventListener("input", () => { state.delay_seconds = Number(delayInput.value) || 0; });
  repeatInput.addEventListener("input", () => { state.repeat_hours = Number(repeatInput.value) || 0; });
  onlyCalled.addEventListener("change", () => { state.only_called = onlyCalled.checked; });

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      const res = await post("/app/autoreply", {
        enabled: state.enabled,
        text: state.text,
        audio_id: state.audio_id ? Number(state.audio_id) : null,
        document_id: state.document_id ? Number(state.document_id) : null,
        delay_seconds: state.delay_seconds,
        repeat_hours: state.repeat_hours,
        only_called: state.only_called,
      });
      data = res;
      paint();
      toast(state.enabled ? "Resposta automatica ativada" : "Resposta automatica desligada", { kind: "ok" });
    } catch (err) {
      toast(err.message || "Nao foi possivel salvar", { kind: "bad" });
    } finally {
      saveBtn.disabled = false;
    }
  });

  fileInput.addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      toast("O PDF precisa ter ate 15 MB", { kind: "bad" });
      return;
    }
    try {
      const res = await uploadFile(file, () => {});
      state.document_id = String(res.document.id);
      data.document = res.document;
      await save({ document_id: res.document.id });
      paint();
      toast("Documento anexado", { kind: "ok" });
    } catch (err) {
      toast(err.message || "Falha no envio do PDF", { kind: "bad" });
    }
  });

  async function removeDocument() {
    try {
      if (data.document) {
        await fetch(`/api/app/documents/${data.document.id}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${getToken()}` },
        });
      }
      data.document = null;
      state.document_id = "";
      await save({ document_id: null });
      paint();
      toast("Documento removido", { kind: "ok" });
    } catch (err) {
      toast(err.message || "Nao foi possivel remover", { kind: "bad" });
    }
  }

  testBtn.addEventListener("click", async () => {
    const phone = testPhone.value.replace(/\D/g, "");
    if (!phone) {
      testOut.textContent = "Digite o telefone com DDD.";
      testOut.style.color = "var(--warn)";
      return;
    }
    testBtn.disabled = true;
    testOut.textContent = "Conferindo...";
    testOut.style.color = "";
    try {
      const res = await post("/app/autoreply/test", { phone });
      const who = res.contact && (res.contact.name || fmt.phone(res.contact.phone));
      testOut.textContent = res.would_reply
        ? `Vai responder ${who || fmt.phone(phone)} agora.`
        : `${res.message}${res.contact ? " (" + who + ")" : ""}`;
      testOut.style.color = res.would_reply ? "var(--ok)" : "var(--warn)";
    } catch (err) {
      testOut.textContent = err.message || "Nao foi possivel testar";
      testOut.style.color = "var(--bad)";
    } finally {
      testBtn.disabled = false;
    }
  });

  async function save(patch) {    const payload = Object.assign({
      enabled: state.enabled,
      text: state.text,
      audio_id: state.audio_id ? Number(state.audio_id) : null,
      document_id: state.document_id ? Number(state.document_id) : null,
      delay_seconds: state.delay_seconds,
      repeat_hours: state.repeat_hours,
      only_called: state.only_called,
    }, patch || {});
    data = await post("/app/autoreply", payload);
    return data;
  }

  await load();
}
