/* Vocalis Call — nucleo do cliente: API, router, componentes e formatadores.
   Sem dependencias. Todas as paginas importam daqui. */

// ---------------------------------------------------------------- estado
export const state = {
  user: null,
  account: null,
  route: "",
  live: false,
};

// ---------------------------------------------------------------- api
const TOKEN_KEY = "ligon.token";

export function getToken() { return localStorage.getItem(TOKEN_KEY) || ""; }
export function setToken(t) { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); }

export async function api(path, { method = "GET", body, form, raw = false, query } = {}) {
  let url = path.startsWith("/api") ? path : `/api${path}`;
  if (query) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ""));
    if ([...qs].length) url += (url.includes("?") ? "&" : "?") + qs;
  }
  const headers = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body); }

  const res = await fetch(url, { method, headers, body: payload });
  if (res.status === 401) {
    setToken("");
    if (!location.hash.includes("login")) { location.hash = "#/login"; }
    throw new Error("Sessao expirada");
  }
  if (raw) return res;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.code = data && data.code;
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const get = (p, q) => api(p, { query: q });
export const post = (p, b) => api(p, { method: "POST", body: b });
export const patch = (p, b) => api(p, { method: "PATCH", body: b });
export const del = (p) => api(p, { method: "DELETE" });

// ---------------------------------------------------------------- hyperscript
export function h(tag, attrs = null, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "html") el.innerHTML = v;
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Cria um HTML a partir de string (sem innerHTML em dados do usuario). */
export function frag(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function mount(target, ...children) {
  target.replaceChildren();
  append(target, children);
  return target;
}

// ---------------------------------------------------------------- select
// O <select> nativo abre uma lista desenhada pelo sistema (quadrada e clara).
// Aqui o select original continua sendo a fonte de verdade (value + change),
// mas quem aparece na tela e um botao com lista propria, arredondada e escura.
const SEL_SKIP = "sel-native";
const SEL_PROTO = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
const selInstances = new WeakSet();
let selPopOpen = null;

const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 6"/></svg>';

export function enhanceSelects(root = document) {
  const scope = root.querySelectorAll ? root : document;
  if (scope.matches && scope.matches(`select:not(.${SEL_SKIP})`)) buildSelect(scope);
  scope.querySelectorAll?.(`select:not(.${SEL_SKIP})`).forEach(buildSelect);
}

function closeSelPop() {
  if (!selPopOpen) return;
  const { pop, btn } = selPopOpen;
  pop.remove();
  btn.classList.remove("open");
  selPopOpen = null;
}

function buildSelect(sel) {
  if (selInstances.has(sel)) return;
  selInstances.add(sel);
  sel.classList.add(SEL_SKIP);

  const label = h("span", { class: "sel-label" });
  const btn = h("button", {
    class: "sel-btn", type: "button", "aria-haspopup": "listbox", "aria-expanded": "false",
  }, label, h("span", { class: "sel-arrow", html: CHEVRON }));
  const wrap = h("span", { class: "sel" }, btn);
  sel.after(wrap);

  const options = () => [...sel.options];

  function sync() {
    const opt = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
    const text = opt ? String(opt.textContent || "").trim() : "";
    label.textContent = text || "Selecione";
    btn.classList.toggle("placeholder", !opt || text === "");
    btn.disabled = !!sel.disabled;
    if (selPopOpen && selPopOpen.btn === btn) renderList();
  }

  function renderList() {
    const pop = selPopOpen?.pop;
    if (!pop) return;
    pop.replaceChildren(...options().map((opt, i) => h("div", {
      class: `sel-opt ${i === sel.selectedIndex ? "on" : ""} ${opt.disabled ? "disabled" : ""}`,
      role: "option",
      "aria-selected": i === sel.selectedIndex ? "true" : "false",
      onClick: () => choose(i),
    },
      h("span", null, String(opt.textContent || "").trim()),
      i === sel.selectedIndex ? h("span", { class: "sel-check", html: CHECK }) : null,
    )));
  }

  function place() {
    const pop = selPopOpen?.pop;
    if (!pop) return;
    const r = btn.getBoundingClientRect();
    const gap = 6;
    const width = Math.min(Math.max(r.width, 180), Math.min(420, window.innerWidth - 24));
    pop.style.width = `${Math.round(width)}px`;
    pop.style.left = `${Math.round(Math.min(r.left, window.innerWidth - width - 12))}px`;
    const hgt = pop.offsetHeight || 0;
    const below = r.bottom + gap + hgt <= window.innerHeight - 12;
    pop.style.top = below
      ? `${Math.round(r.bottom + gap)}px`
      : `${Math.round(Math.max(12, r.top - gap - hgt))}px`;
  }

  function open() {
    if (btn.disabled) return;
    closeSelPop();
    const pop = h("div", { class: "sel-pop", role: "listbox" });
    document.body.append(pop);
    selPopOpen = { pop, btn, sel };
    btn.classList.add("open");
    btn.setAttribute("aria-expanded", "true");
    renderList();
    place();
  }

  function choose(index) {
    if (index < 0 || index >= sel.options.length) return;
    sel.selectedIndex = index;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    sync();
    closeSelPop();
    btn.focus();
  }

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (selPopOpen && selPopOpen.btn === btn) closeSelPop();
    else open();
  });
  btn.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selPopOpen?.btn === btn) { closeSelPop(); e.stopPropagation(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (selPopOpen?.btn !== btn) { open(); return; }
      const dir = e.key === "ArrowDown" ? 1 : -1;
      choose(Math.max(0, Math.min(sel.options.length - 1, sel.selectedIndex + dir)));
    }
  });

  // value/innerHTML mexidos por fora (async, valores dinamicos) mantem o rotulo
  Object.defineProperty(sel, "value", {
    configurable: true,
    get() { return SEL_PROTO.get.call(sel); },
    set(v) { SEL_PROTO.set.call(sel, v); sync(); },
  });
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });

  sync();
}

document.addEventListener("pointerdown", (e) => {
  if (!selPopOpen) return;
  const { pop, btn } = selPopOpen;
  if (pop.contains(e.target) || btn.contains(e.target)) return;
  closeSelPop();
}, true);
window.addEventListener("scroll", () => { if (selPopOpen) place0(); }, true);
window.addEventListener("resize", () => { closeSelPop(); });
window.addEventListener("hashchange", () => { closeSelPop(); });

function place0() {
  const pop = selPopOpen?.pop;
  if (!pop) return;
  const btn = selPopOpen.btn;
  const r = btn.getBoundingClientRect();
  if (!document.body.contains(btn)) { closeSelPop(); return; }
  pop.style.top = `${Math.round(r.bottom + 6)}px`;
}

export function watchSelects() {
  enhanceSelects(document);
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const node of m.addedNodes) {
        if (node.nodeType === 1) enhanceSelects(node);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}

if (document.body) watchSelects();
else document.addEventListener("DOMContentLoaded", watchSelects);

// ---------------------------------------------------------------- formatadores
export const fmt = {
  num: (n, d = 0) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: d }).format(Number(n || 0)),
  money: (n) => (Number(n || 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
  pct: (n, d = 0) => `${Number(n || 0).toFixed(d)}%`,
  dur(ms) {
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
  },
  clock(ms) {
    const s = Math.max(0, Math.floor((ms || 0) / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  },
  date(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (isNaN(d)) return "—";
    return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
  },
  time(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    return isNaN(d) ? "—" : d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  },
  datetime(iso) { return iso ? `${fmt.date(iso)} ${fmt.time(iso)}` : "—"; },
  phone(p) {
    const d = String(p || "").replace(/\D/g, "");
    if (d.length === 13) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 9)}-${d.slice(9)}`;
    if (d.length === 12) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ${d.slice(4, 8)}-${d.slice(8)}`;
    return d || "—";
  },
  ago(iso) {
    if (!iso) return "—";
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return "agora";
    if (diff < 3600) return `${Math.floor(diff / 60)} min`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} h`;
    return `${Math.floor(diff / 86400)} d`;
  },
  initials(name, phone) {
    const p = String(name || "").trim().split(/\s+/);
    if (p[0]) return (p[0][0] + (p[1] ? p[1][0] : "")).toUpperCase();
    return String(phone || "?").slice(-2);
  },
};

export function copy(text) {
  navigator.clipboard?.writeText(String(text));
  toast("Copiado", { kind: "ok" });
}

// ---------------------------------------------------------------- toast
const ICONS = {
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m20 6-11 11-5-5"/></svg>',
  bad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="m15 9-6 6m0-6 6 6"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
};

export function toast(message, { kind = "info", title = "" } = {}) {
  const host = document.getElementById("toasts");
  if (!host) return;
  const t = h("div", { class: `toast ${kind}` },
    h("span", { html: ICONS[kind] || ICONS.info }),
    h("div", null, title ? h("b", null, title) : null, h("span", null, message)),
  );
  host.append(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 240); }, 4200);
}

// ---------------------------------------------------------------- modal
export function modal({ title, sub = "", body, actions = [], wide = false, onClose }) {
  const host = document.getElementById("modals");
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener("hashchange", onHash);
    backdrop.remove();
    if (onClose) onClose();
  }
  function onHash() { close(); }
  window.addEventListener("hashchange", onHash);
  const foot = actions.length ? h("div", { class: "modal-foot" }, actions.map(a =>
    h("button", { class: `btn ${a.kind || "ghost"}`, onClick: async (e) => {
      if (a.onClick) { const r = await a.onClick(e, close); if (r === false) return; }
      if (a.keepOpen !== true) close();
    } }, a.label))) : null;
  const backdrop = h("div", { class: "modal-backdrop", onClick: (e) => { if (e.target === backdrop) close(); } },
    h("div", { class: `modal ${wide ? "wide" : ""}` },
      h("div", { class: "modal-head" },
        h("div", null, h("h3", null, title), sub ? h("div", { class: "sub" }, sub) : null),
        h("div", { class: "spacer" }),
        h("button", { class: "btn ghost icon", onClick: close, "aria-label": "Fechar" },
          h("span", { html: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 6 12 12M18 6 6 18"/></svg>' })),
      ),
      h("div", { class: "modal-body" }, body),
      foot,
    ));
  host.append(backdrop);
  return { close };
}

// ---------------------------------------------------------------- componentes
export function pill(text, kind = "idle", dot = true) {
  return h("span", { class: `pill ${kind}` }, dot ? h("i", { class: "dot" }) : null, text);
}

export function avatar(name, phone, tone = "a", size = "") {
  return h("div", { class: `avatar ${size} tone-${tone}` }, fmt.initials(name, phone));
}

export function kpi({ label, value, foot, trend, spark }) {
  return h("div", { class: "card kpi" },
    h("div", { class: "kpi-label" }, label),
    h("div", { class: "kpi-value" }, value),
    foot ? h("div", { class: "kpi-foot" }, foot) : null,
    trend ? h("div", { class: `trend ${trend.dir || "flat"}`, html: trend.dir === "up" ? "&#9650;" : trend.dir === "down" ? "&#9660;" : "&#8212;" }, " ", trend.text) : null,
    spark ? h("div", { class: "kpi-spark", html: sparkline(spark, 92, 34) }) : null,
  );
}

export function emptyState(icon, title, text, action) {
  return h("div", { class: "empty" },
    h("span", { html: icon || '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 6h16M4 12h16M4 18h10"/></svg>' }),
    h("h4", null, title),
    text ? h("p", null, text) : null,
    action || null,
  );
}

export const RESULT_META = {
  listened: { label: "Ouviu tudo", kind: "ok" },
  partial: { label: "Desligou no meio", kind: "warn" },
  answered: { label: "Atendeu", kind: "info" },
  no_answer: { label: "Nao atendeu", kind: "idle" },
  busy: { label: "Recusou / ocupado", kind: "bad" },
  not_on_whatsapp: { label: "Sem WhatsApp", kind: "bad" },
  talked: { label: "Conversou ao vivo", kind: "info" },
  hangup_panel: { label: "Desligada no painel", kind: "warn" },
  error: { label: "Erro", kind: "bad" },
};

export function resultPill(result) {
  const m = RESULT_META[result] || { label: result || "Pendente", kind: "idle" };
  return pill(m.label, m.kind);
}

export function bar(value, { max = 100, cls = "" } = {}) {
  const pct = max ? Math.min(100, (value / max) * 100) : 0;
  return h("div", { class: `bar ${cls}` }, h("i", { style: { width: `${pct}%` } }));
}

export function sparkline(series, w = 120, hgt = 36) {
  const data = series && series.length ? series : [0, 0];
  const max = Math.max(1, ...data);
  const step = w / Math.max(1, data.length - 1);
  const pts = data.map((v, i) => [i * step, hgt - (v / max) * (hgt - 4) - 2]);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return `<svg width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}"><path d="${d}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" opacity=".85"/></svg>`;
}

export function areaChart(series, labels = [], { h: hgt = 170 } = {}) {
  const data = series && series.length ? series : [0];
  const w = 640;
  const padT = 12, padB = 26;
  const top = Math.max(1, ...data) * 1.12;
  const step = w / Math.max(1, data.length - 1);
  const py = (v) => hgt - padB - (v / top) * (hgt - padT - padB);
  const pts = data.map((v, i) => [i * step, py(v)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${line} L${w} ${hgt - padB} L0 ${hgt - padB} Z`;
  const ticks = [0, 0.5, 1].map((f) => {
    const y = py(top * f);
    return `<line class="grid-line" x1="0" x2="${w}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
  }).join("");
  const xl = labels.length === data.length
    ? labels.map((l, i) => `<text x="${(i * step).toFixed(1)}" y="${hgt - 7}" fill="#6f7a8d" font-size="10" text-anchor="${i === 0 ? "start" : i === data.length - 1 ? "end" : "middle"}">${l}</text>`).join("")
    : "";
  return `<svg class="chart" viewBox="0 0 ${w} ${hgt}" preserveAspectRatio="none" style="height:${hgt}px">
    <defs><linearGradient id="grad-accent" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="rgba(59,130,246,.35)"/><stop offset="100%" stop-color="rgba(59,130,246,0)"/>
    </linearGradient></defs>
    ${ticks}<path class="area" d="${area}"/><path class="line" d="${line}"/>
    ${pts.map(([x, y]) => `<circle class="dotp" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.2"/>`).join("")}
    ${xl}
  </svg>`;
}

export function icon(name, size = 17) {
  const paths = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    phone: '<path d="M5 3h3l1.6 4.4-2 1.3a13 13 0 0 0 6.7 6.7l1.3-2L20 15v3a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2Z"/>',
    megaphone: '<path d="M3 11v2a1 1 0 0 0 1 1h2l4 4V6L6 10H4a1 1 0 0 0-1 1Z"/><path d="M15 8.5a4 4 0 0 1 0 7M18 6a8 8 0 0 1 0 12"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M17 5.5a3 3 0 0 1 0 5.8M18 20a5.5 5.5 0 0 0-3-4.9"/>',
    waveform: '<path d="M3 12h2l1.5-5 2 10 2-14 2 18 2-13 1.5 6H21"/>',
    chart: '<path d="M4 20V9M10 20V4M16 20v-7M22 20H2"/>',
    inbox: '<path d="M3 12h4l2 3h6l2-3h4"/><path d="M4 12 6 4h12l2 8v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/>',
    message: '<path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z"/><path d="M9 11h6M9 14.5h4"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 13.7H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 7L4.5 7a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 20.9 10H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
    book: '<path d="M4 5a2 2 0 0 1 2-2h6v16H6a2 2 0 0 0-2 2Z"/><path d="M20 5a2 2 0 0 0-2-2h-6v16h6a2 2 0 0 1 2 2Z"/>',
    plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0Zm6 9v5"/>',
    play: '<path d="M8 5.5v13l11-6.5Z"/>',
    pause: '<path d="M8 5h3v14H8zM13 5h3v14h-3z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>',
    bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/>',
    check: '<path d="m20 6-11 11-5-5"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 20h2M20 14h-.01"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    arrow: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    download2: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths[name] || paths.grid}</svg>`;
}

// ---------------------------------------------------------------- router
const pages = new Map();
export const router = {
  register(path, loader, meta = {}) { pages.set(path, { loader, meta }); },
  async go(path) {
    if (location.hash.slice(1) === path) return this.render();
    location.hash = path;
  },
  async render() {
    const path = (location.hash.slice(1) || "/dashboard").split("?")[0];
    const page = pages.get(path) || pages.get("/dashboard");
    state.route = path;
    document.querySelectorAll(".nav-item[data-route]").forEach((el) => el.classList.toggle("active", el.dataset.route === path));
    const view = document.getElementById("view");
    if (!page) { view.textContent = "Pagina nao encontrada"; return; }
    try {
      if (state._cleanup) { try { state._cleanup(); } catch {} state._cleanup = null; }
      const mod = await page.loader();
      const out = await (mod.render || mod.default)(view, { path });
      if (typeof out === "function") state._cleanup = out;
    } catch (err) {
      console.error(err);
      mount(view, emptyState(null, "Nao foi possivel carregar", err.message || String(err)));
    }
  },
  start() {
    window.addEventListener("hashchange", () => this.render());
    if (!location.hash) location.hash = "#/dashboard";
    this.render();
  },
};

// polling simples: devolve parar
export function poll(fn, ms = 4000) {
  let stop = false;
  const tick = async () => {
    if (stop) return;
    try { await fn(); } catch (e) { console.warn("poll", e); }
    if (!stop) setTimeout(tick, ms);
  };
  tick();
  return () => { stop = true; };
}

export function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
