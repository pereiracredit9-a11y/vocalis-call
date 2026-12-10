/* Vocalis Call - pagina de audios: envio de arquivo, TTS e player. */

import { get, post, h, mount, fmt, toast, pill, icon, emptyState, modal, getToken, del as apiDelete } from "../core.js";

const PROVIDERS = [
  { id: "offline", label: "Offline - tom de demonstracao" },
  { id: "openai", label: "OpenAI" },
  { id: "elevenlabs", label: "ElevenLabs" },
  { id: "fish", label: "Fish Audio" },
];

const VOICES = ["nova", "alloy", "echo", "fable", "onyx", "shimmer"];

function sizeText(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export async function render(view) {
  let audios = [];
  let totals = { total: 0, total_duration_ms: 0 };
  let notice = "";

  let player = null;
  let playingId = null;
  const playButtons = new Map();

  // ------------------------------------------------------------ estrutura
  const sub = h("p", null, "Carregando audios...");
  const noticeHost = h("div");
  const grid = h("div", { class: "grid c3" });

  const progressText = h("div", { class: "dim", style: { fontSize: "11.5px" } }, "");
  const progressBar = h("div", { class: "bar" }, h("i", { style: { width: "0%" } }));
  const progressWrap = h("div", { class: "stack", style: { width: "280px", maxWidth: "100%", gap: "6px", display: "none" } },
    progressText, progressBar);

  const fileInput = h("input", {
    type: "file",
    accept: "audio/*,video/mp4,.ogg,.mp3,.wav,.m4a,.opus,.mp4",
    style: { display: "none" },
    onChange: (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (file) upload(file);
    },
  });

  const dropZone = h("div", {
    class: "qr-zone",
    onDragOver: (e) => { e.preventDefault(); },
    onDrop: (e) => {
      e.preventDefault();
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) upload(file);
    },
  },
    h("span", { html: icon("upload", 26), style: { color: "var(--text-3)" } }),
    h("div", { class: "dim" }, "Arraste um audio aqui ou escolha um arquivo"),
    h("button", { class: "btn primary sm", onClick: () => fileInput.click() }, "Escolher arquivo"),
    h("div", { class: "dim", style: { fontSize: "11.5px" } }, "mp3, ogg, wav, m4a, opus ou mp4 - ate 20 MB"),
    fileInput,
    progressWrap,
  );

  const root = h("div", { class: "stack" },
    h("div", { class: "page-head" },
      h("div", null, h("h2", null, "Audios"), sub),
      h("div", { class: "actions" },
        h("button", { class: "btn ghost", onClick: openRecorder },
          h("span", { html: icon("mic", 15) }), "Gravar audio"),
        h("button", { class: "btn ghost", onClick: openTts },
          h("span", { html: icon("waveform", 15) }), "Gerar por IA"),
        h("button", { class: "btn primary", onClick: () => fileInput.click() },
          h("span", { html: icon("upload", 15) }), "Enviar audio"),
      ),
    ),
    noticeHost,
    h("div", { class: "card" }, h("div", { class: "card-body" }, dropZone)),
    grid,
  );

  mount(view, root);
  await load();
  return () => stopPlayback();

  // ------------------------------------------------------------ carga
  async function load() {
    try {
      const res = await get("/app/audios");
      audios = res.audios || [];
      totals = {
        total: Number(res.total || 0),
        total_duration_ms: Number(res.total_duration_ms || 0),
      };
      sub.textContent = `${fmt.num(totals.total)} audio(s) - ${fmt.dur(totals.total_duration_ms)} no total`;
      renderNotice();
      renderGrid();
    } catch (err) {
      mount(grid, h("div", { class: "card", style: { gridColumn: "1 / -1" } },
        emptyState(icon("waveform", 34), "Nao foi possivel carregar", err.message || "Tente de novo.")));
    }
  }

  function renderNotice() {
    if (!notice) { mount(noticeHost); return; }
    mount(noticeHost, h("div", { class: "card" },
      h("div", { class: "card-body row wrap", style: { gap: "10px" } },
        pill("Previa", "warn"),
        h("div", { class: "muted", style: { flex: "1", minWidth: "220px", fontSize: "12.5px" } }, notice),
        h("button", {
          class: "btn ghost sm",
          onClick: () => { notice = ""; renderNotice(); },
        }, "Entendi"),
      )));
  }

  // ------------------------------------------------------------ grid
  function renderGrid() {
    if (!audios.length) {
      mount(grid, h("div", { class: "card", style: { gridColumn: "1 / -1" } },
        emptyState(
          icon("waveform", 34),
          "Nenhum audio ainda",
          "Envie um arquivo gravado ou gere uma voz a partir de um texto. O audio escolhido na campanha toca quando a pessoa atende.",
          h("div", { class: "row", style: { gap: "8px" } },
            h("button", { class: "btn primary sm", onClick: openTts }, "Gerar por IA"),
            h("button", { class: "btn ghost sm", onClick: () => fileInput.click() }, "Enviar audio"),
          ),
        )));
      return;
    }
    mount(grid, audios.map(audioCard));
  }

  function audioCard(a) {
    const playBtn = h("button", {
      class: "play-btn",
      type: "button",
      "aria-label": "Tocar audio",
      onClick: () => togglePlay(a, playBtn),
    }, h("span", { html: icon("play", 14) }));
    playButtons.set(a.id, playBtn);

    const meta = [
      fmt.dur(a.duration_ms),
      sizeText(a.size_bytes),
      fmt.date(a.created_at),
    ].join(" - ");

    return h("div", { class: "card" },
      h("div", { class: "card-body stack", style: { gap: "11px" } },
        h("div", { class: "row", style: { gap: "11px" } },
          playBtn,
          h("div", { style: { minWidth: 0, flex: "1" } },
            h("div", { class: "truncate", style: { fontWeight: 620 }, title: a.name }, a.name),
            h("div", { class: "dim", style: { fontSize: "11.5px" } }, meta),
          ),
          h("button", {
            class: "btn ghost icon sm",
            title: "Excluir audio",
            onClick: () => confirmDelete(a),
          }, h("span", { html: icon("trash", 14) })),
        ),
        h("div", { class: "row wrap", style: { gap: "6px" } },
          pill(a.kind === "tts" ? "Gerado por IA" : "Enviado", a.kind === "tts" ? "info" : "idle", false),
          a.voice ? pill(a.voice, "info", false) : null,
          a.duration_ms ? null : pill("duracao desconhecida", "warn"),
        ),
        a.text
          ? h("div", { class: "dim", style: { fontSize: "11.5px", lineHeight: "1.45", maxHeight: "34px", overflow: "hidden" } }, a.text)
          : null,
      ),
    );
  }

  // ------------------------------------------------------------ player
  function setPlayIcon(id, playing) {
    const btn = playButtons.get(id);
    if (!btn) return;
    btn.replaceChildren(h("span", { html: icon(playing ? "pause" : "play", 14) }));
    btn.setAttribute("aria-label", playing ? "Pausar audio" : "Tocar audio");
  }

  function stopPlayback() {
    if (player) {
      player.pause();
      player.onended = null;
      player.onerror = null;
      player = null;
    }
    if (playingId !== null) {
      setPlayIcon(playingId, false);
      playingId = null;
    }
  }

  function togglePlay(a, btn) {
    if (playingId === a.id && player) {
      if (player.paused) { player.play().catch(() => { stopPlayback(); }); setPlayIcon(a.id, true); }
      else { player.pause(); setPlayIcon(a.id, false); }
      return;
    }
    stopPlayback();
    player = new Audio(`${a.url}?token=${encodeURIComponent(getToken())}`);
    playingId = a.id;
    player.onended = () => stopPlayback();
    player.onerror = () => {
      stopPlayback();
      toast("Nao foi possivel tocar este audio", { kind: "bad" });
    };
    setPlayIcon(a.id, true);
    player.play().catch(() => {
      stopPlayback();
      toast("O navegador bloqueou o play. Clique de novo no botao.", { kind: "warn" });
    });
  }

  // ------------------------------------------------------------ upload
  function setProgress(ratio) {
    const pct = Math.max(0, Math.min(1, ratio)) * 100;
    progressBar.firstElementChild.style.width = `${pct}%`;
  }

  async function upload(file) {
    if (file.size > 20 * 1024 * 1024) {
      toast(`"${file.name}" tem ${sizeText(file.size)}. O limite e 20 MB.`, { kind: "bad" });
      return;
    }
    progressWrap.style.display = "";
    progressText.textContent = `Enviando ${file.name}`;
    setProgress(0);
    try {
      const res = await uploadRequest(file, setProgress);
      toast(`Audio "${res.audio.name}" enviado`, { kind: "ok" });
      await load();
    } catch (err) {
      toast(err.message || "Falha no envio do arquivo", { kind: "bad" });
    } finally {
      progressWrap.style.display = "none";
      progressText.textContent = "";
      setProgress(0);
    }
  }

  function uploadRequest(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/app/audios/upload");
      const token = getToken();
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total) onProgress(e.loaded / e.total);
      };
      xhr.onload = () => {
        let payload = null;
        try { payload = JSON.parse(xhr.responseText || "{}"); } catch { payload = null; }
        if (xhr.status >= 200 && xhr.status < 300) { resolve(payload); return; }
        const err = new Error((payload && payload.error) || `HTTP ${xhr.status}`);
        err.code = payload && payload.code;
        err.status = xhr.status;
        if (xhr.status === 401) location.hash = "#/login";
        reject(err);
      };
      xhr.onerror = () => reject(new Error("Falha de rede ao enviar o arquivo"));
      const fd = new FormData();
      fd.append("file", file);
      fd.append("name", file.name.replace(/\.[^.]+$/, ""));
      xhr.send(fd);
    });
  }

  // ------------------------------------------------------------ gravar
  function openRecorder() {
    const nameInput = h("input", { class: "input", placeholder: "Ex.: Aviso promocao de segunda" });
    const clock = h("div", { class: "rec-clock" }, "00:00");
    const bars = Array.from({ length: 44 }, () => h("i"));
    const meter = h("div", { class: "rec-meter" }, bars);
    const hint = h("div", { class: "rec-hint" }, "Clique em gravar e fale perto do microfone.");
    const label = h("span", { class: "rec-label" }, "Gravar");
    const btn = h("button", {
      class: "rec-btn", type: "button",
      onClick: () => { if (recorder && recorder.state === "recording") stop(); else start(); },
    }, h("span", { class: "rec-core" }), label);
    const preview = h("audio", { class: "rec-preview", controls: true, style: { display: "none" } });
    const meta = h("div", { class: "rec-meta" }, "");
    const stage = h("div", { class: "rec-stage" }, clock, meter, btn, hint, preview, meta);

    let stream = null, recorder = null, chunks = [], blob = null;
    let timerId = 0, rafId = 0, startedAt = 0, ctxAudio = null, analyser = null;
    paintMeter(0);

    const mmss = (ms) => {
      const total = Math.floor(ms / 1000);
      return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    };

    function paintMeter(level) {
      bars.forEach((b, i) => {
        const weight = 0.35 + Math.abs(Math.sin((i / bars.length) * Math.PI)) * 0.65;
        const hgt = 22 + Math.min(1, level * 1.9) * weight * 78;
        b.style.height = `${hgt}%`;
        b.style.opacity = `${0.45 + Math.min(1, level * 1.6) * 0.55}`;
      });
    }

    function tick() {
      clock.textContent = mmss(Date.now() - startedAt);
    }

    function loop() {
      if (!analyser) return;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) { const d = (v - 128) / 128; sum += d * d; }
      paintMeter(Math.min(1, Math.sqrt(sum / data.length) * 4));
      rafId = requestAnimationFrame(loop);
    }

    function teardown() {
      cancelAnimationFrame(rafId); rafId = 0;
      clearInterval(timerId); timerId = 0;
      if (ctxAudio) { ctxAudio.close().catch(() => {}); ctxAudio = null; analyser = null; }
      if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
      paintMeter(0);
    }

    function reset() {
      blob = null;
      chunks = [];
      preview.pause();
      preview.removeAttribute("src");
      preview.load();
      preview.style.display = "none";
      meta.textContent = "";
      clock.textContent = "00:00";
      hint.textContent = "Clique em gravar e fale perto do microfone.";
      hint.classList.remove("bad", "ok");
      stage.classList.remove("has-audio");
    }

    function mime() {
      if (!window.MediaRecorder) return "";
      const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
      return options.find((m) => MediaRecorder.isTypeSupported(m)) || "";
    }

    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        hint.textContent = "Este navegador nao libera o microfone nesta pagina. Abra o painel em http://localhost ou https.";
        hint.classList.add("bad");
        return;
      }
      reset();
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        hint.textContent = "Sem acesso ao microfone. Libere a permissao no navegador e tente de novo.";
        hint.classList.add("bad");
        return;
      }
      try {
        ctxAudio = new (window.AudioContext || window.webkitAudioContext)();
        analyser = ctxAudio.createAnalyser();
        analyser.fftSize = 512;
        ctxAudio.createMediaStreamSource(stream).connect(analyser);
        loop();
      } catch { analyser = null; }

      const type = mime();
      recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        teardown();
        btn.classList.remove("recording");
        label.textContent = "Gravar de novo";
        if (!chunks.length) {
          hint.textContent = "Nada foi gravado. Tente de novo.";
          hint.classList.add("bad");
          return;
        }
        blob = new Blob(chunks, { type: chunks[0].type || type || "audio/webm" });
        preview.src = URL.createObjectURL(blob);
        preview.style.display = "";
        const mb = blob.size / (1024 * 1024);
        meta.textContent = `${mmss(Date.now() - startedAt)} · ${mb < 1 ? Math.round(blob.size / 1024) + " KB" : mb.toFixed(1) + " MB"}`;
        hint.textContent = "Ouça antes de salvar. Se quiser, grave de novo.";
        hint.classList.remove("bad");
        hint.classList.add("ok");
        stage.classList.add("has-audio");
      };
      recorder.start(250);
      startedAt = Date.now();
      timerId = setInterval(tick, 250);
      btn.classList.add("recording");
      label.textContent = "Parar";
      hint.textContent = "Gravando... fale normalmente.";
      hint.classList.remove("bad", "ok");
    }

    function stop() {
      if (recorder && recorder.state !== "inactive") recorder.stop();
    }

    modal({
      title: "Gravar audio",
      sub: "Use o microfone do computador e salve direto na biblioteca",
      body: h("div", { class: "stack", style: { gap: "14px" } },
        h("div", { class: "field" },
          h("label", null, "Nome do audio"),
          nameInput,
          h("div", { class: "hint" }, "Em branco, o arquivo entra como Gravacao seguida da data.")),
        stage,
      ),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Salvar audio",
          kind: "primary",
          onClick: async () => {
            if (recorder && recorder.state === "recording") {
              hint.textContent = "Pare a gravacao antes de salvar.";
              hint.classList.add("bad");
              return false;
            }
            if (!blob) {
              hint.textContent = "Grave primeiro para poder salvar.";
              hint.classList.add("bad");
              return false;
            }
            const ext = (blob.type.includes("ogg") ? "ogg" : blob.type.includes("mp4") ? "m4a" : "webm");
            const base = nameInput.value.trim()
              || `Gravacao ${new Date().toLocaleDateString("pt-BR")} ${new Date().toLocaleTimeString("pt-BR").slice(0, 5)}`;
            const file = new File([blob], `${base.replace(/[\\/:*?"<>|]/g, "-")}.${ext}`, { type: blob.type || "audio/webm" });
            progressWrap.style.display = "";
            progressText.textContent = `Enviando ${file.name}`;
            setProgress(0);
            try {
              const res = await uploadRequest(file, setProgress);
              toast(`Audio "${res.audio.name}" salvo`, { kind: "ok" });
              teardown();
              await load();
            } catch (err) {
              hint.textContent = err.message || "Falha ao enviar a gravacao.";
              hint.classList.add("bad");
              setProgress(0);
              progressWrap.style.display = "none";
              return false;
            } finally {
              progressWrap.style.display = "none";
              progressText.textContent = "";
            }
          },
        },
      ],
      onClose: () => teardown(),
    });
  }

  // ------------------------------------------------------------ gerar por IA
  function openTts() {
    const nameInput = h("input", { class: "input", placeholder: "Ex.: Aviso promocao (opcional)" });
    const textArea = h("textarea", {
      class: "input",
      rows: "6",
      placeholder: "Oi {nome}, aqui e da equipe da Loja. Passando para avisar que sua condicao {plano} vence hoje.",
    });
    const provider = h("select", { class: "select" }, PROVIDERS.map((p) => h("option", { value: p.id }, p.label)));
    provider.value = "offline";
    const voice = h("input", { class: "input", list: "ligon-vozes", placeholder: "nova", value: "nova" });
    const voiceList = h("datalist", { id: "ligon-vozes" }, VOICES.map((v) => h("option", { value: v })));
    const note = h("div", { style: { fontSize: "12.5px", minHeight: "16px", color: "var(--bad)" } });

    const body = h("div", { class: "stack", style: { gap: "13px" } },
      h("div", { class: "field" }, h("label", null, "Nome do audio"), nameInput),
      h("div", { class: "field" },
        h("label", null, "Texto"),
        textArea,
        h("div", { class: "hint" },
          "Use variaveis entre chaves: {nome}, {telefone} e as variaveis do contato, como {plano}. "
          + "A duracao e estimada em cerca de 14 caracteres por segundo.")),
      h("div", { class: "grid c2", style: { gap: "12px" } },
        h("div", { class: "field" },
          h("label", null, "Provedor"),
          provider,
          h("div", { class: "hint" }, "Sem chave salva em Conta, o modo offline gera um tom de demonstracao.")),
        h("div", { class: "field" },
          h("label", null, "Voz"),
          voice, voiceList,
          h("div", { class: "hint" }, "OpenAI usa nova, alloy, onyx... ElevenLabs usa o ID da voz.")),
      ),
      note,
    );

    modal({
      title: "Gerar por IA",
      sub: "Transforme um texto em audio para usar nas campanhas",
      body,
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Gerar audio",
          kind: "primary",
          onClick: async () => {
            note.textContent = "";
            const text = textArea.value.trim();
            if (!text) {
              note.textContent = "Escreva o texto que a voz vai falar.";
              return false;
            }
            try {
              const res = await post("/app/audios/tts", {
                name: nameInput.value.trim(),
                text,
                provider: provider.value,
                voice: voice.value.trim(),
              });
              notice = res.preview_wav ? (res.notice || "Audio de demonstracao gerado sem provedor de voz.") : "";
              toast(res.preview_wav ? "Audio de demonstracao gerado" : "Audio gerado", { kind: res.preview_wav ? "warn" : "ok" });
              await load();
            } catch (err) {
              note.textContent = err.message || "Nao foi possivel gerar o audio.";
              return false;
            }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------ excluir
  function confirmDelete(a) {
    modal({
      title: "Excluir audio",
      sub: a.name,
      body: h("p", { class: "muted", style: { margin: 0 } },
        "O arquivo sai do servidor. Campanhas que usam este audio ficam sem audio e precisam de outro antes de rodar."),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Excluir",
          kind: "danger",
          onClick: async () => {
            try {
              await apiDelete(`/app/audios/${a.id}`);
              if (playingId === a.id) stopPlayback();
              toast("Audio excluido", { kind: "ok" });
              await load();
            } catch (err) {
              toast(err.message || "Nao foi possivel excluir", { kind: "bad" });
            }
          },
        },
      ],
    });
  }
}
