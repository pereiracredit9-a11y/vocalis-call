/* Vocalis Call - pagina "Avulsos": ligacoes de um contato so.
   Nao sao campanhas: cada linha e uma discagem unica, com o resultado do dia. */

import { api, get, post, h, mount, fmt, toast, pill, icon, emptyState, getToken } from "../core.js";

const STATUS = {
  draft: { label: "Na fila", kind: "idle" },
  running: { label: "Ligando", kind: "ok" },
  paused: { label: "Pausada", kind: "warn" },
  done: { label: "Concluida", kind: "info" },
};

const statusPill = (status) => {
  const meta = STATUS[status] || { label: status || "-", kind: "idle" };
  return pill(meta.label, meta.kind);
};

function when(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export async function render(view) {
  let items = [];
  const listEl = h("div", { class: "grid c2" });

  const head = h("div", { class: "page-head" },
    h("div", null,
      h("h2", null, "Avulsos"),
      h("p", null, "Ligacoes de um contato so. Ficam aqui, separadas das campanhas, com o resultado de cada uma.")),
    h("div", { class: "actions" },
      h("button", { class: "btn primary", onClick: () => { location.hash = "#/ligar"; } },
        h("span", { html: icon("phone", 15) }), "Ligar para um contato")));

  mount(view, h("div", { class: "stack" },
    head,
    h("div", { class: "card", style: { padding: "12px 16px", background: "var(--surface-2)" } },
      h("div", { class: "row wrap", style: { gap: "8px", alignItems: "center", fontSize: "12.5px", color: "var(--text-3)" } },
        h("span", { html: icon("info", 14) }),
        h("span", null, "Avulso e a discagem de um unico contato. Para falar com uma lista inteira, use Campanhas."))),
    listEl));

  async function load() {
    try {
      const data = await get("/app/campaigns", { tipo: "avulsas" });
      items = Array.isArray(data.campaigns) ? data.campaigns : [];
    } catch (err) {
      items = [];
      toast(err.message || "Falha ao carregar avulsos", { kind: "bad" });
    }
    paint();
  }

  async function start(item) {
    try {
      await post(`/app/campaigns/${item.id}/start`);
      toast("Ligacao devolvida para a fila", { kind: "ok" });
      await load();
    } catch (err) {
      toast(err.message || "Nao foi possivel iniciar", { kind: "bad" });
    }
  }

  async function remove(item) {
    try {
      await api(`/app/campaigns/${item.id}`, { method: "DELETE" });
      toast("Avulso apagado", { kind: "ok" });
      await load();
    } catch (err) {
      toast(err.message || "Nao foi possivel apagar", { kind: "bad" });
    }
  }

  function askRemove(item) {
    if (!window.confirm(`Apagar "${item.name}"? O historico de ligacoes ja feitas continua nos relatorios.`)) return;
    remove(item);
  }

  function avulsaAvatar(item) {
    const contact = item.contact || {};
    const name = String(contact.name || "").trim();
    const label = name || fmt.phone(contact.phone) || "contato";
    const box = h("div", { class: "avatar tone-b", style: { width: "38px", height: "38px", borderRadius: "12px" } },
      fmt.initials(name, contact.phone));
    if (contact.photo) {
      const token = getToken();
      const src = contact.photo + (contact.photo.includes("?") ? "&" : "?") + "token=" + token;
      const img = h("img", { src: src, alt: label });
      img.addEventListener("error", () => img.remove(), { once: true });
      box.append(img);
    }
    return box;
  }

  function card(item) {
    const st = item.stats || {};
    const total = Number(st.total || 0);
    const done = Number(st.done || 0);
    const whenText = when(item.created_at);
    const contact = item.contact || {};
    const name = String(contact.name || "").trim();
    const junkName = !name || name.length < 2 || !/[0-9A-Za-zÀ-ÿ]/.test(name);
    const title = junkName ? (fmt.phone(contact.phone) || item.name) : name;
    const actions = [];
    if (item.status === "running") {
      actions.push(h("button", { class: "btn primary sm", onClick: () => start(item) },
        h("span", { html: icon("play", 14) }), "Discar de novo"));
    } else {
      actions.push(h("button", { class: "btn ghost sm", onClick: () => start(item) },
        h("span", { html: icon("play", 14) }), "Discar de novo"));
    }
    actions.push(h("button", { class: "btn ghost sm", onClick: () => askRemove(item) },
      h("span", { html: icon("trash", 14) }), "Apagar"));

    return h("div", { class: "card", style: { padding: "15px 17px", display: "grid", gap: "11px" } },
      h("div", { class: "row between", style: { alignItems: "flex-start", gap: "10px" } },
        h("div", { class: "row", style: { gap: "11px", minWidth: 0 } },
          avulsaAvatar(item),
          h("div", { style: { minWidth: 0 } },
            h("div", { class: "truncate", style: { fontSize: "14.5px", fontWeight: 640 } }, title),
            h("div", { class: "dim mono", style: { fontSize: "11.5px" } },
              [!junkName && contact.phone ? fmt.phone(contact.phone) : "sem nome no WhatsApp",
               item.number_label ? `${item.number_label} ${item.number_phone ? fmt.phone(item.number_phone) : ""}`.trim() : "qualquer numero",
               whenText].filter(Boolean).join(" · ")))),
        statusPill(item.status)),
      h("div", { class: "row wrap", style: { gap: "18px", fontSize: "12px", color: "var(--text-3)" } },
        h("span", null, total ? `${done} de ${total} concluida` : "Ainda sem discagem"),
        h("span", null, item.audio_name || "sem audio"),
        item.stats && item.stats.answered ? h("span", null, `${item.stats.answered} atendeu`) : null),
      h("div", { class: "row wrap", style: { gap: "8px" } }, actions));
  }

  function paint() {
    if (!items.length) {
      listEl.replaceChildren(h("div", { class: "card", style: { padding: "26px" } },
        emptyState(icon("phone", 34), "Nenhum avulso ainda",
          "As ligacoes feitas em \"Ligar agora\" aparecem aqui, uma por contato."),
        h("div", { class: "row", style: { justifyContent: "center", marginTop: "10px" } },
          h("button", { class: "btn primary sm", onClick: () => { location.hash = "#/ligar"; } },
            h("span", { html: icon("phone", 14) }), "Fazer uma ligacao"))));
      return;
    }
    listEl.replaceChildren(...items.map(card));
  }

  await load();
}
