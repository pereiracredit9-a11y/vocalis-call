/* Vocalis Call — Visao geral.
   Layout de referencia: saudacao, cartoes azul/preto com mini-donut, perfil,
   grafico de linha com tooltip, placar em rosca e listas de operacao.
   O polling atualiza apenas os nos internos, nunca remonta a pagina. */

import { get, post, h, mount, fmt, toast, pill, emptyState, poll, icon, state,
  resultPill, RESULT_META } from "../core.js";
import { openCallDetail } from "../calls.js";

// ---------------------------------------------------------------- apoio

const PHASES = [
  { re: /audio|play|ouv|listen/i, label: "Tocando audio", kind: "ok" },
  { re: /answer|atend/i, label: "Atendeu", kind: "ok" },
  { re: /ring|toc|cham/i, label: "Tocando", kind: "info" },
  { re: /dial|disc/i, label: "Discando", kind: "idle" },
  { re: /hang|encerr|deslig/i, label: "Encerrando", kind: "warn" },
];

function phaseOf(raw) {
  const p = String(raw || "");
  for (const item of PHASES) if (item.re.test(p)) return item;
  return { label: p || "Em andamento", kind: "idle" };
}

const CAMPAIGN_STATUS = {
  running: { label: "Em andamento", kind: "ok" },
  paused: { label: "Pausada", kind: "warn" },
  draft: { label: "Rascunho", kind: "idle" },
  stopped: { label: "Encerrada", kind: "idle" },
  finished: { label: "Concluida", kind: "idle" },
  done: { label: "Concluida", kind: "idle" },
};

const RESULT_STYLE = {
  listened: { tone: "blue", icon: "waveform" },
  partial: { tone: "sky", icon: "clock" },
  answered: { tone: "deep", icon: "phone" },
  talked: { tone: "deep", icon: "mic" },
  no_answer: { tone: "grey", icon: "phone" },
  busy: { tone: "slate", icon: "phone" },
  not_on_whatsapp: { tone: "slate", icon: "qr" },
  hangup_panel: { tone: "grey", icon: "stop" },
  error: { tone: "red", icon: "bolt" },
};

const n = (v) => Number(v || 0);

function dayShort(iso) {
  const d = new Date(`${iso}T12:00:00`);
  return isNaN(d) ? "" : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function dayLong(iso) {
  const d = new Date(`${iso}T12:00:00`);
  return isNaN(d) ? String(iso || "") : d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" });
}

// ---------------------------------------------------------------- grafico

/** Curva suave (Catmull-Rom convertida em cubicas) para o grafico de linha. */
function smoothPath(points) {
  if (!points.length) return "";
  if (points.length === 1) return `M${points[0][0]} ${points[0][1]}`;
  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const loY = Math.min(p1[1], p2[1]);
    const hiY = Math.max(p1[1], p2[1]);
    const c1y = Math.min(hiY, Math.max(loY, p1[1] + (p2[1] - p0[1]) / 6));
    const c2y = Math.min(hiY, Math.max(loY, p2[1] - (p3[1] - p1[1]) / 6));
    d += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

function lineChart(series) {
  const calls = series.map((s) => n(s.calls));
  const answered = series.map((s) => n(s.answered));
  const labels = series.map((s) => dayShort(s.day));
  const W = 760, H = 232, L = 34, R = 14, T = 18, B = 30;
  const maxRaw = Math.max(1, ...calls, ...answered);
  const stepVal = maxRaw <= 5 ? 1 : maxRaw <= 12 ? 2 : maxRaw <= 30 ? 5 : 10;
  const top = Math.max(stepVal, Math.ceil((maxRaw * 1.18) / stepVal) * stepVal);
  const count = Math.max(1, series.length);
  const px = (i) => L + (count === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (count - 1));
  const py = (v) => T + (H - T - B) * (1 - v / top);
  const callPts = calls.map((v, i) => [px(i), py(v)]);
  const ansPts = answered.map((v, i) => [px(i), py(v)]);
  const callLine = smoothPath(callPts);
  const ansLine = smoothPath(ansPts);
  const area = `${callLine} L${px(count - 1).toFixed(1)} ${H - B} L${px(0).toFixed(1)} ${H - B} Z`;
  const grid = [0, 0.5, 1].map((f) => {
    const y = T + (H - T - B) * (1 - f);
    return `<line class="lc-grid" x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
  }).join("");
  const yLabels = [1, 0.5, 0].map((f) => `<span>${fmt.num(Math.round(top * f))}</span>`).join("");
  const xStep = labels.length > 20 ? 5 : labels.length > 10 ? 2 : 1;
  const xLabels = labels.map((l, i) => {
    const show = i % xStep === 0 || i === labels.length - 1;
    return `<span>${show ? l : ""}</span>`;
  }).join("");

  const wrap = h("div", { class: "lc" });
  wrap.innerHTML = `
    <div class="lc-y">${yLabels}</div>
    <svg class="lc-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Ligacoes por dia">
      <defs>
        <linearGradient id="lc-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(59,130,246,.38)"/>
          <stop offset="100%" stop-color="rgba(59,130,246,0)"/>
        </linearGradient>
        <linearGradient id="lc-stroke" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#93c5fd"/><stop offset="55%" stop-color="#3b82f6"/><stop offset="100%" stop-color="#38bdf8"/>
        </linearGradient>
      </defs>
      ${grid}
      <path class="lc-area" d="${area}"/>
      <path class="lc-line" d="${ansLine}"/>
      <path class="lc-line main" d="${callLine}"/>
    </svg>
    <div class="lc-x">${xLabels}</div>
    <span class="lc-cursor" hidden></span>
    <div class="lc-tip"></div>
  `;

  const svg = wrap.querySelector(".lc-svg");
  const cursor = wrap.querySelector(".lc-cursor");
  const tip = wrap.querySelector(".lc-tip");

  const move = (ev) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const rel = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    const i = Math.round(rel * (series.length - 1));
    const xRatio = px(i) / W;
    const yPx = (py(calls[i]) / H) * 232;
    const clamped = Math.min(0.86, Math.max(0.14, xRatio));
    cursor.hidden = false;
    cursor.style.left = `calc(34px + (100% - 34px) * ${xRatio.toFixed(4)})`;
    cursor.style.top = `${yPx.toFixed(1)}px`;
    const label = dayLong(series[i].day);
    const callWord = calls[i] === 1 ? "ligacao" : "ligacoes";
    const ansWord = answered[i] === 1 ? "atendida" : "atendidas";
    tip.innerHTML = `<em>${label}</em><b>${fmt.num(calls[i])}</b>${callWord}<span>${fmt.num(answered[i])} ${ansWord}</span>`;
    tip.classList.add("on");
    tip.style.left = `calc(34px + (100% - 34px) * ${clamped.toFixed(4)})`;
    tip.style.top = `${yPx.toFixed(1)}px`;
  };
  wrap.addEventListener("pointermove", move);
  wrap.addEventListener("pointerleave", () => {
    cursor.hidden = true;
    tip.classList.remove("on");
  });
  return wrap;
}

// ---------------------------------------------------------------- pagina

export async function render(view, ctx) {
  const user = state.user || {};
  const firstName = String(user.name || user.email || "").trim().split(/\s+/)[0] || "";
  const todayRaw = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  const today = todayRaw.charAt(0).toUpperCase() + todayRaw.slice(1);

  let alive = true;
  const timers = new Map();
  const seen = new Map();
  let stopPoll = null;
  let searchTerm = "";
  let cache = { recent: [], summary: null };
  let period = "hoje";
  const PERIODS = [["hoje", "Hoje"], ["ontem", "Ontem"], ["7d", "7 dias"], ["30d", "30 dias"]];
  const periodLabel = () => (period === "hoje" ? "hoje" : period === "ontem" ? "ontem" : `ultimos ${period === "7d" ? 7 : 30} dias`);

  const chartSig = { value: "" };
  const activitySig = { value: "" };
  const campaignSig = { value: "" };
  const recentSig = { value: "" };
  const replySig = { value: "" };

  // ------------------------------------------------------------ nos
  const heroStatus = h("span", { class: "dash-status-copy" }, "carregando a operacao...");
  const heroDot = h("i", { class: "dot" });
  const noticeHost = h("div");

  const callsValue = h("div", { class: "cc-value" }, "—");
  const callsLabel = h("span", null, "Ligacoes hoje");
  const callsTrend = h("span", { class: "cc-trend" }, "—");
  const callsFoot = h("span", { class: "cc-foot" }, "carregando...");

  const rateValue = h("div", { class: "cc-value" }, "—");
  const rateTrend = h("span", { class: "cc-trend" }, "—");
  const rateFoot = h("span", { class: "cc-foot" }, "carregando...");

  // anel svg com ponta arredondada: mais legivel que conic-gradient
  function setArc(arc, pct) {
    if (!arc) return;
    const r = Number(arc.getAttribute("r")) || 40;
    const c = 2 * Math.PI * r;
    const p = Math.max(0, Math.min(100, Number(pct) || 0));
    arc.setAttribute("stroke-dasharray", `${((c * p) / 100).toFixed(2)} ${c.toFixed(2)}`);
  }

  function miniDonut(cap) {
    const num = h("span", { class: "cc-donut-num" }, "—");
    const capEl = h("span", { class: "cc-donut-cap" }, cap);
    const svg = h("div", { class: "cc-ring-box", html:
      '<svg class="cc-ring" viewBox="0 0 96 96" aria-hidden="true">' +
        '<circle class="cc-ring-track" cx="48" cy="48" r="40"/>' +
        '<circle class="cc-ring-arc" cx="48" cy="48" r="40"/>' +
      "</svg>" });
    const el = h("div", { class: "cc-donut" }, svg,
      h("div", { class: "cc-donut-hole" }, num, capEl));
    return { el, num, cap: capEl, arc: el.querySelector(".cc-ring-arc") };
  }
  const callsRing = miniDonut("vs. ontem");
  const rateRing = miniDonut("audio completo");
  const profileStatus = h("span", null, "carregando o status...");

  const chartHost = h("div", { class: "chart-host" },
    h("div", { class: "skel", style: { height: "232px", borderRadius: "14px" } }));
  const chartTotal = h("b", null, "—");
  const chartPeak = h("span", { class: "peak" }, "carregando...");

  const activityHost = h("div", { class: "act-list" },
    ...Array.from({ length: 4 }, () => h("div", { class: "act-skel" },
      h("div", { class: "skel", style: { width: "38px", height: "38px", borderRadius: "12px" } }),
      h("div", { style: { display: "grid", gap: "6px", flex: "1" } },
        h("div", { class: "skel", style: { height: "10px", width: "48%" } }),
        h("div", { class: "skel", style: { height: "8px", width: "30%" } })),
      h("div", { class: "skel", style: { height: "20px", width: "42px", borderRadius: "8px" } }))));

  const ringCap = h("span", { class: "donut-cap" }, "score do dia");
  const ring = h("div", { class: "donut" },
    h("div", { class: "ring-box", html:
      '<svg class="ring" viewBox="0 0 164 164" aria-hidden="true">' +
        '<defs><linearGradient id="ring-grad" x1="0" y1="1" x2="1" y2="0">' +
          '<stop offset="0%" stop-color="#2563eb"/><stop offset="55%" stop-color="#4f8dff"/><stop offset="100%" stop-color="#9dc6ff"/>' +
        "</linearGradient></defs>" +
        '<circle class="ring-track" cx="82" cy="82" r="71"/>' +
        '<circle class="ring-arc" cx="82" cy="82" r="71"/>' +
      "</svg>" }),
    h("div", { class: "donut-hole" },
      h("b", { class: "donut-value" }, "—"),
      ringCap));
  const ringArc = ring.querySelector(".ring-arc");
  const scoreNum = ring.querySelector(".donut-value");
  const scoreGrade = h("span", { class: "pill info" }, "sem dados");
  const madeVal = h("b", null, "0");
  const notMadeVal = h("b", null, "0");
  const madeBar = h("i");
  const notMadeBar = h("i", { class: "slate" });
  const scoreNote = h("div", { class: "score-note" }, "Atendimento e audicao aparecem quando houver ligacoes hoje.");

  const recentHost = h("div");
  const recentSub = h("div", { class: "sub" }, "carregando...");
  const campaignHost = h("div", { class: "camp-list" });
  const liveHost = h("div", { class: "live-list" });
  const replyHost = h("div", { class: "reply-dash" });
  const replyState = h("span", { class: "pill idle" }, "—");

  // ------------------------------------------------------------ cabecalho
  const searchInput = h("input", {
    class: "dash-search-input",
    type: "search",
    placeholder: "Buscar nas ligacoes recentes...",
    "aria-label": "Buscar nas ligacoes recentes",
    onInput: (e) => {
      searchTerm = e.target.value;
      paintRecent(cache.recent);
    },
  });

  const dashSub = h("p", null, "Aqui esta o resumo das suas ligacoes de hoje.");
  const periodButtons = [];
  const periodSeg = h("div", { class: "seg" },
    PERIODS.map(([key, label]) => {
      const btn = h("button", { type: "button", class: key === period ? "on" : "" }, label);
      btn.addEventListener("click", async () => {
        if (period === key) return;
        period = key;
        periodButtons.forEach(([k, el]) => el.classList.toggle("on", k === period));
        await refresh();
      });
      periodButtons.push([key, btn]);
      return btn;
    }));

  const head = h("header", { class: "dash-head" },
    h("div", { class: "dash-hello" },
      h("span", { class: "dash-eyebrow" }, today),
      h("h2", null, "Ola, ", h("span", null, firstName || "tudo certo"), "!"),
      dashSub,
      h("div", { class: "dash-statusline" }, heroDot, heroStatus),
    ),
    h("div", { class: "dash-tools" },
      periodSeg,
      h("label", { class: "dash-search" }, h("span", { html: icon("search", 16) }), searchInput),
      h("button", {
        class: "dash-icon-btn", "aria-label": "Relatorios",
        onClick: () => { location.hash = "#/relatorios"; },
      }, h("span", { html: icon("chart", 17) })),
      h("button", {
        class: "dash-icon-btn has-dot", "aria-label": "Campanhas",
        onClick: () => { location.hash = "#/campanhas"; },
      }, h("span", { html: icon("megaphone", 17) })),
      h("button", {
        class: "dash-avatar-btn", "aria-label": "Abrir conta",
        title: user.name || user.email || "Conta",
        onClick: () => { location.hash = "#/conta"; },
      }, fmt.initials(user.name || user.email || "VC")),
    ),
  );

  // ------------------------------------------------------------ cartoes
  function creditCard(kind, { label, iconName, value, trend, foot, ring }) {
    return h("article", { class: `credit-card ${kind}` },
      h("span", { class: "cc-orbit one" }),
      h("span", { class: "cc-orbit two" }),
      h("div", { class: "cc-main" },
        h("div", { class: "cc-top" },
          h("span", { class: "cc-label" }, label),
          h("span", { class: "cc-icon", html: icon(iconName, 16) })),
        value,
        h("div", { class: "cc-bottom" }, trend, foot)),
      ring.el,
    );
  }

  const cards = h("div", { class: "dash-cards" },
    creditCard("blue", { label: callsLabel, iconName: "phone", value: callsValue, trend: callsTrend, foot: callsFoot, ring: callsRing }),
    creditCard("dark", { label: "Taxa de atendimento", iconName: "check", value: rateValue, trend: rateTrend, foot: rateFoot, ring: rateRing }),
  );

  // ------------------------------------------------------------ grafico
  const chartSub = h("div", { class: "sub" }, "ultimos 14 dias");
  const chartPanel = h("section", { class: "card dash-card chart-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Ritmo das ligacoes"),
        chartSub),
      h("div", { class: "dash-legend" },
        h("span", null, h("i", { class: "lg-dot blue" }), "Ligacoes"),
        h("span", null, h("i", { class: "lg-dot sky" }), "Atendidas"))),
    h("div", { class: "dash-card-body" },
      h("div", { class: "chart-total" },
        chartTotal, h("span", null, "ligacoes no periodo"), chartPeak),
      chartHost),
  );

  // ------------------------------------------------------------ atividade
  const activitySub = h("div", { class: "sub" }, "resultado das ligacoes de hoje");
  const activityPill = h("span", { class: "pill info" }, "hoje");
  const activityPanel = h("section", { class: "card dash-card activity-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Atividade"),
        activitySub),
      activityPill),
    h("div", { class: "dash-card-body" }, activityHost),
    h("a", { class: "dash-card-link", href: "#/relatorios" },
      "Ver relatorio completo", h("span", { html: icon("arrow", 13) })),
  );

  // ------------------------------------------------------------ placar
  const rateTile = h("b", null, "0%");
  const listenedTile = h("b", null, "0%");
  const ringTile = h("b", null, "0s");
  const metricTile = (label, value) => h("div", { class: "score-metric" },
    h("span", { class: "score-metric-lbl" }, label), value);

  const scoreTitle = h("h3", null, "Placar do dia");
  const scoreSub = h("div", { class: "sub" }, "qualidade das chamadas");
  const scorePanel = h("section", { class: "card dash-card score-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        scoreTitle,
        scoreSub),
      scoreGrade),
    h("div", { class: "dash-card-body" },
      h("div", { class: "score-hero" },
        h("div", { class: "score-ring-wrap" }, h("span", { class: "score-halo" }), ring),
        h("div", { class: "score-metrics" },
          metricTile("Atendimento", rateTile),
          metricTile("Audio completo", listenedTile),
          metricTile("Toque medio", ringTile))),
      h("div", { class: "dl" },
        h("div", { class: "dl-row" },
          h("i", { class: "dl-dot blue" }), h("span", null, "Feitas"), madeVal),
        h("div", { class: "dl-track" }, madeBar),
        h("div", { class: "dl-row" },
          h("i", { class: "dl-dot slate" }), h("span", null, "Nao feitas"), notMadeVal),
        h("div", { class: "dl-track" }, notMadeBar)),
      scoreNote),
  );

  // ------------------------------------------------------------ perfil
  const profilePanel = h("section", { class: "card dash-card profile-card" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Perfil"),
        h("div", { class: "sub" }, "sua conta")),
      h("span", { class: "pill ok" }, h("i", { class: "dot" }), "online")),
    h("div", { class: "dash-card-body" },
      h("div", { class: "profile-top" },
        h("div", { class: "profile-avatar" }, fmt.initials(user.name || user.email || "VC")),
        h("div", { style: { minWidth: "0" } },
          h("div", { class: "profile-name truncate" }, user.name || user.email || "Conta"),
          h("div", { class: "profile-plan" }, "Acesso completo · sem limite de volume"))),
      h("div", { class: "profile-actions" },
        h("a", { class: "btn primary sm", href: "#/ligar" }, h("span", { html: icon("phone", 13) }), "Ligar agora"),
        h("a", { class: "btn ghost sm", href: "#/campanhas" }, h("span", { html: icon("megaphone", 13) }), "Campanha"),
        h("a", { class: "btn ghost sm", href: "#/conta" }, h("span", { html: icon("gear", 13) }), "Conta")),
      h("div", { class: "profile-about" },
        h("span", { class: "lbl" }, "Sobre"),
        profileStatus,
        h("span", { class: "dim truncate" }, user.email || ""))),
  );

  // ------------------------------------------------------------ espelho (celular)
  const phoneVer = h("span", { class: "phone-ver" }, "extensão");
  const phoneSignal = h("span", { class: "phone-signal" }, h("i", { class: "dot" }), "WhatsApp");
  const phoneCampName = h("div", { class: "phone-camp-name" }, "nenhuma campanha");
  const phoneCampState = h("span", { class: "phone-camp-state" }, "—");
  const phoneDone = h("b", null, "0");
  const phoneTotal = h("span", null, "de 0");
  const phonePct = h("em", null, "0%");
  const phoneBarFill = h("i");
  const phoneCallHost = h("div", { class: "phone-call-slot" });
  const phoneAnswered = h("b", null, "0");
  const phoneListened = h("b", null, "0");
  const phoneQueued = h("b", null, "0");
  const phoneEta = h("div", { class: "phone-eta" }, "—");
  const phoneFeed = h("div", { class: "phone-feed" });
  const phoneFoot = h("div", { class: "phone-foot" }, "—");

  const mirrorPanel = h("section", { class: "card dash-card mirror-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Espelho do celular"),
        h("div", { class: "sub" }, "a extensao discando, ao vivo")),
      h("span", { class: "pill ok" }, h("i", { class: "dot" }), "tempo real")),
    h("div", { class: "dash-card-body tight" },
      h("div", { class: "phone" },
        h("div", { class: "phone-notch" }),
        h("div", { class: "phone-screen" },
          h("div", { class: "phone-top" }, phoneSignal, phoneVer),
          h("div", { class: "phone-camp" }, phoneCampName, phoneCampState),
          h("div", { class: "phone-count" }, phoneDone, phoneTotal, phonePct),
          h("div", { class: "phone-bar" }, phoneBarFill),
          phoneCallHost,
          h("div", { class: "phone-stats" },
            h("div", null, phoneAnswered, h("span", null, "atenderam")),
            h("div", null, phoneListened, h("span", null, "ouviram")),
            h("div", null, phoneQueued, h("span", null, "na fila"))),
          phoneEta,
          phoneFeed,
          phoneFoot),
        h("div", { class: "phone-home" }))),
  );

  // ------------------------------------------------------------ ao vivo
  const liveQueue = h("span", { class: "live-queue" }, "—");
  const livePanel = h("section", { class: "card dash-card live-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Ao vivo"),
        h("div", { class: "sub" }, "chamada em curso e a proxima da fila")),
      h("div", { class: "live-head-tags" }, liveQueue,
        h("span", { class: "pill ok" }, h("i", { class: "dot" }), "tempo real"))),
    h("div", { class: "dash-card-body tight" }, liveHost),
  );

  // ------------------------------------------------------------ campanhas
  const campaignPanel = h("section", { class: "card dash-card campaign-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Campanhas"),
        h("div", { class: "sub" }, "fila e progresso por campanha")),
      h("a", { class: "dash-quiet-link", href: "#/campanhas" }, "Ver todas")),
    h("div", { class: "dash-card-body tight" }, campaignHost),
  );

  // ------------------------------------------------------------ respostas automaticas
  const replyPanel = h("section", { class: "card dash-card reply-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Respostas automaticas"),
        h("div", { class: "sub" }, "quem voce ligou e voltou a falar")),
      h("div", { class: "dash-head-tools" }, replyState,
        h("a", { class: "dash-quiet-link", href: "#/respostas" }, "Ajustar"))),
    h("div", { class: "dash-card-body tight" }, replyHost),
  );

  // ------------------------------------------------------------ recentes
  const recentPanel = h("section", { class: "card dash-card recent-panel" },
    h("div", { class: "dash-card-head" },
      h("div", null,
        h("h3", null, "Ligacoes recentes"),
        recentSub),
      h("a", { class: "dash-quiet-link", href: "#/crm" }, "Abrir CRM")),
    h("div", { class: "dash-card-body tight" }, recentHost),
  );

  mount(view,
    h("div", { class: "dash" },
      head,
      noticeHost,
      h("div", { class: "dash-layout" },
        h("div", { class: "dash-main" },
          cards,
          h("div", { class: "dash-mid" }, chartPanel, scorePanel),
          replyPanel,
          campaignPanel,
          recentPanel),
        h("aside", { class: "dash-side" },
          mirrorPanel,
          profilePanel,
          activityPanel,
          livePanel),
      ),
    ),
  );

  // ------------------------------------------------------------ pintura

  function paintHero(summary) {
    const online = n(summary.numbers_online);
    const worker = !!summary.worker_online;
    heroDot.className = `dot ${online > 0 ? "on" : "warn"}`;
    heroStatus.replaceChildren(
      h("span", null, online > 0
        ? `${online} ${online === 1 ? "numero online" : "numeros online"}`
        : "nenhum numero online"),
      h("span", { class: "dim" }, "·"),
      h("span", { class: "dim" }, worker ? "worker conectado" : "worker parado"),
    );
    profileStatus.textContent = `${online} ${online === 1 ? "numero online" : "numeros online"} · ${worker ? "worker conectado" : "worker parado"}`;
  }

  function paintNotice(summary) {
    if (n(summary.numbers_online) > 0) { noticeHost.replaceChildren(); return; }
    noticeHost.replaceChildren(
      h("section", { class: "card dash-card dash-notice" },
        h("div", { class: "dash-card-body notice-row" },
          h("span", { class: "act-ico blue", style: { width: "42px", height: "42px" }, html: icon("qr", 19) }),
          h("div", { class: "notice-copy" },
            h("b", null, "Nenhum WhatsApp conectado"),
            h("span", null, "Conecte um numero pela extensao do Chrome ou suba o simulador para as ligacoes sairem.")),
          h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
            h("button", { class: "btn sm", onClick: () => { location.hash = "#/extensao"; } },
              h("span", { html: icon("download", 13) }), "Baixar extensao"),
            h("button", { class: "btn ghost sm", onClick: () => { location.hash = "#/numeros"; } },
              h("span", { html: icon("qr", 13) }), "Conectar numero")),
        )),
    );
  }

  function deltaChip(el, { current, previous, mode = "pct", label = "vs. ontem" }) {
    const past = String(label || "").replace(/^vs\.\s*/i, "");
    el.className = "cc-trend";
    if (previous === null || previous === undefined) {
      el.classList.add("flat");
      el.textContent = "sem comparativo";
      return;
    }
    if (previous === 0 && mode !== "pts") {
      el.classList.add("flat");
      el.textContent = current > 0 ? `sem base em ${past}` : `sem ligacoes em ${past}`;
      return;
    }
    const diff = mode === "pts"
      ? current - previous
      : ((current - previous) / previous) * 100;
    const abs = Math.abs(diff);
    if (diff > 0.5) {
      el.classList.add("up");
      el.textContent = `▲ ${mode === "pts" ? Math.round(abs) + " pts" : Math.round(abs) + "%"} ${label}`;
    } else if (diff < -0.5) {
      el.classList.add("down");
      el.textContent = `▼ ${mode === "pts" ? Math.round(abs) + " pts" : Math.round(abs) + "%"} ${label}`;
    } else {
      el.classList.add("flat");
      el.textContent = `= ${label}`;
    }
  }

  function paintCards(summary) {
    const k = summary.kpis || {};
    const prev = summary.previous || {};
    const rangeLabel = summary.range_label || "hoje";
    const prevLabel = summary.previous_label || "vs. ontem";
    const hasPrev = prev.calls !== null && prev.calls !== undefined;
    const prevCalls = hasPrev ? n(prev.calls) : null;
    const prevRate = hasPrev && prev.calls > 0 && prev.answered_rate !== null
      ? n(prev.answered_rate)
      : null;
    const rate = n(k.answered_rate);

    const scope = rangeLabel === "hoje"
      ? "Ligacoes hoje"
      : rangeLabel === "ontem"
        ? "Ligacoes ontem"
        : `Ligacoes · ${rangeLabel.replace(/^ultimos\s+/, "")}`;
    callsLabel.textContent = scope;

    callsValue.replaceChildren(fmt.num(k.calls_today), h("small", null, " ligacoes"));
    callsFoot.textContent = `${fmt.num(k.calls_total)} no total`;
    deltaChip(callsTrend, { current: n(k.calls_today), previous: prevCalls, label: prevLabel });

    rateValue.replaceChildren(fmt.pct(rate), h("small", null, " de atendimento"));
    rateFoot.textContent = `${fmt.num(k.answered_count)} de ${fmt.num(k.calls_today)} · ${rangeLabel}`;
    deltaChip(rateTrend, { current: rate, previous: prevRate, mode: "pts", label: prevLabel });

    const totalCalls = n(k.calls_total);
    let callsRingPct = 0;
    let callsRingTxt = "—";
    if (prevCalls !== null && prevCalls > 0) {
      const diff = ((n(k.calls_today) - prevCalls) / prevCalls) * 100;
      callsRingPct = Math.max(0, Math.min(100, Math.abs(diff)));
      callsRingTxt = `${diff >= 0 ? "+" : ""}${Math.round(diff)}%`;
    } else if (totalCalls > 0) {
      callsRingPct = Math.min(100, (n(k.calls_today) / totalCalls) * 100);
      callsRingTxt = `${Math.round(callsRingPct)}%`;
    }
    callsRing.cap.textContent = prevLabel.replace(" anteriores", "");
    callsRing.el.style.setProperty("--p", String(Math.round(callsRingPct)));
    setArc(callsRing.arc, callsRingPct);
    callsRing.num.textContent = callsRingTxt;

    const listened = n(k.listened_rate);
    rateRing.el.style.setProperty("--p", String(Math.max(0, Math.min(100, Math.round(listened)))));
    setArc(rateRing.arc, listened);
    rateRing.num.textContent = fmt.pct(listened);
  }

  function paintChart(summary) {
    const series = Array.isArray(summary.series) ? summary.series : [];
    const days = n(summary.chart_days) || series.length;
    chartSub.textContent = days ? `ultimos ${days} dias` : "periodo atual";
    const total = series.reduce((acc, s) => acc + n(s.calls), 0);
    const answered = series.reduce((acc, s) => acc + n(s.answered), 0);
    const peak = series.reduce((acc, s) => Math.max(acc, n(s.calls)), 0);
    const sig = series.map((s) => `${s.day}:${s.calls}:${s.answered}`).join("|");
    if (!series.length || !total) {
      if (chartSig.value === "empty") return;
      chartSig.value = "empty";
      chartTotal.textContent = "0";
      chartPeak.textContent = "sem historico";
      chartHost.replaceChildren(emptyState(icon("chart", 30),
        "Sem historico ainda",
        "Assim que as primeiras ligacoes terminarem, o ritmo por dia aparece aqui."));
      return;
    }
    if (chartSig.value === sig) return;
    chartSig.value = sig;
    chartTotal.textContent = fmt.num(total);
    chartPeak.textContent = `pico de ${fmt.num(peak)} em um dia · ${fmt.num(answered)} atendidas`;
    chartHost.replaceChildren(lineChart(series));
  }

  function paintScore(summary) {
    const k = summary.kpis || {};
    const rangeLabel = summary.range_label || "hoje";
    scoreTitle.textContent = rangeLabel === "hoje"
      ? "Placar do dia"
      : rangeLabel === "ontem" ? "Placar de ontem" : "Placar do periodo";
    scoreSub.textContent = rangeLabel === "hoje"
      ? "qualidade das chamadas"
      : `qualidade das chamadas · ${rangeLabel}`;
    const score = Math.max(0, Math.min(100, n(k.score)));
    const made = n(k.calls_made);
    const notMade = n(k.calls_not_made);
    const total = made + notMade;
    const hasData = total > 0 || n(k.calls_today) > 0;

    ring.style.setProperty("--v", String(score));
    setArc(ringArc, hasData ? score : 0);
    ring.classList.toggle("empty", !hasData);
    scoreNum.textContent = hasData ? `${score}%` : "—";

    const grade = String(k.score_grade || "sem dados");
    scoreGrade.textContent = grade;
    scoreGrade.className = "pill " + (!hasData ? "idle" : score >= 85 ? "ok" : score >= 70 ? "info" : score >= 50 ? "warn" : "bad");

    rateTile.textContent = fmt.pct(k.answered_rate);
    listenedTile.textContent = fmt.pct(k.listened_rate);
    ringTile.textContent = k.avg_ring_ms > 0 ? fmt.dur(k.avg_ring_ms) : "—";
    ringTile.parentElement.classList.toggle("muted", !(k.avg_ring_ms > 0));

    madeVal.textContent = fmt.num(made);
    notMadeVal.textContent = fmt.num(notMade);
    madeBar.style.width = `${total ? (made / total) * 100 : 0}%`;
    notMadeBar.style.width = `${total ? (notMade / total) * 100 : 0}%`;
    scoreNote.textContent = hasData
      ? `Atendimento ${fmt.pct(k.answered_rate)} · audio completo ${fmt.pct(k.listened_rate)} · toque ${fmt.dur(k.avg_ring_ms)}`
      : `Atendimento e audicao aparecem quando houver ligacoes em ${rangeLabel}.`;
  }

  function paintActivity(summary) {
    const rows = Array.isArray(summary.results) ? summary.results : [];
    const rangeLabel = summary.range_label || "hoje";
    const short = rangeLabel === "hoje" || rangeLabel === "ontem"
      ? rangeLabel
      : rangeLabel.replace(/^ultimos\s+/, "");
    activitySub.textContent = `resultado das ligacoes · ${rangeLabel}`;
    activityPill.textContent = short;
    const total = rows.reduce((acc, r) => acc + n(r.count), 0);
    const sig = `${rangeLabel}|${total}|` + rows.map((r) => `${r.result}:${r.count}`).join(",");
    if (activitySig.value === sig) return;
    activitySig.value = sig;

    if (!total) {
      activityHost.replaceChildren(h("div", { class: "live-empty" },
        h("span", { html: icon("waveform", 24) }),
        h("b", null, "Nenhum resultado ainda"),
        h("span", null, `As ligacoes de ${rangeLabel} aparecem aqui assim que terminarem.`)));
      return;
    }
    activityHost.replaceChildren(...rows.slice(0, 6).map((row) => {
      const key = row.result || "";
      const meta = RESULT_META[key] || { label: row.label || "Sem resultado" };
      const style = RESULT_STYLE[key] || { tone: "blue", icon: "phone" };
      const count = n(row.count);
      const pct = Math.round((count / total) * 100);
      return h("div", { class: "act-row" },
        h("span", { class: `act-ico ${style.tone}`, html: icon(style.icon, 17) }),
        h("div", { class: "act-info" },
          h("b", null, meta.label),
          h("span", null, `${fmt.num(count)} ${count === 1 ? "ligacao" : "ligacoes"}`)),
        h("span", { class: `act-badge ${style.tone}` }, `${pct}%`),
      );
    }));
  }

  function paintReplyCard(data) {
    const cfg = (data && data.config) || {};
    const rows = (data && Array.isArray(data.log)) ? data.log : [];
    const enabled = !!cfg.enabled;
    replyState.textContent = enabled ? "Ativa" : "Desligada";
    replyState.className = "pill " + (enabled ? "ok" : "idle");

    const todayKey = new Date().toDateString();
    const todayRows = rows.filter((row) => row.sent_at && new Date(row.sent_at).toDateString() === todayKey);
    const sent = todayRows.filter((row) => row.status === "sent").length;
    const pending = todayRows.filter((row) => row.status === "pending").length;
    const failed = todayRows.filter((row) => row.status === "failed").length;
    const last = rows[0] || null;

    const sig = [enabled, sent, pending, failed, cfg.delay_seconds, cfg.audio_id, cfg.document_id,
      last && last.id, last && last.status].join("|");
    if (replySig.value === sig) return;
    replySig.value = sig;

    const stat = (label, value, tone) => h("div", { class: `reply-stat ${tone || ""}` },
      h("span", { class: "reply-stat-lbl" }, label),
      h("b", null, fmt.num(value)));

    const parts = [];
    if (cfg.text) parts.push("mensagem");
    if (data && data.audio) parts.push("audio");
    if (data && data.document) parts.push("PDF");
    const footParts = [];
    if (parts.length) footParts.push(parts.join(" + "));
    footParts.push(`atraso de ${fmt.num(cfg.delay_seconds == null ? 15 : cfg.delay_seconds)}s`);
    if (enabled) footParts.push(cfg.only_called !== false ? "so quem foi chamado" : "qualquer contato");

    replyHost.replaceChildren(
      h("div", { class: "reply-stats" },
        stat("Enviadas hoje", sent, "ok"),
        stat("Na fila", pending, "warn"),
        stat("Falharam", failed, failed ? "bad" : "")),
      last
        ? h("div", { class: "reply-last" },
            h("span", { class: "avatar sm tone-a" }, fmt.initials(last.contact_name, last.phone)),
            h("div", { class: "reply-last-main" },
              h("b", { class: "truncate" }, last.contact_name || fmt.phone(last.phone)),
              h("span", { class: "dim" }, fmt.phone(last.phone))),
            resultPillSafe(last.status),
            h("span", { class: "dim nowrap", style: { fontSize: "11px" } }, fmt.ago(last.sent_at)))
        : h("div", { class: "reply-empty" },
            h("span", { html: icon("message", 16) }),
            h("span", null, enabled
              ? "Nenhuma resposta ainda. Quando um contato chamado escrever, o envio aparece aqui."
              : "Resposta automatica desligada. Ligue para responder quem chamou.")),
      h("div", { class: "reply-foot" }, footParts.join(" · ")),
    );
  }

  function resultPillSafe(status) {
    if (status === "failed") return pill("Falhou", "bad");
    if (status === "pending") return pill("Pendente", "warn");
    return pill("Enviada", "ok");
  }

  function paintCampaigns(list) {
    const rows = Array.isArray(list) ? list : [];
    const sig = rows.map((c) => `${c.id}:${c.status}:${c.done}:${c.total}:${c.single_call || 0}`).join("|");
    if (campaignSig.value === sig) return;
    campaignSig.value = sig;

    if (!rows.length) {
      campaignHost.replaceChildren(emptyState(icon("megaphone", 28),
        "Nenhuma campanha ainda",
        "Monte uma campanha com lista, audio e janela de horario para disparar em lote.",
        h("a", { class: "btn primary sm", href: "#/campanhas", style: { marginTop: "4px" } }, "Criar campanha")));
      return;
    }

    const batches = rows.filter((c) => !c.single_call);
    const singles = rows.filter((c) => c.single_call);

    const campRow = (c, isSingle) => {
      const total = n(c.total);
      const done = n(c.done);
      const progress = c.progress !== undefined && c.progress !== null
        ? n(c.progress)
        : (total ? (done / total) * 100 : 0);
      const st = CAMPAIGN_STATUS[c.status] || { label: String(c.status || "—"), kind: "idle" };
      const cleanName = String(c.name || "Campanha").replace(/^(Ligacao avulsa:|Avulsa\s*[·:—-])\s*/i, "");
      const title = isSingle ? (cleanName || "Ligacao avulsa") : (c.name || "Campanha");
      return h("div", { class: `camp-row${isSingle ? " single" : ""}` },
        h("span", { class: `camp-ico${isSingle ? " solo" : ""}`, html: icon(isSingle ? "phone" : "megaphone", 14) }),
        h("div", { class: "camp-main" },
          h("b", { class: "truncate" }, title),
          h("span", null, isSingle
            ? `${fmt.num(done)} de ${fmt.num(total)} ligacoes avulsas`
            : `${fmt.num(done)} de ${fmt.num(total)} ligacoes`)),
        h("div", { class: "camp-bar" }, h("i", { style: { width: `${Math.min(100, progress)}%` } })),
        h("span", { class: `pill ${st.kind}` }, st.label),
        h("a", { class: "camp-go", href: "#/campanhas", "aria-label": "Abrir campanha" },
          h("span", { html: icon("arrow", 14) })),
      );
    };

    const nodes = batches.slice(0, 4).map((c) => campRow(c, false));
    if (singles.length) {
      if (nodes.length) nodes.push(h("div", { class: "camp-divider" }, "Ligacoes avulsas"));
      else nodes.push(h("div", { class: "camp-divider" }, "Ligacoes avulsas"));
      nodes.push(...singles.slice(0, 3).map((c) => campRow(c, true)));
    }
    if (!nodes.length) {
      nodes.push(emptyState(icon("megaphone", 28), "Nenhuma campanha ainda",
        "Monte uma campanha com lista, audio e janela de horario para disparar em lote.",
        h("a", { class: "btn primary sm", href: "#/campanhas", style: { marginTop: "4px" } }, "Criar campanha")));
    }
    campaignHost.replaceChildren(...nodes);
  }

  function paintRecent(list) {
    const rows = Array.isArray(list) ? list : [];
    const term = searchTerm.trim().toLowerCase();
    const filtered = term
      ? rows.filter((r) => {
          const c = r.contact || {};
          const cp = r.campaign || {};
          const label = (RESULT_META[r.result] || {}).label || r.result || "";
          return `${c.name || ""} ${c.phone || ""} ${cp.name || ""} ${label}`.toLowerCase().includes(term);
        })
      : rows;
    const sig = filtered.map((r) => r.id).join(",") + "|" + term;
    if (recentSig.value === sig) return;
    recentSig.value = sig;

    recentSub.textContent = term
      ? `${filtered.length} de ${rows.length} ligacoes`
      : "os ultimos resultados registrados";

    if (!filtered.length) {
      recentHost.replaceChildren(emptyState(icon("phone", 30),
        term ? "Nenhuma ligacao encontrada" : "Nenhuma ligacao registrada",
        term
          ? "Tente outro nome, telefone ou campanha."
          : "O resultado de cada chamada aparece aqui: quem atendeu, quem ouviu tudo e quem nao atendeu."));
      return;
    }
    recentHost.replaceChildren(h("div", { class: "table-wrap" },
      h("table", { class: "data recent-table" },
        h("thead", null,
          h("tr", null,
            h("th", null, "Resultado"),
            h("th", null, "Contato"),
            h("th", null, "Campanha"),
            h("th", { class: "right" }, "Quando"))),
        h("tbody", null, filtered.slice(0, 8).map((r, i) => {
          const contact = r.contact || {};
          const campaign = r.campaign || {};
          return h("tr", {
            class: "row-click",
            title: "Abrir a ligacao",
            onClick: () => openCallDetail(r.id),
          },
            h("td", null, resultPill(r.result)),
            h("td", null,
              h("div", { class: "recent-contact" },
                (() => {
                  const cls = `avatar sm tone-${["a", "b", "c", "d"][i % 4]}`;
                  if (!contact.photo) return h("span", { class: cls }, fmt.initials(contact.name, contact.phone));
                  const img = h("img", { src: contact.photo, alt: contact.name || contact.phone });
                  const box = h("span", { class: cls }, img);
                  img.addEventListener("error", () => {
                    img.remove();
                    box.textContent = fmt.initials(contact.name, contact.phone);
                  }, { once: true });
                  return box;
                })(),
                h("div", { class: "recent-id" },
                  h("b", null, contact.name || fmt.phone(contact.phone)),
                  h("span", { class: "mono" }, fmt.phone(contact.phone))))),
            h("td", { class: "dim" }, campaign.name || "—"),
            h("td", { class: "dim right nowrap" }, fmt.ago(r.ended_at)),
          );
        })),
      ),
    ));
  }

  // nome salvo no WhatsApp: ".", "..", "..." nao servem como nome
  function cleanName(value) {
    const text = String(value || "").trim();
    if (text.length < 2) return "";
    return /[0-9A-Za-zÀ-ÿ]/.test(text) ? text : "";
  }

  function contactTitle(contact) {
    return cleanName(contact.name) || fmt.phone(contact.phone) || "contato";
  }

  // avatar do contato: foto quando o WhatsApp entregou, iniciais como reserva
  function personAvatar(contact, extra) {
    const name = cleanName(contact.name);
    const phone = String(contact.phone || "");
    const label = name || fmt.phone(phone) || "contato";
    const cls = `live-avatar ${extra || ""}`.trim();
    if (contact.photo) {
      const img = h("img", { class: "live-photo", src: contact.photo, alt: label });
      const box = h("span", { class: cls }, img);
      img.addEventListener("error", () => {
        img.remove();
        box.textContent = fmt.initials(name, phone);
      }, { once: true });
      return box;
    }
    return h("span", { class: cls }, fmt.initials(name, phone));
  }

  function queueBadge(position, total) {
    if (!position) return null;
    const text = total && total > 1 ? `${position} de ${fmt.num(total)}` : `${position}º da fila`;
    return h("span", { class: "live-queue" }, text);
  }

  async function hangup(campaignId, jobId) {
    try {
      await post(`/app/campaigns/${campaignId}/hangup`, { job_id: jobId });
      toast("Pedido de desligar enviado.", { kind: "info" });
      await refresh();
    } catch (err) {
      toast(err.message || "Nao foi possivel desligar.", { kind: "bad" });
    }
  }

  const liveSig = { value: "" };

  function liveNextBlock(next, queued) {
    if (!next) {
      return h("div", { class: "live-next empty" },
        h("div", { class: "live-next-head" },
          h("span", { class: "live-next-label" }, "Proximo na fila"),
          h("span", { class: "live-queue" }, "fila vazia")),
        h("div", { class: "live-next-note" }, "Nenhum contato esperando nesta campanha."));
    }
    const contact = next.contact || {};
    const total = n(queued) + 1;
    return h("div", { class: "live-next" },
      h("div", { class: "live-next-head" },
        h("span", { class: "live-next-label" }, "Proximo a ser ligado"),
        queueBadge(next.position, total)),
      h("div", { class: "live-next-row" },
        personAvatar(contact, "sm plain"),
        h("div", { class: "live-next-id" },
          h("b", { class: "truncate" }, contactTitle(contact)),
          cleanName(contact.name)
            ? h("span", { class: "mono" }, fmt.phone(contact.phone) || "")
            : h("span", { class: "mono" }, "sem nome no WhatsApp")),
        h("a", { class: "live-next-go", href: "#/campanhas", title: "Ver a campanha" },
          h("span", { html: icon("arrow", 13) }))));
  }

  function paintLive(live) {
    const calls = Array.isArray(live && live.calls) ? live.calls : [];
    const next = (live && live.next) || null;
    const queued = n(live && live.queue ? live.queue.queued : 0);

    liveQueue.textContent = queued
      ? `${fmt.num(queued)} ${queued === 1 ? "na fila" : "na fila"}`
      : (calls.length ? "ultima da fila" : "fila parada");

    const sig = JSON.stringify({
      calls: calls.map((item) => [item.key, item.call && item.call.phase,
        item.call && item.call.contact && item.call.contact.photo ? 1 : 0]),
      next: next ? next.job_id : 0,
      queued: queued,
    });
    if (liveSig.value === sig) return;
    liveSig.value = sig;
    timers.clear();

    if (!calls.length && !next) {
      liveHost.replaceChildren(h("div", { class: "live-empty" },
        h("span", { html: icon("phone", 24) }),
        h("b", null, "Nenhuma chamada agora"),
        h("span", null, "Quando uma campanha estiver rodando, a chamada em curso aparece aqui com nome, numero e a proxima da fila."),
        h("a", { class: "btn ghost sm", href: "#/ligar", style: { marginTop: "4px" } }, "Fazer uma ligacao")));
      return;
    }

    const rows = calls.map((item) => {
      const c = item.call || {};
      const contact = c.contact || {};
      const ph = phaseOf(c.phase);
      const timer = h("span", { class: "mono live-timer" }, fmt.clock(item.base));
      timers.set(item.key, { el: timer, base: item.base, t0: item.t0 });
      const campaignId = c.campaign && typeof c.campaign === "object" ? c.campaign.id : c.campaign;
      const campaignName = c.campaign && typeof c.campaign === "object" ? c.campaign.name : "";
      const number = c.number && typeof c.number === "object" ? c.number : {};
      const numberText = [number.label, number.phone ? fmt.phone(number.phone) : ""]
        .filter(Boolean).join(" ");
      return h("div", { class: "live-card" },
        h("div", { class: "live-row" },
          personAvatar(contact, ""),
          h("div", { class: "live-main" },
            h("b", { class: "truncate", title: contactTitle(contact) }, contactTitle(contact)),
            h("span", { class: "live-phone mono" },
              cleanName(contact.name)
                ? (fmt.phone(contact.phone) || "sem numero")
                : "sem nome no WhatsApp"),
            h("div", { class: "live-tags" }, pill(ph.label, ph.kind), timer)),
          campaignId
            ? h("button", {
                class: "live-hang", title: "Desligar", "aria-label": "Desligar",
                onClick: () => hangup(campaignId, c.job_id),
              }, h("span", { html: icon("phone", 13) }))
            : null),
        h("div", { class: "live-meta" },
          h("span", { class: "truncate" }, campaignName || "ligacao avulsa"),
          numberText ? h("span", { class: "live-meta-num" }, h("i", { class: "lg-dot blue" }), numberText) : null));
    });

    const children = [...rows, liveNextBlock(next, queued)];
    liveHost.replaceChildren(...children);
  }

  // ------------------------------------------------------------ dados

  function normalizeLive(calls, fetchedAt) {
    const present = new Set();
    const out = calls.map((c) => {
      const key = String(c.job_id !== undefined && c.job_id !== null
        ? c.job_id
        : `${c.contact ? c.contact.phone : ""}-${c.phase}`);
      present.add(key);
      if (!seen.has(key)) seen.set(key, fetchedAt);
      let base = 0;
      if (/audio|play|ouv|listen/i.test(String(c.phase || "")) && n(c.position_ms) > 0) {
        base = n(c.position_ms);
      } else if (c.answered_at) {
        base = Math.max(0, fetchedAt - new Date(c.answered_at).getTime());
      } else {
        base = Math.max(0, fetchedAt - seen.get(key));
      }
      return { call: c, key, base, t0: fetchedAt };
    });
    for (const key of [...seen.keys()]) if (!present.has(key)) seen.delete(key);
    return out;
  }

  function etaText(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    const hh = Math.floor(s / 3600);
    const mm = Math.round((s % 3600) / 60);
    if (hh >= 1) return `~${hh}h ${String(mm).padStart(2, "0")}min`;
    return `~${mm || 1}min`;
  }

  const MIRROR_TONE = {
    listened: "ok", partial: "warn", answered: "info", talked: "info",
    no_answer: "warn", busy: "warn", not_on_whatsapp: "bad",
    hangup_panel: "idle", error: "bad",
  };

  function paintMirror(mirror) {
    if (!mirror) return;
    const number = mirror.number || {};
    const campaign = mirror.campaign;
    const counts = mirror.counts || {};
    const online = number.status === "open";

    phoneSignal.className = "phone-signal" + (online ? "" : " off");
    phoneSignal.replaceChildren(
      h("i", { class: "dot" + (online ? "" : " warn") }),
      online ? "WhatsApp conectado" : "WhatsApp " + (number.status || "offline"));
    phoneVer.textContent = number.version ? "v" + number.version : "—";

    if (!campaign) {
      phoneCampName.textContent = "nenhuma campanha";
      phoneCampState.textContent = "—";
      phoneCampState.className = "phone-camp-state";
    } else {
      phoneCampName.textContent = campaign.name || "campanha";
      const st = CAMPAIGN_STATUS[campaign.status] || { label: campaign.status || "—", kind: "idle" };
      phoneCampState.textContent = st.label;
      phoneCampState.className = `phone-camp-state ${st.kind}`;
    }

    const total = n(counts.total);
    const done = n(counts.done);
    const queued = n(counts.queued);
    phoneDone.textContent = fmt.num(done);
    phoneTotal.textContent = `de ${fmt.num(total)}`;
    phonePct.textContent = `${n(mirror.progress)}%`;
    phoneBarFill.style.width = `${Math.min(100, n(mirror.progress))}%`;
    phoneAnswered.textContent = fmt.num(counts.answered);
    phoneListened.textContent = fmt.num(counts.listened);
    phoneQueued.textContent = fmt.num(queued);

    const cur = mirror.current;
    const burstInfo = mirror.burst || {};
    const burstLeft = n(burstInfo.left_seconds);
    if (cur) {
      const contact = cur.contact || {};
      const label = cleanName(contact.name) || fmt.phone(contact.phone) || "contato";
      const timer = h("span", { class: "phone-timer" }, "00:00");
      const startedAt = cur.started_at ? new Date(cur.started_at).getTime() : null;
      const t0 = Date.now();
      const base = startedAt && !isNaN(startedAt) ? Math.max(0, t0 - startedAt) : 0;
      timers.set("mirror", { el: timer, base, t0 });
      phoneCallHost.replaceChildren(
        h("div", { class: "phone-call" },
          personAvatar(contact, "phone-avatar"),
          h("div", { class: "phone-call-id" },
            h("b", { class: "truncate" }, label),
            h("span", null, cur.answered ? "tocando o audio" : "chamando")),
          timer));
    } else if (campaign && campaign.status === "running" && burstLeft > 0) {
      timers.delete("mirror");
      phoneCallHost.replaceChildren(h("div", { class: "phone-idle burst" },
        `pausa de ritmo · ${Math.floor(burstLeft / 60)}:${String(Math.round(burstLeft % 60)).padStart(2, "0")}`));
    } else if (campaign && campaign.status === "running") {
      timers.delete("mirror");
      phoneCallHost.replaceChildren(h("div", { class: "phone-idle" }, "aguardando o proximo contato"));
    } else {
      timers.delete("mirror");
      const next = mirror.next;
      phoneCallHost.replaceChildren(h("div", { class: "phone-idle" },
        next ? `proximo: ${cleanName(next.name) || fmt.phone(next.phone)}` : "sem fila"));
    }

    const cycle = n(mirror.cycle_seconds) || (n(mirror.interval_seconds) + n(mirror.avg_seconds));
    const running = !!(campaign && campaign.status === "running");
    const hundredLeft = mirror.to_hundred != null
      ? Math.max(0, n(mirror.to_hundred))
      : Math.max(0, 100 - done);
    const pace = cycle > 0 ? Math.round(3600 / cycle) : 0;
    const etaRow = (label, value) => h("div", { class: "phone-eta-row" + (running ? "" : " idle") },
      h("span", null, label),
      h("b", null, value));
    phoneEta.replaceChildren(...[
      etaRow("100 primeiros", hundredLeft <= 0 ? "concluído" : etaText(hundredLeft * cycle)),
      etaRow("campanha toda", queued > 0 ? etaText(queued * cycle) : "concluída"),
      pace
        ? h("small", { class: "phone-pace" },
            `${fmt.num(queued)} na fila${running ? "" : " · parada"} · ~${fmt.num(pace)} ligações/h` +
            (n(burstInfo.size) ? ` · ${fmt.num(burstInfo.size)} por bloco` : ""))
        : null,
    ].filter(Boolean));

    const recent = Array.isArray(mirror.recent) ? mirror.recent : [];
    phoneFeed.replaceChildren(...(recent.length
      ? recent.slice(0, 3).map((r) => h("div", { class: "phone-feed-row" },
          h("i", { class: `dot ${MIRROR_TONE[r.result] || "idle"}` }),
          h("span", { class: "truncate" }, r.label || r.result || "—"),
          h("em", { class: "truncate" }, cleanName(r.name) || fmt.phone(r.phone) || "")))
      : [h("div", { class: "phone-feed-row" },
          h("i", { class: "dot" }),
          h("span", null, "sem ligacoes ainda"))]));

    phoneFoot.textContent = `${number.phone ? fmt.phone(number.phone) : "numero"} · sinal ${fmt.ago(number.last_seen)}`;
  }

  async function refresh() {
    const summary = await get("/app/dashboard/summary", { range: period });
    const live = await get("/app/dashboard/live").catch(() => ({ calls: [] }));
    const autores = await get("/app/dashboard/mirror").catch(() => null);
    const autoreply = await get("/app/autoreply").catch(() => null);
    if (!alive) return;
    cache = { recent: summary.recent || [], summary };
    const label = summary.range_label || "hoje";
    dashSub.textContent = label === "hoje"
      ? "Aqui esta o resumo das suas ligacoes de hoje."
      : `Aqui esta o resumo das suas ligacoes de ${label}.`;
    const now = Date.now();
    paintHero(summary);
    paintNotice(summary);
    paintCards(summary);
    paintChart(summary);
    paintActivity(summary);
    paintScore(summary);
    paintReplyCard(autoreply);
    paintMirror(autores);
    paintCampaigns(summary.campaigns);
    paintRecent(cache.recent);
    paintLive({
      calls: normalizeLive(Array.isArray(live.calls) ? live.calls : [], now),
      next: live.next || null,
      queue: live.queue || {},
    });
  }

  const tickHandle = setInterval(() => {
    if (!alive) return;
    const now = Date.now();
    for (const item of timers.values()) {
      item.el.textContent = fmt.clock(item.base + (now - item.t0));
    }
  }, 1000);

  try {
    await refresh();
  } catch (err) {
    if (alive) {
      mount(view, emptyState(icon("chart", 34), "Nao foi possivel carregar a visao geral",
        err.message || "Tente novamente em alguns segundos.",
        h("button", { class: "btn ghost sm", onClick: () => render(view, ctx) }, "Recarregar")));
    }
    clearInterval(tickHandle);
    return () => {};
  }

  stopPoll = poll(async () => { if (alive) await refresh(); }, 4000);

  return () => {
    alive = false;
    if (stopPoll) stopPoll();
    clearInterval(tickHandle);
  };
}
