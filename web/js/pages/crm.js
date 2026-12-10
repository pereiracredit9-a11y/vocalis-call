/* CRM — contatos por ultimo resultado, busca e detalhe do contato. */

import { get, h, mount, fmt, pill, avatar, emptyState, modal, debounce, resultPill, icon } from "../core.js";

const TONES = ["a", "b", "c", "d"];

const FILTERS = [
  { key: "all", label: "Todos" },
  { key: "listened", label: "Ouviu tudo" },
  { key: "no_answer", label: "Nao atendeu" },
  { key: "busy", label: "Ocupado" },
  { key: "talked", label: "Conversou" },
];

function tone(id) { return TONES[Number(id || 0) % TONES.length]; }

function varsLine(vars) {
  const entries = Object.entries(vars || {});
  if (!entries.length) return "—";
  return entries.slice(0, 2).map(([k, v]) => `${k}: ${v}`).join(" · ") + (entries.length > 2 ? " · ..." : "");
}

export async function render(view, ctx) {
  const state = { filter: "all", q: "", counters: {}, contacts: [], seq: 0 };

  // ---------------------------------------------------------------- contadores
  const counterRow = h("div", { style: { display: "flex", gap: "12px", flexWrap: "wrap" } });

  function paintCounters() {
    mount(counterRow, FILTERS.map((f) => {
      const active = state.filter === f.key;
      const value = Number(state.counters[f.key] || 0);
      return h("div", {
        class: "card",
        style: {
          padding: "14px 16px",
          flex: "1 1 140px",
          cursor: "pointer",
          borderColor: active ? "rgba(59,130,246,.4)" : "",
          background: active ? "linear-gradient(180deg, rgba(59,130,246,.07), transparent 60%), var(--surface)" : "",
        },
        onClick: () => setFilter(f.key),
      },
        h("div", { class: "kpi-label" }, f.label),
        h("div", { class: "kpi-value", style: { fontSize: "24px" } }, fmt.num(value)),
      );
    }));
  }

  // ---------------------------------------------------------------- tabs
  const tabButtons = FILTERS.map((f) => h("button", {
    class: state.filter === f.key ? "on" : "",
    onClick: () => setFilter(f.key),
  }, f.label, h("span", { class: "badge-count", style: { marginLeft: "8px" } }, fmt.num(state.counters[f.key] || 0))));

  function paintTabs() {
    tabButtons.forEach((btn, i) => {
      btn.classList.toggle("on", FILTERS[i].key === state.filter);
      const badge = btn.querySelector(".badge-count");
      if (badge) badge.textContent = fmt.num(state.counters[FILTERS[i].key] || 0);
    });
  }

  const tabsEl = h("div", { class: "tabs" }, tabButtons);

  // ---------------------------------------------------------------- tabela
  const tbody = h("tbody");
  const listSub = h("div", { class: "sub" }, "carregando...");
  const tableCard = h("div", { class: "card" },
    h("div", { class: "card-head" },
      h("div", null, h("h3", null, "Contatos"), listSub),
    ),
    h("div", { class: "table-wrap" },
      h("table", { class: "data" },
        h("thead", null,
          h("tr", null,
            h("th", null, "Contato"),
            h("th", null, "Ultimo resultado"),
            h("th", null, "Quando"),
            h("th", null, "Tags"),
            h("th", null, "Variaveis"),
          )),
        tbody,
      ),
    ),
  );

  function skeletonRows(count = 6) {
    mount(tbody, Array.from({ length: count }, () => h("tr", null,
      h("td", null, h("div", { class: "row" },
        h("div", { class: "skel", style: { width: "34px", height: "34px", borderRadius: "11px" } }),
        h("div", { style: { display: "grid", gap: "6px", flex: "1" } },
          h("div", { class: "skel", style: { height: "11px", width: "42%" } }),
          h("div", { class: "skel", style: { height: "9px", width: "28%" } })))),
      h("td", null, h("div", { class: "skel", style: { height: "14px", width: "86px" } })),
      h("td", null, h("div", { class: "skel", style: { height: "11px", width: "48px" } })),
      h("td", null, h("div", { class: "skel", style: { height: "11px", width: "64px" } })),
      h("td", null, h("div", { class: "skel", style: { height: "11px", width: "90px" } })),
    )));
  }

  function paintTable() {
    listSub.textContent = state.q
      ? `${state.contacts.length} resultado(s) para "${state.q}"`
      : `${state.contacts.length} contato(s) nesta visao`;

    if (!state.contacts.length) {
      mount(tbody, h("tr", null,
        h("td", { colspan: "5" },
          emptyState(
            icon("users"),
            state.q ? "Nenhum contato encontrado" : "Nada por aqui ainda",
            state.q
              ? "Tente outro nome ou telefone."
              : "Assim que as campanhas ligarem, cada contato aparece aqui com o ultimo resultado.",
          ))));
      return;
    }

    mount(tbody, state.contacts.map((c) => h("tr", {
      class: "clickable",
      onClick: () => openContact(c),
    },
      h("td", null,
        h("div", { class: "row", style: { gap: "11px" } },
          avatar(c.name, c.phone, tone(c.id)),
          h("div", { style: { minWidth: 0 } },
            h("div", { class: "truncate", style: { fontWeight: 600 } }, c.name || "Sem nome"),
            h("div", { class: "mono dim truncate" }, fmt.phone(c.phone))))),
      h("td", null, c.last_result ? resultPill(c.last_result) : h("span", { class: "dim" }, "Sem ligacao")),
      h("td", { class: "dim nowrap" }, c.last_called ? fmt.ago(c.last_called) : "—"),
      h("td", null, tagsCell(c.tags)),
      h("td", { class: "dim", style: { maxWidth: "220px" } },
        h("div", { class: "truncate", title: varsLine(c.vars) }, varsLine(c.vars))),
    )));
  }

  function tagsCell(tags) {
    const list = tags || [];
    if (!list.length) return h("span", { class: "dim" }, "—");
    const shown = list.slice(0, 2).map((t) => pill(t, "idle", false));
    if (list.length > 2) shown.push(h("span", { class: "dim", style: { fontSize: "11.5px" } }, `+${list.length - 2}`));
    return h("div", { class: "row wrap", style: { gap: "5px" } }, shown);
  }

  // ---------------------------------------------------------------- detalhe
  function openContact(c) {
    const vars = Object.entries(c.vars || {});
    modal({
      title: c.name || "Contato sem nome",
      sub: `${fmt.phone(c.phone)}${c.list_id ? ` · lista #${c.list_id}` : " · sem lista"}`,
      body: h("div", { class: "stack" },
        h("div", { class: "row", style: { gap: "12px" } },
          avatar(c.name, c.phone, tone(c.id), "lg"),
          h("div", { style: { minWidth: 0 } },
            h("div", { style: { fontWeight: 640, fontSize: "15px" } }, c.name || "Sem nome"),
            h("div", { class: "mono dim" }, fmt.phone(c.phone))),
          h("div", { class: "spacer" }),
          c.last_result ? resultPill(c.last_result) : pill("Sem ligacao", "idle", false),
        ),
        h("dl", { class: "kv" },
          h("dt", null, "Telefone"),
          h("dd", { class: "mono" }, fmt.phone(c.phone)),
          h("dt", null, "Ultimo resultado"),
          h("dd", null, c.last_result ? resultPill(c.last_result) : "—"),
          h("dt", null, "Ultima ligacao"),
          h("dd", null, c.last_called ? fmt.datetime(c.last_called) : "—"),
          h("dt", null, "Lista"),
          h("dd", null, c.list_id ? `#${c.list_id}` : "Sem lista"),
          h("dt", null, "Tags"),
          h("dd", null, (c.tags && c.tags.length)
            ? h("div", { class: "row wrap", style: { gap: "5px" } },
              c.tags.map((t) => pill(t, "idle", false)))
            : "—"),
        ),
        h("div", { class: "hr" }),
        h("div", { class: "row between" },
          h("h3", { style: { margin: 0, fontSize: "13px" } }, "Variaveis do contato"),
          h("span", { class: "dim", style: { fontSize: "11.5px" } }, `${vars.length}`),
        ),
        vars.length
          ? h("dl", { class: "kv" },
            vars.flatMap(([k, v]) => [
              h("dt", null, k),
              h("dd", null, typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)),
            ]))
          : h("p", { class: "dim", style: { margin: 0, fontSize: "12.5px" } },
            "Este contato nao tem variaveis cadastradas."),
        h("p", { class: "dim", style: { margin: 0, fontSize: "11.5px" } },
          "O historico de cada discagem fica na campanha em que o contato foi chamado."),
      ),
      actions: [{ label: "Fechar", kind: "ghost" }],
    });
  }

  // ---------------------------------------------------------------- busca
  const debouncedSearch = debounce((value) => {
    state.q = value.trim();
    load();
  }, 320);

  const searchInput = h("input", {
    class: "input",
    type: "search",
    placeholder: "Buscar nome ou telefone",
    style: { minWidth: "240px" },
    onInput: (e) => debouncedSearch(e.target.value),
  });

  // ---------------------------------------------------------------- montagem
  mount(view,
    h("div", { class: "page-head" },
      h("div", null,
        h("h2", null, "CRM"),
        h("p", null, "Cada contato com o ultimo resultado da ligacao, tags e variaveis usadas nas mensagens."),
      ),
      h("div", { class: "actions" }, searchInput),
    ),
    h("div", { class: "stack" },
      counterRow,
      tabsEl,
      tableCard,
    ),
  );

  // ---------------------------------------------------------------- dados
  function setFilter(key) {
    if (state.filter === key) return;
    state.filter = key;
    paintTabs();
    paintCounters();
    load();
  }

  async function load() {
    const my = ++state.seq;
    skeletonRows();
    try {
      const res = await get("/app/crm", { filter: state.filter, q: state.q });
      if (my !== state.seq) return;
      state.counters = res.counters || {};
      state.contacts = res.contacts || [];
      paintCounters();
      paintTabs();
      paintTable();
    } catch (err) {
      if (my !== state.seq) return;
      listSub.textContent = "";
      mount(tbody, h("tr", null,
        h("td", { colspan: "5" },
          emptyState(icon("users"), "Nao foi possivel carregar", err.message || String(err)))));
    }
  }

  paintCounters();
  load();

  return () => { state.seq++; };
}
