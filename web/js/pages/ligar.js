/* Vocalis Call - Ligar agora.
   Dispara uma ligacao avulsa: escolhe contato, audio (ou modo ao vivo), numero de saida e toque.
   Cria a lista "Avulsos" e o contato quando necessario, sobe a campanha de uma pessoa e acompanha o palco. */

import { get, post, h, mount, fmt, toast, pill, resultPill, poll, icon } from "../core.js";

// ---------------------------------------------------------------- telefone

function localDigits(value) {
  let d = String(value || "").replace(/\D/g, "");
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  return d.slice(0, 11);
}

function maskPhone(value) {
  const d = localDigits(value);
  if (d.length > 10) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length > 6) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  if (d.length > 2) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length > 0) return `(${d}`;
  return "";
}

function normalizePhone(value) {
  const d = localDigits(value);
  return d.length >= 10 ? "55" + d : d;
}

// ---------------------------------------------------------------- fases

function phaseOf(raw) {
  const p = String(raw || "");
  if (/audio|play|ouv|listen/i.test(p)) return { label: "Tocando audio", kind: "ok", audio: true };
  if (/answer|atend/i.test(p)) return { label: "Atendeu", kind: "ok" };
  if (/ring|toc|cham/i.test(p)) return { label: "Tocando", kind: "info" };
  if (/dial|disc/i.test(p)) return { label: "Discando", kind: "info" };
  if (/hang|encerr|deslig/i.test(p)) return { label: "Encerrando", kind: "warn" };
  return { label: p || "Em andamento", kind: "idle" };
}

const NUMBER_STATUS = { open: "online", qr: "aguardando QR", connecting: "conectando", offline: "offline", blocked: "bloqueado" };

function statBlock(label, value) {
  return h("div", { style: { display: "grid", gap: "2px" } },
    h("div", { class: "kpi-label" }, label),
    h("div", { style: { fontSize: "15px", fontWeight: "620" } }, value));
}

// ---------------------------------------------------------------- pagina

export async function render(view, ctx) {
  let alive = true;
  const cleanups = [];
  const onCleanup = (fn) => cleanups.push(fn);
  const runCleanups = () => { for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ignora */ } } };

  let numbers = [];
  let audios = [];
  let contacts = [];
  let lists = [];
  let avulsosId = null;
  let mode = "audio";
  let last = { phone: "", name: "", mode: "audio", audioId: null, numberId: null, ring: 25 };

  const content = h("div", { class: "stack" });

  // ------------------------------------------------------------ referencias

  async function loadRefs() {
    const [nRes, aRes, cRes, lRes] = await Promise.all([
      get("/app/numbers").catch(() => ({ numbers: [], limits: {} })),
      get("/app/audios").catch(() => ({ audios: [] })),
      get("/app/contacts", { page_size: 500 }).catch(() => ({ contacts: [] })),
      get("/app/lists").catch(() => ({ lists: [] })),
    ]);
    numbers = Array.isArray(nRes.numbers) ? nRes.numbers : [];
    audios = Array.isArray(aRes.audios) ? aRes.audios : [];
    contacts = Array.isArray(cRes.contacts) ? cRes.contacts : [];
    lists = Array.isArray(lRes.lists) ? lRes.lists : [];
    mode = audios.length ? "audio" : "live";
    last.mode = mode;
    const preferred = numbers.find((x) => x.status === "open") || numbers[0];
    if (preferred) last.numberId = preferred.id;
    if (audios[0]) last.audioId = audios[0].id;
  }

  // ------------------------------------------------------------ lista avulsa

  async function ensureAvulsos() {
    if (avulsosId) return avulsosId;
    const found = lists.find((l) => String(l.name || "").trim().toLowerCase() === "avulsos");
    if (found) { avulsosId = found.id; return avulsosId; }
    try {
      const r = await post("/app/lists", { name: "Avulsos" });
      const l = r.list || r;
      if (!l || !l.id) throw new Error("Lista sem identificador.");
      avulsosId = l.id;
      lists.push(l);
      return avulsosId;
    } catch (err) {
      const again = await get("/app/lists").catch(() => ({ lists: [] }));
      const hit = (again.lists || []).find((l) => String(l.name || "").trim().toLowerCase() === "avulsos");
      if (hit) { avulsosId = hit.id; return avulsosId; }
      throw err;
    }
  }

  async function findContact(listId, phone) {
    const digits = (v) => String(v || "").replace(/\D/g, "");
    const target = digits(phone);
    const tail = target.slice(-9);
    const match = (c) => {
      const d = digits(c.phone);
      return d === target || (tail && (d.endsWith(tail) || target.endsWith(d.slice(-9))));
    };
    const res = await get("/app/contacts", { list_id: listId, q: target, page: 1, page_size: 50 }).catch(() => ({ contacts: [] }));
    const hit = (res.contacts || []).find(match);
    if (hit) return hit;
    const all = await get("/app/contacts", { list_id: listId, page: 1, page_size: 500 }).catch(() => ({ contacts: [] }));
    return (all.contacts || []).find(match) || null;
  }

  async function ensureContact(listId, name, phone) {
    try {
      const r = await post("/app/contacts", { name: name || "", phone, list_id: listId });
      const c = r.contact || r;
      if (!c || !c.id) throw new Error("Contato sem identificador.");
      return c.id;
    } catch (err) {
      const dup = err.status === 409
        || /dup/i.test(String(err.code || ""))
        || /duplicad/i.test(String(err.message || ""));
      if (!dup) throw err;
      const found = await findContact(listId, phone);
      if (found) return found.id;
      throw err;
    }
  }

  // ------------------------------------------------------------ formulario

  function paintForm(values) {
    runCleanups();
    const v = values || last;

    const phoneInput = h("input", {
      class: "input",
      name: "phone",
      placeholder: "(11) 99999-0000",
      inputmode: "tel",
      autocomplete: "off",
      value: v.phone ? maskPhone(v.phone) : "",
      onInput: (e) => { e.target.value = maskPhone(e.target.value); update(); },
    });

    const nameInput = h("input", {
      class: "input",
      name: "name",
      placeholder: "Opcional",
      maxlength: "80",
      value: v.name || "",
      onInput: () => update(),
    });

    const contactSelect = h("select", {
      class: "select",
      name: "contact",
      onChange: (e) => {
        const c = contacts.find((x) => String(x.id) === e.target.value);
        if (!c) return;
        phoneInput.value = maskPhone(c.phone);
        if (c.name) nameInput.value = c.name;
        update();
      },
    },
      h("option", { value: "" }, contacts.length ? "Escolher da base" : "Nenhum contato salvo"),
      ...contacts.slice(0, 400).map((c) => h("option", { value: String(c.id) },
        `${c.name || fmt.phone(c.phone)} · ${fmt.phone(c.phone)}`)),
    );

    const audioSelect = h("select", {
      class: "select",
      name: "audio",
      onChange: () => update(),
    },
      audios.length
        ? audios.map((a) => h("option", { value: String(a.id) }, `${a.name} · ${fmt.dur(a.duration_ms)}`))
        : h("option", { value: "" }, "Nenhum audio salvo"),
    );
    const wantedAudio = v.audioId !== null && audios.some((a) => String(a.id) === String(v.audioId));
    if (wantedAudio) audioSelect.value = String(v.audioId);

    const numberSelect = h("select", {
      class: "select",
      name: "number",
      onChange: () => update(),
    },
      numbers.length
        ? numbers.map((x) => {
          const suffix = x.status === "open" ? "" : ` (${NUMBER_STATUS[x.status] || x.status})`;
          return h("option", { value: String(x.id) },
            `${x.label || "Numero"} · ${fmt.phone(x.phone)}${suffix}`);
        })
        : h("option", { value: "" }, "Nenhum numero conectado"),
    );
    const wantedNumber = numbers.find((x) => String(x.id) === String(v.numberId));
    if (wantedNumber) numberSelect.value = String(wantedNumber.id);

    const ringSelect = h("select", {
      class: "select",
      name: "ring",
      onChange: () => update(),
    },
      [15, 20, 25, 30, 45, 60, 90].map((s) => h("option", { value: String(s) }, `${s} segundos`)),
    );
    ringSelect.value = String(v.ring || 25);

    const audioField = h("div", { class: "field" },
      h("label", null, "Audio da ligacao"),
      audioSelect,
      h("div", { class: "hint" }, audios.length ? "Toca assim que a pessoa atende." : "Nenhum audio salvo. Use o modo ao vivo."),
    );

    const segAudio = h("button", { type: "button", onClick: () => setMode("audio") }, "Audio");
    const segLive = h("button", { type: "button", onClick: () => setMode("live") }, "Ao vivo");
    const seg = h("div", { class: "seg" }, segAudio, segLive);

    const submitLabel = h("span", null, "Ligar");
    const submitBtn = h("button", { class: "btn primary", type: "submit", style: { minWidth: "190px" } },
      h("span", { html: icon("phone", 15) }), submitLabel);

    // resumo lateral
    const modeVal = h("span", { style: { fontSize: "12.5px", fontWeight: "560", textAlign: "right" } }, "—");
    const numberVal = h("span", { style: { fontSize: "12.5px", fontWeight: "560", textAlign: "right", maxWidth: "160px" }, class: "truncate" }, "—");
    const audioVal = h("span", { style: { fontSize: "12.5px", fontWeight: "560", textAlign: "right", maxWidth: "160px" }, class: "truncate" }, "—");
    const ringVal = h("span", { style: { fontSize: "12.5px", fontWeight: "560", textAlign: "right" } }, "—");
    const hintEl = h("div", { class: "dim", style: { fontSize: "12px" } }, "");

    function summaryRow(label, valueNode) {
      return h("div", { class: "row between", style: { alignItems: "flex-start", gap: "12px" } },
        h("span", { class: "dim", style: { fontSize: "12px" } }, label),
        valueNode);
    }

    function setMode(next) {
      if (next === "audio" && !audios.length) {
        toast("Nenhum audio salvo. Grave um audio ou use o modo ao vivo.", { kind: "info" });
        return;
      }
      mode = next;
      segAudio.classList.toggle("on", next === "audio");
      segLive.classList.toggle("on", next === "live");
      audioField.style.display = next === "audio" ? "" : "none";
      update();
    }

    function update() {
      modeVal.textContent = mode === "audio" ? "Audio gravado" : "Ao vivo";
      const num = numbers.find((x) => String(x.id) === numberSelect.value);
      numberVal.textContent = num ? (num.label || fmt.phone(num.phone)) : "nenhum";
      numberVal.title = num ? fmt.phone(num.phone) : "";
      const aud = audios.find((a) => String(a.id) === audioSelect.value);
      audioVal.textContent = mode === "live" ? "—" : (aud ? aud.name : "nenhum");
      ringVal.textContent = `${ringSelect.value} s`;
      if (num && num.status !== "open") {
        hintEl.textContent = "Este numero esta offline. Conecte antes de ligar.";
        hintEl.style.color = "var(--warn)";
      } else if (!numbers.length) {
        hintEl.textContent = "Conecte um numero para liberar a discagem.";
        hintEl.style.color = "var(--warn)";
      } else {
        hintEl.textContent = "A chamada sai pelo WhatsApp do numero escolhido.";
        hintEl.style.color = "";
      }
    }

    async function submit(ev) {
      ev.preventDefault();
      const local = localDigits(phoneInput.value);
      if (local.length < 10) {
        toast("Telefone invalido. Informe DDD e numero.", { kind: "bad" });
        phoneInput.focus();
        return;
      }
      const phone = normalizePhone(phoneInput.value);
      const numberId = Number(numberSelect.value) || null;
      if (!numberId) {
        toast("Escolha o numero de saida.", { kind: "bad" });
        return;
      }
      const audioId = Number(audioSelect.value) || null;
      if (mode === "audio" && !audioId) {
        toast("Escolha o audio que vai tocar.", { kind: "bad" });
        return;
      }
      const ring = Number(ringSelect.value) || 25;
      const name = nameInput.value.trim();
      const audio = audios.find((a) => String(a.id) === String(audioId));

      last = {
        phone: phoneInput.value,
        name,
        mode,
        audioId: mode === "audio" ? audioId : null,
        numberId,
        ring,
      };

      submitBtn.disabled = true;
      submitLabel.textContent = "Preparando...";
      try {
        const listId = await ensureAvulsos();
        const contactId = await ensureContact(listId, name, phone);
        const res = await post("/app/campaigns", {
          name: `Ligacao avulsa: ${name || fmt.phone(phone)}`,
          kind: mode,
          list_id: listId,
          audio_id: mode === "audio" ? audioId : null,
          number_id: numberId,
          ring_ms: ring * 1000,
          interval_min: 0,
          interval_max: 0,
          window_start: "00:00",
          window_end: "23:59",
          days: [1, 2, 3, 4, 5, 6, 7],
          daily_cap: 0,
          retry_no_answer: 0,
          post_rules: {},
          single_call: 1,
          single_contact_id: contactId,
        });
        const campaign = res.campaign || res;
        if (!campaign || !campaign.id) throw new Error("A campanha nao foi criada.");
        await post(`/app/campaigns/${campaign.id}/start`, {});
        startStage({
          id: campaign.id,
          contactId,
          name,
          phone,
          mode,
          audioName: audio ? audio.name : "",
        });
      } catch (err) {
        toast(err.message || "Nao foi possivel iniciar a ligacao.", { kind: "bad" });
        submitBtn.disabled = false;
        submitLabel.textContent = "Ligar";
      }
    }

    const formCard = h("form", { class: "card", onSubmit: submit },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Nova ligacao"),
          h("div", { class: "sub" }, "discagem unica, sem fila")),
        h("div", { class: "actions" }, seg),
      ),
      h("div", { class: "card-body stack", style: { gap: "16px" } },
        numbers.length === 0
          ? h("div", {
            class: "row",
            style: {
              gap: "10px", padding: "10px 12px", border: "1px solid var(--line-strong)",
              borderRadius: "12px", background: "rgba(245, 181, 68, .06)",
            },
          },
            h("i", { class: "dot warn" }),
            h("span", { style: { fontSize: "12.5px", flex: "1" } },
              "Nenhum numero conectado. A ligacao precisa de um WhatsApp online."),
            h("a", { class: "btn ghost sm", href: "#/numeros" }, "Conectar"))
          : null,
        h("div", { class: "grid c2" },
          h("div", { class: "field" },
            h("label", null, "Telefone"),
            phoneInput,
            h("div", { class: "hint" }, "DDD e numero. O +55 entra automaticamente.")),
          h("div", { class: "field" },
            h("label", null, "Nome do contato"),
            nameInput,
            h("div", { class: "hint" }, "Opcional. Ajuda a reconhecer a chamada no palco.")),
          h("div", { class: "field" },
            h("label", null, "Puxar da base"),
            contactSelect,
            h("div", { class: "hint" }, "Preenche telefone e nome.")),
          audioField,
          h("div", { class: "field" },
            h("label", null, "Numero de saida"),
            numberSelect,
            h("div", { class: "hint" }, "WhatsApp que faz a chamada.")),
          h("div", { class: "field" },
            h("label", null, "Toque"),
            ringSelect,
            h("div", { class: "hint" }, "Tempo tocando antes de desistir.")),
        ),
        h("div", { class: "hr", style: { margin: "2px 0" } }),
        h("div", { class: "row between wrap", style: { gap: "12px" } },
          h("div", { class: "dim", style: { fontSize: "12px", maxWidth: "46ch" } },
            "A ligacao entra na fila do worker e comeca em segundos."),
          submitBtn),
      ),
    );

    const sideCard = h("section", { class: "card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Resumo"),
          h("div", { class: "sub" }, "antes de discar"))),
      h("div", { class: "card-body stack", style: { gap: "12px" } },
        summaryRow("Modo", modeVal),
        summaryRow("Saida", numberVal),
        summaryRow("Audio", audioVal),
        summaryRow("Toque", ringVal),
        hintEl,
        h("div", { class: "hr", style: { margin: "4px 0" } }),
        h("div", { class: "stack", style: { gap: "10px" } },
          h("div", { class: "kpi-label" }, "Como funciona"),
          ...[
            "O contato entra na lista Avulsos e a campanha sobe na hora.",
            "No modo audio, o arquivo toca quando a pessoa atende.",
            "No modo ao vivo, voce conduz a conversa pelo WhatsApp Web.",
          ].map((t) => h("div", { class: "row", style: { gap: "8px", alignItems: "flex-start" } },
            h("i", { class: "dot on", style: { marginTop: "6px" } }),
            h("span", { class: "dim", style: { fontSize: "12px" } }, t))),
        ),
      ),
    );

    // modo inicial respeita os audios e o historico
    setMode(mode);

    content.replaceChildren(h("div", { class: "grid side" }, formCard, sideCard));
  }

  // ------------------------------------------------------------ palco

  function startStage(meta) {
    runCleanups();
    let jobId = null;
    let base = 0;
    let t0 = Date.now();
    let running = true;
    let finished = false;
    let stopStage = null;

    const phaseHost = h("div", { class: "row", style: { justifyContent: "center", marginBottom: "6px" } },
      pill("Discando", "info"));
    const timerEl = h("div", { class: "dial-timer" }, "00:00");
    const wave = h("div", { class: "wave", style: { opacity: ".3" } },
      ...Array.from({ length: 11 }, (_, i) => h("i", { style: { animationDelay: `${(i * 0.09).toFixed(2)}s` } })));
    const caption = h("div", { class: "dim", style: { fontSize: "12px", marginTop: "2px" } },
      meta.mode === "audio"
        ? (meta.audioName ? `Audio: ${meta.audioName}` : "Audio da ligacao")
        : "Ligacao ao vivo");

    const stageEl = h("section", { class: "dial-stage" },
      h("div", { class: "dial-avatar" }, fmt.initials(meta.name, meta.phone)),
      h("div", { class: "dial-name" }, meta.name || fmt.phone(meta.phone)),
      h("div", { class: "dial-phone" }, fmt.phone(meta.phone)),
      phaseHost,
      wave,
      timerEl,
      caption,
      h("div", { class: "dial-actions" },
        h("button", { class: "btn danger", onClick: () => hangup() },
          h("span", { html: icon("phone", 15) }), "Desligar"),
        h("button", { class: "btn ghost", onClick: () => finish() }, "Concluir")),
    );

    const root = h("div", { style: { width: "100%", maxWidth: "680px", margin: "0 auto" } },
      stageEl,
      h("div", { class: "row", style: { justifyContent: "center", marginTop: "14px" } },
        h("a", { class: "btn ghost sm", href: "#/campanhas" }, "Ver campanhas")),
    );

    mount(content, root);

    const tick = setInterval(() => {
      if (!running) return;
      timerEl.textContent = fmt.clock(base + (Date.now() - t0));
    }, 1000);
    onCleanup(() => { running = false; clearInterval(tick); });

    function setPhase(label, kind, audio) {
      phaseHost.replaceChildren(pill(label, kind));
      wave.style.opacity = audio ? "1" : ".3";
    }
    function setBase(ms) { base = Math.max(0, ms || 0); t0 = Date.now(); }

    async function hangup() {
      if (!jobId) {
        toast("A chamada ainda nao comecou. Aguarde alguns segundos.", { kind: "info" });
        return;
      }
      try {
        await post(`/app/campaigns/${meta.id}/hangup`, { job_id: jobId });
        toast("Pedido de desligar enviado.", { kind: "info" });
      } catch (err) {
        toast(err.message || "Nao foi possivel desligar.", { kind: "bad" });
      }
    }

    async function finish() {
      try {
        await post(`/app/campaigns/${meta.id}/stop`, {});
        toast("Encerrando a ligacao.", { kind: "info" });
      } catch (err) {
        toast(err.message || "Nao foi possivel encerrar.", { kind: "bad" });
      }
      setTimeout(() => { if (!finished) showResult(null, "hangup_panel"); }, 1400);
    }

    function showResult(job, fallbackResult) {
      if (finished) return;
      finished = true;
      running = false;
      if (stopStage) { stopStage(); stopStage = null; }
      const result = (job && job.result) || fallbackResult || "hangup_panel";
      const ring = job ? Number(job.ring_ms || 0) : 0;
      const listened = job ? Number(job.listened_ms || 0) : 0;

      const card = h("section", { class: "card" },
        h("div", { class: "card-body", style: { display: "grid", justifyItems: "center", gap: "16px", textAlign: "center", padding: "36px 26px" } },
          h("div", {
            class: "avatar lg tone-a",
            style: { width: "58px", height: "58px", borderRadius: "18px", fontSize: "18px" },
          }, fmt.initials(meta.name, meta.phone)),
          h("div", null,
            h("div", { style: { fontSize: "19px", fontWeight: "680", letterSpacing: "-.02em" } },
              meta.name || fmt.phone(meta.phone)),
            h("div", { class: "mono dim" }, fmt.phone(meta.phone))),
          resultPill(result),
          h("div", { class: "row", style: { gap: "26px" } },
            statBlock("Toque", ring ? fmt.dur(ring) : "—"),
            statBlock("Ouviu", job && job.listened_ms !== undefined && job.listened_ms !== null ? fmt.dur(listened) : "—"),
            statBlock("Modo", meta.mode === "audio" ? "Audio" : "Ao vivo")),
          h("div", { class: "row wrap", style: { gap: "10px", justifyContent: "center", marginTop: "4px" } },
            h("button", { class: "btn primary", onClick: () => paintForm(last) },
              h("span", { html: icon("phone", 15) }), "Ligar de novo"),
            h("a", { class: "btn ghost", href: "#/campanhas" }, "Campanhas"),
            h("a", { class: "btn ghost", href: "#/crm" }, "Abrir CRM")),
        ),
      );

      mount(content, h("div", { style: { width: "100%", maxWidth: "680px", margin: "0 auto" } }, card));
    }

    async function check() {
      if (finished) return;
      const det = await get(`/app/campaigns/${meta.id}`);
      const campaign = det.campaign || {};
      const jobs = Array.isArray(det.jobs) ? det.jobs : [];
      const active = jobs.find((j) => j.status === "running") || jobs.find((j) => j.status === "queued");
      const lastJob = jobs.length ? jobs[jobs.length - 1] : null;

      if (active) {
        jobId = active.id;
        if (active.status === "queued") {
          setPhase("Discando", "info", false);
        } else {
          const live = await get("/app/dashboard/live").catch(() => ({ calls: [] }));
          const call = (live.calls || []).find((c) => String(c.job_id) === String(active.id));
          if (call) {
            const ph = phaseOf(call.phase);
            const listening = !!ph.audio;
            setPhase(ph.label, ph.kind, listening);
            if (call.answered_at) setBase(Date.now() - new Date(call.answered_at).getTime());
            else if (listening && Number(call.position_ms) > 0) setBase(Number(call.position_ms));
          } else {
            setPhase("Tocando", "info", false);
          }
        }
        return;
      }

      const settled = jobs.length > 0 && jobs.every((j) => j.result
        || ["done", "failed", "skipped", "canceled", "cancelled"].includes(String(j.status)));
      const stopped = ["finished", "stopped", "done"].includes(String(campaign.status || ""));

      if (settled || stopped) showResult(lastJob, "hangup_panel");
    }

    stopStage = poll(async () => {
      if (!alive || finished) return;
      try { await check(); } catch { /* proximo ciclo tenta de novo */ }
    }, 2000);
    onCleanup(() => { if (stopStage) stopStage(); });
  }

  // ------------------------------------------------------------ inicio

  await loadRefs();
  if (!alive) return () => {};

  const online = numbers.filter((x) => x.status === "open").length;
  const head = h("div", { class: "page-head" },
    h("div", null,
      h("h2", null, "Ligar agora"),
      h("p", null, "Uma ligacao avulsa pelo seu WhatsApp: audio gravado ou conversa ao vivo.")),
    h("div", { class: "actions" },
      pill(online > 0 ? `${online} ${online === 1 ? "numero online" : "numeros online"}` : "nenhum numero online",
        online > 0 ? "ok" : "warn"),
      h("a", { class: "btn ghost sm", href: "#/numeros" }, "Numeros")),
  );

  mount(view, h("div", { class: "stack" }, head, content));
  paintForm(last);

  return () => {
    alive = false;
    runCleanups();
  };
}
