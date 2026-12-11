/* Vocalis Call — pagina de campanhas.
   Lista com progresso, acoes de fila, detalhe com jobs e formulario completo.
   Somente classes do design system (web/css/app.css) e `h` do core. */

import { api, get, post, h, mount, fmt, toast, pill, emptyState, bar,
         resultPill, modal, poll, icon } from "../core.js";

const STATUS = {
  draft: { label: "Rascunho", kind: "idle" },
  running: { label: "Rodando", kind: "ok" },
  paused: { label: "Pausada", kind: "warn" },
  done: { label: "Concluida", kind: "info" },
};

const JOB_STATUS = {
  queued: { label: "Na fila", kind: "idle" },
  running: { label: "Ligando", kind: "ok" },
  done: { label: "Concluida", kind: "info" },
  skipped: { label: "Pulada", kind: "idle" },
  failed: { label: "Falhou", kind: "bad" },
};

const WEEK = [
  [1, "Seg"], [2, "Ter"], [3, "Qua"], [4, "Qui"],
  [5, "Sex"], [6, "Sab"], [7, "Dom"],
];

const RULES = [
  ["listened", "Ouviu o audio inteiro", "Ex: Oi {nome}, obrigado por ouvir. Te mando o link por aqui."],
  ["partial", "Desligou no meio do audio", "Ex: Oi {nome}, a ligacao caiu. Posso te chamar de novo?"],
  ["answered", "Atendeu sem ouvir o audio", "Ex: Oi {nome}, era uma ligacao rapida sobre {plano}."],
  ["no_answer", "Nao atendeu", "Ex: Oi {nome}, tentei te ligar agora. Me chama quando puder."],
  ["busy", "Recusou / ocupado", "Ex: Oi {nome}, vi que estava ocupado. Fica para depois."],
];

const statusPill = (status) => {
  const meta = STATUS[status] || { label: status || "Sem status", kind: "idle" };
  return pill(meta.label, meta.kind);
};

const jobStatusPill = (status) => {
  const meta = JOB_STATUS[status] || { label: status || "-", kind: "idle" };
  return pill(meta.label, meta.kind);
};

const daysLabel = (days) => {
  const list = Array.isArray(days) ? days : [];
  return list.length === 7 ? "Todos os dias"
    : list.map((d) => (WEEK.find(([v]) => v === Number(d)) || [0, "?"])[1]).join(" ") || "Sem dias";
};

function field(label, control, hint) {
  return h("div", { class: "field" },
    h("label", null, label),
    control,
    hint ? h("span", { class: "hint" }, hint) : null);
}

function section(title, children) {
  return h("div", { class: "card", style: { background: "var(--surface-2)" } },
    h("div", { class: "card-head" }, h("h3", null, title)),
    h("div", { class: "card-body", style: { display: "grid", gap: "12px" } }, children));
}

function counter(label, value) {
  return h("div", { style: { display: "grid", gap: "1px" } },
    h("div", { class: "dim", style: { fontSize: "10.5px", letterSpacing: ".1em", textTransform: "uppercase" } }, label),
    h("div", { class: "num", style: { fontSize: "16px", fontWeight: 640 } }, fmt.num(value || 0)));
}

function skeletonCard() {
  return h("div", { class: "card", style: { padding: "18px", display: "grid", gap: "12px" } },
    h("div", { class: "skel", style: { height: "18px", width: "42%" } }),
    h("div", { class: "skel", style: { height: "7px" } }),
    h("div", { class: "skel", style: { height: "30px", width: "70%" } }),
    h("div", { class: "skel", style: { height: "28px", width: "50%" } }));
}

async function exportCsv(campaign) {
  try {
    const res = await api(`/app/campaigns/${campaign.id}/export.csv`, { raw: true });
    if (!res.ok) throw new Error("Nao foi possivel exportar o CSV");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = h("a", { href: url, download: `campanha-${campaign.id}.csv` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("CSV gerado", { kind: "ok" });
  } catch (err) {
    toast(err.message || "Falha na exportacao", { kind: "bad" });
  }
}

export async function render(view, ctx) {
  let campaigns = [];
  let lastSig = "";
  let createModalRef = null;
  let detailModalRef = null;
  let detail = null;

  const listEl = h("div", { class: "grid c2" });

  const head = h("div", { class: "page-head" },
    h("div", null,
      h("h2", null, "Campanhas"),
      h("p", null, "Escolha a lista, o audio e a janela. O worker disca dentro do horario e registra o resultado de cada contato.")),
    h("div", { class: "actions" },
      h("button", { class: "btn ghost", onClick: () => { location.hash = "#/contatos"; } },
        h("span", { html: icon("users", 15) }), "Listas"),
      h("button", { class: "btn ghost", onClick: () => { location.hash = "#/audios"; } },
        h("span", { html: icon("waveform", 15) }), "Audios"),
      h("button", { class: "btn primary", onClick: () => openCreate() },
        h("span", { html: icon("plus", 15) }), "Nova campanha")));

  mount(view, h("div", { class: "stack" }, head, listEl));

  // ---------------------------------------------------------------- acoes
  async function act(campaign, action, okMessage) {
    try {
      await post(`/app/campaigns/${campaign.id}/${action}`);
      toast(okMessage, { kind: "ok" });
      await load();
      if (detail && detail.id === campaign.id) await paintDetail();
    } catch (err) {
      toast(err.message || "Acao recusada", { kind: "bad" });
    }
  }

  function confirmStop(campaign) {
    modal({
      title: "Cancelar campanha",
      sub: campaign.name,
      body: h("p", { class: "muted", style: { margin: 0 } },
        "Os contatos que ainda estao na fila serao marcados como pulados e a campanha encerra. As ligacoes em andamento terminam normalmente. A fila nao e apagada: da para reiniciar depois."),
      actions: [
        { label: "Voltar", kind: "ghost" },
        { label: "Cancelar agora", kind: "danger", onClick: () => act(campaign, "stop", "Campanha cancelada") },
      ],
    });
  }

  async function removeCampaign(campaign) {
    try {
      await api(`/app/campaigns/${campaign.id}`, { method: "DELETE" });
      toast("Campanha apagada", { kind: "ok" });
      if (detail && detail.id === campaign.id) {
        if (detailModalRef && detailModalRef.close) detailModalRef.close();
        detail = null;
        location.hash = "#/campanhas";
      }
      await load();
    } catch (err) {
      toast(err.message || "Nao foi possivel apagar", { kind: "bad" });
    }
  }

  function confirmDelete(campaign) {
    modal({
      title: "Apagar campanha",
      sub: campaign.name,
      body: h("div", { class: "stack", style: { gap: "8px" } },
        h("p", { class: "muted", style: { margin: 0 } },
          "A campanha e a fila dela saem do painel. O historico de ligacoes ja feitas continua nos relatorios."),
        h("p", { class: "dim", style: { margin: 0, fontSize: "12px" } },
          "Essa acao nao pode ser desfeita.")),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        { label: "Apagar", kind: "danger", onClick: () => removeCampaign(campaign) },
      ],
    });
  }

  function actionButtons(campaign) {
    const items = [];
    if (campaign.status === "draft" || campaign.status === "done") {
      items.push(h("button", { class: "btn primary sm", onClick: () => act(campaign, "start", "Campanha iniciada") },
        h("span", { html: icon("play", 14) }), "Iniciar"));
    }
    if (campaign.status === "running") {
      items.push(h("button", { class: "btn ghost sm", onClick: () => act(campaign, "pause", "Campanha pausada") },
        h("span", { html: icon("pause", 14) }), "Pausar"));
    }
    if (campaign.status === "paused") {
      items.push(h("button", { class: "btn primary sm", onClick: () => act(campaign, "resume", "Campanha retomada") },
        h("span", { html: icon("play", 14) }), "Retomar"));
    }
    if (campaign.status !== "done") {
      items.push(h("button", { class: "btn danger sm", onClick: () => confirmStop(campaign) },
        h("span", { html: icon("stop", 14) }), "Cancelar"));
    }
    items.push(h("button", { class: "btn ghost sm", onClick: () => openForm(campaign) }, "Editar"));
    items.push(h("button", { class: "btn ghost sm", onClick: () => openDetail(campaign.id) }, "Detalhes"));
    if (campaign.status !== "draft") {
      items.push(h("button", { class: "btn ghost sm", onClick: () => exportCsv(campaign) },
        h("span", { html: icon("download", 14) }), "CSV"));
    }
    items.push(h("button", { class: "btn ghost sm", onClick: () => confirmDelete(campaign), title: "Apagar campanha" },
      h("span", { html: icon("trash", 14) }), "Apagar"));
    return h("div", { class: "row wrap", style: { gap: "8px" } }, items);
  }

  // ---------------------------------------------------------------- card
  function campaignCard(campaign) {
    const st = campaign.stats || {};
    const total = Number(st.total || 0);
    const done = Number(st.done || 0);
    const kindLabel = campaign.kind === "live" ? "Ao vivo" : "Audio";
    const target = campaign.number_label
      ? `${campaign.number_label} ${campaign.number_phone ? fmt.phone(campaign.number_phone) : ""}`.trim()
      : "qualquer numero conectado";
    return h("div", {
      class: "card",
      style: { padding: "16px 18px", display: "grid", gap: "13px", cursor: "pointer" },
      onClick: (e) => { if (!e.target.closest("button")) openDetail(campaign.id); },
    },
      h("div", { class: "row between", style: { alignItems: "flex-start", gap: "12px" } },
        h("div", { class: "row", style: { gap: "11px", minWidth: 0 } },
          h("div", { class: `avatar tone-${campaign.kind === "live" ? "b" : "a"}`, html: icon(campaign.kind === "live" ? "mic" : "waveform", 16) }),
          h("div", { style: { minWidth: 0 } },
            h("div", { class: "truncate", style: { fontSize: "14.5px", fontWeight: 640 } }, campaign.name),
            h("div", { class: "dim truncate", style: { fontSize: "11.5px" } },
              `${kindLabel} / ${campaign.list_name || "sem lista"} / ${target}`))),
        h("div", { class: "row", style: { gap: "8px" } },
          campaign.single_call ? pill("Avulsa", "info") : null,
          statusPill(campaign.status))),
      h("div", { style: { display: "grid", gap: "6px" } },
        h("div", { class: "row between", style: { fontSize: "11.5px", color: "var(--text-3)" } },
          h("span", null, `${fmt.num(done)} de ${fmt.num(total)} concluidas`),
          h("span", { class: "num" }, total ? fmt.pct((done / total) * 100) : "0%")),
        bar(done, { max: total || 1 })),
      h("div", { class: "row wrap", style: { gap: "18px" } },
        counter("Total", total),
        counter("Na fila", st.queued),
        counter("Ligando", st.running),
        counter("Atenderam", st.answered),
        counter("Ouviram", st.listened)),
      h("div", { class: "row between wrap", style: { gap: "10px" } },
        h("div", { class: "dim", style: { fontSize: "11.5px" } },
          `${campaign.window_start} - ${campaign.window_end} / ${daysLabel(campaign.days)} / toque ${fmt.dur(campaign.ring_ms)}`
          + (campaign.interval_sec
            ? ` / intervalo ${campaign.interval_sec}s`
            : ` / intervalo ${campaign.interval_min}-${campaign.interval_max} min`)),
        actionButtons(campaign)));
  }

  // ---------------------------------------------------------------- lista
  function renderList(force = false) {
    if (!campaigns.length) {
      if (!force && lastSig === "empty") return;
      lastSig = "empty";
      mount(listEl, emptyState(
        icon("megaphone", 40),
        "Nenhuma campanha ainda",
        "Monte a primeira campanha, escolha a lista e o audio, e deixe o worker discar dentro da janela.",
        h("div", { class: "row", style: { justifyContent: "center", gap: "8px" } },
          h("button", { class: "btn primary", onClick: () => openCreate() },
            h("span", { html: icon("plus", 15) }), "Nova campanha"),
          h("button", { class: "btn ghost", onClick: () => { location.hash = "#/contatos"; } }, "Ver contatos"))));
      return;
    }
    const sig = JSON.stringify(campaigns.map((c) => [c.id, c.status, c.stats]));
    if (!force && sig === lastSig) return;
    lastSig = sig;
    mount(listEl, campaigns.map(campaignCard));
  }

  async function load() {
    const data = await get("/app/campaigns");
    campaigns = data.campaigns || [];
    renderList(true);
  }

  // ---------------------------------------------------------------- detalhe
  async function openDetail(id) {
    const box = h("div", { class: "stack" });
    detail = { id, page: 1, box, live: false };
    detailModalRef = modal({
      title: "Detalhes da campanha",
      sub: "Contato por contato, com o resultado de cada ligacao",
      wide: true,
      body: box,
      actions: [{ label: "Fechar", kind: "ghost" }],
      onClose: () => { detail = null; detailModalRef = null; },
    });
    await paintDetail();
  }

  async function paintDetail() {
    if (!detail) return;
    const current = detail;
    let data;
    try {
      data = await get(`/app/campaigns/${current.id}`, { page: current.page, page_size: 20 });
    } catch (err) {
      mount(current.box, emptyState(null, "Nao foi possivel abrir", err.message || String(err)));
      return;
    }
    if (!detail || detail.id !== current.id) return;

    const campaign = data.campaign || {};
    const st = data.stats || {};
    const jobs = data.jobs || [];
    const total = Number(st.total || 0);
    const done = Number(st.done || 0);
    const pages = Math.max(1, Number(data.pages || 1));
    current.live = campaign.status === "running" || jobs.some((j) => j.status === "running");

    const goPage = (page) => {
      if (!detail) return;
      detail.page = page;
      paintDetail();
    };

    const hangup = async (job) => {
      try {
        await post(`/app/campaigns/${current.id}/hangup`, { job_id: job.id });
        toast("Desligando a ligacao", { kind: "ok" });
        await paintDetail();
      } catch (err) {
        toast(err.message || "Falha ao desligar", { kind: "bad" });
      }
    };

    const rows = jobs.length
      ? jobs.map((job) => h("tr", null,
        h("td", null,
          h("div", { style: { fontWeight: 600 } }, job.contact.name || "Sem nome"),
          h("div", { class: "dim", style: { fontSize: "11.5px" } }, `#${job.position} / tentativa ${job.attempts}`)),
        h("td", { class: "mono" }, fmt.phone(job.contact.phone)),
        h("td", null, jobStatusPill(job.status)),
        h("td", null, job.result ? resultPill(job.result) : h("span", { class: "dim" }, "-")),
        h("td", { class: "num" }, fmt.dur(job.ring_ms)),
        h("td", { class: "num" }, fmt.dur(job.listened_ms)),
        h("td", { class: "dim nowrap" }, fmt.datetime(job.ended_at)),
        h("td", { class: "right" }, job.status === "running"
          ? h("button", { class: "btn danger sm", onClick: () => hangup(job) }, "Desligar")
          : (job.error === "campaign_hangup" ? h("span", { class: "dim", style: { fontSize: "11.5px" } }, "pedido de desligar") : null))))
      : [];

    const scroller = current.box.parentElement;
    const scrollTop = scroller ? scroller.scrollTop : 0;

    mount(current.box,
      h("div", { class: "row between", style: { gap: "12px", alignItems: "flex-start" } },
        h("div", { style: { minWidth: 0 } },
          h("div", { class: "row", style: { gap: "9px" } },
            h("b", { style: { fontSize: "15.5px" } }, campaign.name || "Campanha"),
            statusPill(campaign.status)),
          h("div", { class: "dim", style: { fontSize: "11.5px", marginTop: "3px" } },
            `${campaign.kind === "live" ? "Ao vivo" : "Audio"} / ${campaign.list_name || "sem lista"} / ${campaign.audio_name || "sem audio"}`)),
        h("div", { class: "right", style: { fontSize: "11.5px", color: "var(--text-3)" } },
          h("div", null, `Inicio: ${fmt.datetime(campaign.started_at)}`),
          h("div", null, `Fim: ${fmt.datetime(campaign.finished_at)}`))),
      h("div", { style: { display: "grid", gap: "6px" } },
        h("div", { class: "row between", style: { fontSize: "11.5px", color: "var(--text-3)" } },
          h("span", null, `${fmt.num(done)} de ${fmt.num(total)} concluidas`),
          h("span", { class: "num" }, total ? fmt.pct((done / total) * 100) : "0%")),
        bar(done, { max: total || 1 })),
      h("div", { class: "row wrap", style: { gap: "18px" } },
        counter("Total", total),
        counter("Na fila", st.queued),
        counter("Ligando", st.running),
        counter("Atenderam", st.answered),
        counter("Ouviram", st.listened)),
      h("div", { class: "row wrap", style: { gap: "14px", fontSize: "11.5px", color: "var(--text-3)" } },
        h("span", null, `Janela ${campaign.window_start} - ${campaign.window_end}`),
        h("span", null, daysLabel(campaign.days)),
        h("span", null, campaign.interval_sec
          ? `Intervalo ${campaign.interval_sec} s entre ligacoes`
          : `Intervalo ${campaign.interval_min} a ${campaign.interval_max} min`),
        h("span", null, campaign.daily_cap ? `Limite ${campaign.daily_cap}/dia` : "Sem limite diario"),
        h("span", null, `Toque ${fmt.dur(campaign.ring_ms)}`),
        h("span", { class: campaign.record_audio ? "rec-on" : "" },
          campaign.record_audio ? "Grava as ligacoes" : "Sem gravacao"),
        campaign.remarketing_campaign_id
          ? h("span", { class: "rec-on" }, `Nao atendidos vao para ${campaign.remarketing_name || "remarketing"}`)
          : null),
      jobs.length
        ? h("div", { class: "card", style: { background: "var(--surface-2)" } },
            h("div", { class: "table-wrap" },
              h("table", { class: "data" },
                h("thead", null, h("tr", null,
                  ["Contato", "Telefone", "Status", "Resultado", "Toque", "Ouviu", "Terminou", ""]
                    .map((label) => h("th", null, label)))),
                h("tbody", null, rows))))
        : emptyState(icon("users", 40), "Nenhum job ainda", "Inicie a campanha para materializar os contatos da lista."),
      h("div", { class: "row between" },
        h("span", { class: "dim", style: { fontSize: "12px" } }, `${fmt.num(data.total || 0)} contatos na campanha`),
        h("div", { class: "row", style: { gap: "8px" } },
          h("button", { class: "btn ghost sm", disabled: current.page <= 1, onClick: () => goPage(current.page - 1) }, "Anterior"),
          h("span", { class: "mono" }, `${current.page}/${pages}`),
          h("button", { class: "btn ghost sm", disabled: current.page >= pages, onClick: () => goPage(current.page + 1) }, "Proxima"))));

    if (scroller) scroller.scrollTop = scrollTop;
  }

  // ---------------------------------------------------------------- nova campanha
  async function openForm(existing) {
    const editing = existing && existing.id ? existing : null;
    const settled = await Promise.allSettled([
      get("/app/lists"), get("/app/audios"), get("/app/numbers"), get("/app/campaigns"),
    ]);
    const pick = (index, key) => (settled[index].status === "fulfilled"
      ? (settled[index].value[key] || []) : []);
    const lists = pick(0, "lists");
    const audios = pick(1, "audios");
    const numbers = pick(2, "numbers");
    const campaigns = pick(3, "campaigns");

    let kind = "audio";

    const nameInput = h("input", { class: "input", maxlength: "120", placeholder: "Ex: Reativacao leads frios" });

    const listSelect = h("select", { class: "select" },
      h("option", { value: "" }, "Escolha uma lista"),
      lists.map((item) => h("option", { value: item.id }, `${item.name} (${fmt.num(item.count || 0)} contatos)`)));
    const listField = h("div", { class: "field" },
      h("label", null, "Lista de contatos"),
      lists.length ? listSelect : emptyState(icon("users", 40), "Nenhuma lista ainda",
        "Importe contatos em CSV para montar a campanha.",
        h("button", { class: "btn ghost sm", onClick: () => { goTo("#/contatos"); } }, "Ir para contatos")),
      lists.length ? null : h("span", { class: "hint" }, "A campanha precisa de uma lista com contatos."));

    const audioSelect = h("select", { class: "select" },
      h("option", { value: "" }, "Escolha um audio"),
      audios.map((item) => h("option", { value: item.id }, `${item.name}${item.duration_ms ? ` (${fmt.dur(item.duration_ms)})` : ""}`)));
    const audioField = h("div", { class: "field" },
      h("label", null, "Audio da ligacao"),
      audios.length ? audioSelect : emptyState(icon("waveform", 40), "Nenhum audio ainda",
        "Grave, suba um arquivo ou gere por TTS.",
        h("button", { class: "btn ghost sm", onClick: () => { goTo("#/audios"); } }, "Ir para audios")),
      audios.length ? h("span", { class: "hint" }, "Toca quando a pessoa atende, com o toque medido por aqui.") : null);

    const numberSelect = h("select", { class: "select" },
      h("option", { value: "" }, "Qualquer numero conectado"),
      numbers.map((item) => h("option", { value: item.id },
        `${item.label || "Numero"} ${item.phone ? fmt.phone(item.phone) : ""} - ${item.status}`)));

    const segAudio = h("button", { type: "button", class: "on" }, "Audio gravado");
    const segLive = h("button", { type: "button" }, "Ligacao ao vivo");
    const seg = h("div", { class: "seg" }, segAudio, segLive);
    const kindHint = h("span", { class: "hint" }, "O worker toca o audio assim que a pessoa atende.");

    const ring = h("input", { type: "range", min: "15", max: "90", step: "5", value: "25", style: { width: "100%" } });
    const ringOut = h("span", { class: "mono" }, "25s");
    ring.addEventListener("input", () => { ringOut.textContent = `${ring.value}s`; });

    const intervalMin = h("input", { class: "input", type: "number", min: "5", max: "1440", value: "20" });
    const intervalMax = h("input", { class: "input", type: "number", min: "5", max: "1440", value: "60" });
    const intervalSec = h("input", { class: "input", type: "number", min: "0", max: "3600", value: "0" });
    const windowStart = h("input", { class: "input", type: "time", value: "09:00" });
    const windowEnd = h("input", { class: "input", type: "time", value: "18:00" });
    const dailyCap = h("input", { class: "input", type: "number", min: "0", value: "0" });
    const retry = h("input", { type: "checkbox", checked: true });

    const remarkSelect = h("select", { class: "select" },
      h("option", { value: "" }, "Nada - so fica no relatorio"),
      h("option", { value: "new" }, "Criar campanha de remarketing"),
      campaigns
        .filter((item) => item.status !== "done")
        .map((item) => h("option", { value: String(item.id) }, item.name)));
    const remarkField = field("Contatos nao atendidos vao para", remarkSelect,
      "Quem nao atender entra na fila dessa campanha automaticamente.");

    const recordAudio = h("input", { type: "checkbox", checked: true });
    const recordSwitch = h("label", { class: "sw" },
      h("span", { class: "sw-icon", html: icon("mic", 16) }),
      h("span", { class: "sw-text" },
        h("span", { class: "sw-title" }, "Gravar as ligacoes"),
        h("span", { class: "sw-sub" }, "Salva as duas pontas da chamada e deixa o audio na aba Ligacoes.")),
      recordAudio,
      h("span", { class: "sw-track" }),
    );

    const dayInputs = WEEK.map(([value, label]) => ({
      value,
      input: h("input", { type: "checkbox", checked: value <= 5 }),
      label,
    }));
    const daysBox = h("div", { class: "row wrap", style: { gap: "12px" } },
      dayInputs.map(({ input, label }) => h("label", { class: "check" }, input, label)));

    const ruleInputs = {};
    const rulesBox = h("div", { class: "stack", style: { gap: "0px" } },
      RULES.map(([key, label, placeholder]) => {
        const area = h("textarea", { class: "input", rows: "2", placeholder, style: { minHeight: "58px" } });
        ruleInputs[key] = area;
        return h("div", { class: "rule-row" },
          h("div", null,
            h("div", { style: { fontSize: "13px", fontWeight: 600 } }, label),
            h("div", { class: "dim", style: { fontSize: "11px" } }, "Deixe vazio para nao enviar")),
          area);
      }));

    const errEl = h("div", { style: { color: "var(--bad)", fontSize: "12.5px", minHeight: "16px" } });

    if (editing) {
      nameInput.value = editing.name || "";
      if (editing.kind === "live") applyKind("live");
      if (editing.list_id) listSelect.value = String(editing.list_id);
      if (editing.audio_id) audioSelect.value = String(editing.audio_id);
      if (editing.number_id) numberSelect.value = String(editing.number_id);
      ring.value = String(Math.round((Number(editing.ring_ms) || 25000) / 1000));
      ringOut.textContent = `${ring.value}s`;
      intervalMin.value = String(editing.interval_min || 0);
      intervalMax.value = String(editing.interval_max || 0);
      intervalSec.value = String(editing.interval_sec || 0);
      windowStart.value = editing.window_start || "09:00";
      windowEnd.value = editing.window_end || "18:00";
      dailyCap.value = String(editing.daily_cap || 0);
      retry.checked = Boolean(editing.retry_no_answer);
      recordAudio.checked = Number(editing.record_audio) !== 0;
      const savedDays = Array.isArray(editing.days) ? editing.days.map(Number) : [];
      dayInputs.forEach((day) => { day.input.checked = savedDays.includes(day.value); });
      const savedRules = editing.post_rules || {};
      RULES.forEach(([key]) => {
        if (savedRules[key]) ruleInputs[key].value = savedRules[key];
      });
      if (editing.remarketing_campaign_id) remarkSelect.value = String(editing.remarketing_campaign_id);
    }

    const baseSection = section("1. O que vai ser dito", [
      field("Nome da campanha", nameInput, "Aparece no painel e nos relatorios."),
      h("div", { class: "field" }, h("label", null, "Tipo de disparo"), seg, kindHint),
      audioField,
      recordSwitch,
    ]);
    const audienceSection = section("2. Para quem e de onde", [
      listField,
      field("Numero que disca", numberSelect, "Vazio deixa o worker escolher entre os numeros conectados."),
      remarkField,
    ]);
    const rhythmSection = section("3. Ritmo e janela", [
      h("div", { class: "field" }, h("label", null, "Tempo de toque: ", ringOut), ring,
        h("span", { class: "hint" }, "Entre 15 e 90 segundos antes de desistir da chamada.")),
      h("div", { class: "grid c2" },
        field("Intervalo minimo (min)", intervalMin),
        field("Intervalo maximo (min)", intervalMax)),
      field("Ou intervalo fixo (segundos)", intervalSec,
        "0 = usa os minutos acima. Ex.: 30 = uma ligacao a cada 30 segundos."),
      h("div", { class: "grid c2" },
        field("Janela inicio", windowStart),
        field("Janela fim", windowEnd)),
      h("div", { class: "field" }, h("label", null, "Dias da semana"), daysBox),
      h("div", { class: "grid c2" },
        field("Limite diario", dailyCap, "0 = sem limite."),
        h("label", { class: "check", style: { alignSelf: "end", paddingBottom: "10px" } },
          retry, "Retentar sem resposta (ate 3 tentativas)"))],
    );
    const rulesSection = section("4. Mensagem por resultado", [
      h("p", { class: "dim", style: { margin: 0, fontSize: "12px" } },
        "A mensagem cai no outbox do WhatsApp. Use {nome}, {telefone} e as variaveis do contato."),
      rulesBox,
    ]);

    const sections = [baseSection, audienceSection, rhythmSection, rulesSection];
    const steps = h("div", { class: "steps" },
      ["Base", "Publico", "Ritmo", "Mensagens"].map((label, index) =>
        h("div", { class: "step", style: { cursor: "pointer" }, onClick: () => sections[index].scrollIntoView({ behavior: "smooth", block: "start" }) },
          h("b", null, String(index + 1)), label)));

    function goTo(target) {
      if (createModalRef) {
        try { createModalRef.close(); } catch (e) { /* ja fechado */ }
        createModalRef = null;
      }
      location.hash = target;
    }

    function applyKind(next) {
      kind = next;
      segAudio.classList.toggle("on", next === "audio");
      segLive.classList.toggle("on", next === "live");
      audioField.style.display = next === "audio" ? "" : "none";
      kindHint.textContent = next === "audio"
        ? "O worker toca o audio assim que a pessoa atende."
        : "O job abre uma chamada ao vivo para voce assumir pelo painel.";
    }
    segAudio.onclick = () => applyKind("audio");
    segLive.onclick = () => applyKind("live");

    function validate() {
      const name = nameInput.value.trim();
      if (!name) return "Informe o nome da campanha.";
      if (!lists.length) return "Cadastre uma lista de contatos antes.";
      if (!listSelect.value) return "Escolha a lista de contatos.";
      if (kind === "audio" && !audios.length) return "Cadastre um audio antes de disparar.";
      if (kind === "audio" && !audioSelect.value) return "Escolha o audio que vai tocar.";
      if (!windowStart.value || !windowEnd.value) return "Preencha a janela de discagem.";
      if (!dayInputs.some((day) => day.input.checked)) return "Escolha ao menos um dia da semana.";
      const isec = Number(intervalSec.value) || 0;
      const imin = Number(intervalMin.value);
      const imax = Number(intervalMax.value);
      if (isec < 0 || isec > 3600) return "O intervalo em segundos deve ficar entre 0 e 3600.";
      if (!isec && (!imin || imin < 5)) return "O intervalo minimo e de 5 minutos.";
      if (!isec && (!imax || imax < imin)) return "O intervalo maximo deve ser maior ou igual ao minimo.";
      return "";
    }

    function payload() {
      const rules = {};
      RULES.forEach(([key]) => {
        const text = ruleInputs[key].value.trim();
        if (text) rules[key] = text;
      });
      const remark = remarkSelect.value;
      const payloadData = {
        name: nameInput.value.trim(),
        kind,
        list_id: Number(listSelect.value) || null,
        audio_id: kind === "audio" ? (Number(audioSelect.value) || null) : null,
        number_id: Number(numberSelect.value) || null,
        ring_ms: Number(ring.value) * 1000,
        interval_min: Number(intervalMin.value),
        interval_max: Number(intervalMax.value),
        interval_sec: Number(intervalSec.value) || 0,
        window_start: windowStart.value,
        window_end: windowEnd.value,
        days: dayInputs.filter((day) => day.input.checked).map((day) => day.value),
        daily_cap: Number(dailyCap.value) || 0,
        retry_no_answer: retry.checked ? 1 : 0,
        record_audio: recordAudio.checked ? 1 : 0,
        post_rules: rules,
        remarketing_campaign_id: remark && remark !== "new" ? Number(remark) : null,
        remarketing_mode: remark === "new" ? "new" : "",
      };
      return payloadData;
    }

    const modalRef = modal({
      title: editing ? "Editar campanha" : "Nova campanha",
      sub: editing
        ? "As mudancas valem para as ligacoes que ainda vao acontecer"
        : "Quatro etapas: audio, publico, ritmo e mensagens",
      wide: true,
      body: h("div", { class: "stack", style: { gap: "16px" } },
        steps, baseSection, audienceSection, rhythmSection, rulesSection, errEl),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: editing ? "Salvar alteracoes" : "Criar campanha",
          kind: "primary",
          onClick: async () => {
            const problem = validate();
            if (problem) {
              errEl.textContent = problem;
              return false;
            }
            const button = errEl.closest(".modal")?.querySelector(".modal-foot .btn.primary");
            if (button) button.disabled = true;
            try {
              if (editing) {
                await api(`/app/campaigns/${editing.id}`, { method: "PATCH", body: payload() });
                toast("Campanha atualizada", { kind: "ok" });
              } else {
                await post("/app/campaigns", payload());
                toast("Campanha criada", { kind: "ok" });
              }
              lastSig = "";
              await load();
            } catch (err) {
              errEl.textContent = err.message || "Nao foi possivel salvar";
              if (button) button.disabled = false;
              return false;
            }
          },
        },
      ],
      onClose: () => { createModalRef = null; },
    });
    createModalRef = modalRef;
  }

  const openCreate = () => openForm(null);


  // ---------------------------------------------------------------- polling
  mount(listEl, [skeletonCard(), skeletonCard()]);
  const stopPoll = poll(async () => {
    if (document.hidden) return;
    let data;
    try {
      data = await get("/app/campaigns");
    } catch (err) {
      if (!campaigns.length) {
        mount(listEl, emptyState(null, "Nao foi possivel carregar", err.message || String(err)));
      }
      return;
    }
    campaigns = data.campaigns || [];
    renderList();
    if (detail && detail.live) await paintDetail();
  }, 5000);

  return () => {
    stopPoll();
    if (createModalRef) { try { createModalRef.close(); } catch (e) { /* ja fechado */ } }
    if (detailModalRef) { try { detailModalRef.close(); } catch (e) { /* ja fechado */ } }
    createModalRef = null;
    detailModalRef = null;
    detail = null;
  };
}
