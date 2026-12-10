/* Ligacao: gravacao + transcricao. Usado por Relatorios e pela visao geral. */

import { api, get, h, modal, resultPill, fmt, toast, icon } from "./core.js";

const TRACK_LABEL = {
  mixed: "Ligação completa",
  remote: "O que o contato falou",
  local: "O que saiu daqui",
};

const SPEAKER_LABEL = {
  client: "Contato",
  agent: "Você",
  call: "Ligação",
};

function fmtTime(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ":" + String(s).padStart(2, "0");
}

function audioUrl(callId, track) {
  return `/api/app/calls/${callId}/recording?track=${encodeURIComponent(track || "mixed")}`;
}

export async function openCallDetail(callId) {
  const body = h("div", { class: "stack call-detail" }, h("div", { class: "skeleton", style: { height: "120px" } }));
  const state = {
    call: null,
    track: "mixed",
    objectUrl: "",
    pollTimer: 0,
    closed: false,
    revoke() {
      this.closed = true;
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = 0;
      if (this.objectUrl) { URL.revokeObjectURL(this.objectUrl); this.objectUrl = ""; }
      if (this.player) {
        this.player.pause();
        this.player.removeAttribute("src");
        this.player.load();
      }
    },
  };

  const modalRef = modal({
    title: "Ligação",
    sub: "Gravação, tempos e transcrição",
    body,
    wide: true,
    actions: [{ label: "Fechar", kind: "primary" }],
    onClose: () => { state.revoke(); },
  });

  async function load() {
    try {
      const data = await get(`/app/calls/${callId}`);
      state.call = data.call;
      paint();
    } catch (err) {
      body.replaceChildren(h("div", { class: "empty" },
        h("b", null, "Não foi possível abrir a ligação"),
        h("p", { class: "dim" }, err.message || String(err))));
    }
  }

  async function loadTrack(track) {
    state.track = track;
    const player = state.player;
    if (!player) return;
    player.pause();
    player.removeAttribute("src");
    player.load();
    if (state.resetPlayer) state.resetPlayer();
    if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = ""; }
    try {
      const res = await api(audioUrl(callId, track), { raw: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      state.objectUrl = URL.createObjectURL(blob);
      player.src = state.objectUrl;
      player.load();
    } catch (err) {
      toast("Não foi possível carregar o áudio", { kind: "bad" });
    }
  }

  function paint() {
    if (state.closed) return;
    if (state.player) {
      state.player.pause();
      state.player.removeAttribute("src");
      state.player.load();
    }
    const call = state.call;
    const rec = call.recording || {};
    const tr = call.transcript || {};
    const contact = call.contact || {};

    const head = h("div", { class: "call-head" },
      h("div", { class: "avatar tone-a" }, fmt.initials(contact.name, contact.phone)),
      h("div", { class: "call-id" },
        h("strong", null, contact.name || fmt.phone(contact.phone)),
        h("span", { class: "dim" }, `${fmt.phone(contact.phone)} · ${fmt.datetime(call.ended_at)}`),
        h("span", { class: "dim" },
          (call.campaign && call.campaign.name ? call.campaign.name : "Ligação avulsa")
          + (call.number && call.number.label ? ` · ${call.number.label}` : ""))),
      h("div", { class: "spacer" }),
      resultPill(call.result));

    const meta = h("div", { class: "call-meta" },
      item("Chamou", call.ring_ms ? fmt.dur(call.ring_ms) : "—"),
      item("Ouviu", call.listened_ms ? fmt.dur(call.listened_ms) : "—"),
      item("Áudio", call.audio_ms ? fmt.dur(call.audio_ms) : "—"),
      item("Gravação", rec.available ? fmt.dur(rec.duration_ms) : "sem áudio"));

    const audioCard = h("section", { class: "card call-audio" });
    if (rec.available) {
      const tracks = ["mixed", "remote", "local"].filter((key) => {
        if (key === "mixed") return true;
        return rec.tracks && rec.tracks[key];
      });
      const tabs = tracks.map((key) => h("button", {
        class: `seg-btn ${key === state.track ? "on" : ""}`,
        type: "button",
        onClick: (event) => {
          [...event.currentTarget.parentElement.children].forEach((b) => b.classList.remove("on"));
          event.currentTarget.classList.add("on");
          loadTrack(key);
        },
      }, TRACK_LABEL[key] || key));

      const audioEl = h("audio", { class: "player-audio", preload: "metadata" });
      const playBtn = h("button", { class: "player-btn", type: "button", title: "Reproduzir" },
        h("span", { html: icon("play", 16) }));
      const cur = h("span", { class: "player-time", text: "0:00" });
      const seek = h("input", { class: "player-seek", type: "range", min: "0", max: "1000", value: "0", "aria-label": "Progresso do áudio" });
      const total = h("span", { class: "player-total", text: "--:--" });
      const player = h("div", { class: "player" }, playBtn, cur, seek, total, audioEl);

      const setIcon = (name) => playBtn.replaceChildren(h("span", { html: icon(name, 16) }));
      const reset = (keepTotal) => {
        setIcon("play");
        cur.textContent = "0:00";
        seek.value = "0";
        seek.style.setProperty("--p", "0%");
        if (!keepTotal) total.textContent = "--:--";
      };

      playBtn.addEventListener("click", () => {
        if (!audioEl.src) return;
        if (audioEl.paused) audioEl.play().catch(() => toast("O áudio não pôde tocar neste navegador", { kind: "bad" }));
        else audioEl.pause();
      });
      audioEl.addEventListener("play", () => setIcon("pause"));
      audioEl.addEventListener("pause", () => setIcon("play"));
      audioEl.addEventListener("loadedmetadata", () => {
        if (isFinite(audioEl.duration)) total.textContent = fmtTime(audioEl.duration * 1000);
      });
      audioEl.addEventListener("timeupdate", () => {
        const dur = audioEl.duration || 0;
        const pos = audioEl.currentTime || 0;
        const pct = dur ? Math.min(100, (pos / dur) * 100) : 0;
        cur.textContent = fmtTime(pos * 1000);
        seek.value = String(Math.round(pct * 10));
        seek.style.setProperty("--p", pct + "%");
      });
      audioEl.addEventListener("ended", () => reset(true));
      seek.addEventListener("input", () => {
        const dur = audioEl.duration || 0;
        const pct = Number(seek.value) / 1000;
        seek.style.setProperty("--p", (pct * 100) + "%");
        if (dur) {
          audioEl.currentTime = pct * dur;
          cur.textContent = fmtTime(pct * dur * 1000);
        }
      });

      state.player = audioEl;
      state.resetPlayer = () => reset(false);

      audioCard.append(
        h("div", { class: "card-head" },
          h("div", null,
            h("h3", null, "Ouvir a ligação"),
            h("div", { class: "sub" }, "As duas pontas ficam separadas: dá para ouvir só o contato.")),
          h("div", { class: "seg sm" }, tabs)),
        h("div", { class: "card-body" }, player),
      );
    } else {
      audioCard.append(h("div", { class: "card-body" },
        h("div", { class: "empty compact" },
          h("b", null, "Sem gravação nesta ligação"),
          h("p", { class: "dim" },
            "Ligue com a gravação ativa na campanha (ou no Discador) para ouvir o que o contato respondeu."))));
    }

    const transcriptCard = h("section", { class: "card call-transcript" });
    paintTranscript(transcriptCard, call, tr);

    body.replaceChildren(head, meta, audioCard, transcriptCard);
    if (rec.available) loadTrack(state.track);
  }

  function paintTranscript(card, call, tr) {
    const status = tr.status || "none";
    const head = h("div", { class: "card-head" },
      h("div", null,
        h("h3", null, "O que foi dito"),
        h("div", { class: "sub" },
          status === "running" ? "Transcrevendo agora"
            : status === "done" ? "Transcrição pronta"
              : status === "error" ? "A transcrição falhou"
                : "Ainda sem transcrição")),
      h("div", { class: "spacer" }),
      call.has_recording ? h("button", {
        class: `btn sm ${status === "done" ? "" : "primary"}`,
        type: "button",
        disabled: status === "running",
        onClick: () => startTranscribe(),
      }, h("span", { html: icon("spark", 14) }), status === "running" ? "Transcrevendo" : status === "done" ? "Transcrever de novo" : "Transcrever")
        : null);

    const bodyEl = h("div", { class: "card-body" });

    if (status === "running") {
      bodyEl.append(h("div", { class: "stt-running" },
        h("i", { class: "spinner" }),
        h("span", null, "O provedor de fala está processando as duas faixas. Isso leva alguns segundos.")));
    } else if (status === "done" && (tr.segments || []).length) {
      const list = h("div", { class: "chat" });
      for (const seg of tr.segments) {
        list.append(h("div", { class: `bubble ${seg.speaker === "agent" ? "agent" : "client"}` },
          h("span", { class: "bubble-who" }, SPEAKER_LABEL[seg.speaker] || "Fala"),
          h("p", null, seg.text || "")));
      }
      bodyEl.append(list);
    } else if (status === "done" && tr.text) {
      bodyEl.append(h("p", { class: "transcript-text" }, tr.text));
    } else {
      bodyEl.append(h("p", { class: "dim" },
        status === "error" && tr.message
          ? `Falhou: ${tr.message}`
          : "Ative a transcrição para ver, por escrito, o que o contato respondeu em cada ligação."));
      bodyEl.append(h("p", { class: "hint-line" },
        "A transcrição usa um provedor compatível com /audio/transcriptions (OpenAI, Groq, Whisper local). Configure a URL em Conta."));
    }

    card.replaceChildren(head, bodyEl);
  }

  async function startTranscribe() {
    try {
      const data = await api(`/app/calls/${callId}/transcribe`, { method: "POST", body: {} });
      state.call = data.call || state.call;
      paint();
      watch();
    } catch (err) {
      if (err.code === "stt_not_configured") {
        toast("Configure a URL de transcrição em Conta", { kind: "warn" });
      } else {
        toast(err.message || "Não foi possível transcrever", { kind: "bad" });
      }
    }
  }

  function watch() {
    if (state.pollTimer || state.closed) return;
    state.pollTimer = setInterval(async () => {
      if (state.closed) return;
      try {
        const data = await get(`/app/calls/${callId}/transcript`);
        const tr = data.transcript || {};
        if (tr.status !== "running") {
          clearInterval(state.pollTimer);
          state.pollTimer = 0;
          const fresh = await get(`/app/calls/${callId}`);
          state.call = fresh.call;
          paint();
        }
      } catch (err) {
        clearInterval(state.pollTimer);
        state.pollTimer = 0;
      }
    }, 2500);
  }

  function item(label, value) {
    return h("div", { class: "call-meta-item" },
      h("span", { class: "kicker" }, label),
      h("strong", null, value));
  }

  await load();
  if (state.call && state.call.transcript && state.call.transcript.status === "running") watch();
  return modalRef;
}
