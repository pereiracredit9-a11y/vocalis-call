/* Vocalis Call - pagina de contatos: listas, busca, tabela e importacao de planilha. */

import { api, get, post, h, mount, fmt, toast, pill, avatar, emptyState, resultPill, modal, icon, debounce } from "../core.js";

const TONES = ["a", "b", "c", "d"];

function toneFor(phone) {
  const digits = String(phone || "0").replace(/\D/g, "");
  return TONES[Number(digits.slice(-1) || 0) % TONES.length];
}

export async function render(view) {
  const qs = { q: "", list_id: "", page: 1 };
  let lists = [];
  let data = { contacts: [], total: 0, page: 1, pages: 1, page_size: 25 };
  let totalContacts = 0;

  // ------------------------------------------------------------ estrutura
  const sub = h("p", null, "Carregando contatos...");
  const listsHost = h("div", { class: "card-body" });
  const tableHost = h("div", { class: "table-wrap" });
  const pager = h("div", { class: "row between", style: { padding: "12px 16px", borderTop: "1px solid var(--line-soft)" } });

  const search = h("input", {
    class: "input",
    type: "search",
    placeholder: "Buscar por nome ou telefone",
    onInput: debounce(() => {
      qs.q = search.value.trim();
      qs.page = 1;
      load();
    }, 280),
  });

  const listSelect = h("select", {
    class: "select",
    onChange: (e) => {
      qs.list_id = e.target.value;
      qs.page = 1;
      load();
    },
  });

  const root = h("div", { class: "stack" },
    h("div", { class: "page-head" },
      h("div", null, h("h2", null, "Contatos"), sub),
      h("div", { class: "actions" },
        h("button", { class: "btn ghost", onClick: () => openListModal() },
          h("span", { html: icon("plus", 15) }), "Nova lista"),
        h("button", { class: "btn ghost", onClick: openImport },
          h("span", { html: icon("upload", 15) }), "Importar planilha"),
        h("button", { class: "btn primary", onClick: () => openContact() },
          h("span", { html: icon("plus", 15) }), "Novo contato"),
      ),
    ),
    h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("h3", null, "Listas"),
        h("div", { class: "sub" }, "Clique para filtrar a base"),
        h("div", { class: "spacer" }),
        h("button", { class: "btn ghost sm", onClick: () => openListModal() }, "Criar lista"),
      ),
      listsHost,
    ),
    h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("div", { style: { flex: "1", maxWidth: "420px" } }, search),
        h("div", { class: "spacer" }),
        h("div", { style: { width: "220px", maxWidth: "100%" } }, listSelect),
      ),
      tableHost,
      pager,
    ),
  );

  mount(view, root);
  await load();

  // ------------------------------------------------------------ carga
  async function load() {
    try {
      const [listsRes, contactsRes] = await Promise.all([
        get("/app/lists"),
        get("/app/contacts", { list_id: qs.list_id, q: qs.q, page: qs.page }),
      ]);
      lists = listsRes.lists || [];
      totalContacts = Number(listsRes.total_contacts || 0);
      data = {
        contacts: contactsRes.contacts || [],
        total: Number(contactsRes.total || 0),
        page: Number(contactsRes.page || 1),
        pages: Number(contactsRes.pages || 1),
        page_size: Number(contactsRes.page_size || 25),
      };
      qs.page = data.page;
      sub.textContent = `${fmt.num(totalContacts)} contato(s) em ${fmt.num(lists.length)} lista(s)`;
      renderListSelect();
      renderLists();
      renderTable();
      renderPager();
    } catch (err) {
      mount(tableHost, emptyState(icon("users", 34), "Nao foi possivel carregar", err.message || "Tente de novo."));
    }
  }

  function listName(listId) {
    if (!listId) return "";
    const found = lists.find((l) => Number(l.id) === Number(listId));
    return found ? found.name : "";
  }

  // ------------------------------------------------------------ listas
  function renderListSelect() {
    const current = String(qs.list_id || "");
    const options = [h("option", { value: "" }, `Todas as listas (${fmt.num(totalContacts)})`)]
      .concat(lists.map((l) => h("option", { value: String(l.id) }, `${l.name} (${fmt.num(l.count)})`)));
    listSelect.replaceChildren(...options);
    listSelect.value = current;
    if (!current) listSelect.value = "";
  }

  function renderLists() {
    if (!lists.length) {
      mount(listsHost, h("div", { class: "row wrap", style: { gap: "10px" } },
        h("span", { class: "dim", style: { fontSize: "12.5px" } },
          "Nenhuma lista ainda. Crie uma lista ou importe uma planilha para organizar a base.")));
      return;
    }

    const chips = [
      h("button", {
        class: `btn sm ${qs.list_id ? "ghost" : "primary"}`,
        onClick: () => { qs.list_id = ""; qs.page = 1; load(); },
      }, "Todas", h("span", { class: "badge-count" }, fmt.num(totalContacts))),
    ];

    for (const l of lists) {
      const active = String(qs.list_id) === String(l.id);
      chips.push(h("div", { class: "row", style: { gap: "6px" } },
        h("button", {
          class: `btn sm ${active ? "primary" : "ghost"}`,
          onClick: () => {
            qs.list_id = active ? "" : String(l.id);
            qs.page = 1;
            load();
          },
        }, l.name, h("span", { class: "badge-count" }, fmt.num(l.count))),
        active
          ? h("button", {
              class: "btn ghost icon sm",
              title: "Excluir lista",
              onClick: () => confirmDeleteList(l),
            }, h("span", { html: icon("trash", 13) }))
          : null,
      ));
    }

    mount(listsHost, h("div", { class: "row wrap", style: { gap: "8px" } }, chips));
  }

  function confirmDeleteList(list) {
    modal({
      title: "Excluir lista",
      sub: list.name,
      body: h("p", { class: "muted", style: { margin: 0 } },
        "Os contatos desta lista continuam na sua base, eles apenas ficam sem lista. "
        + "As campanhas que usavam esta lista perdem a referencia."),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Excluir lista",
          kind: "danger",
          onClick: async () => {
            try {
              await api(`/app/lists/${list.id}`, { method: "DELETE" });
              if (String(qs.list_id) === String(list.id)) { qs.list_id = ""; qs.page = 1; }
              toast(`Lista "${list.name}" excluida`, { kind: "ok" });
              await load();
            } catch (err) {
              toast(err.message || "Nao foi possivel excluir", { kind: "bad" });
            }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------ tabela
  function renderTable() {
    const rows = data.contacts || [];
    if (!rows.length) {
      const filtering = !!qs.q || !!qs.list_id;
      mount(tableHost, emptyState(
        icon("users", 34),
        filtering ? "Nenhum contato encontrado" : "Sua base esta vazia",
        filtering
          ? "Ajuste a busca ou troque de lista para ver outros contatos."
          : "Adicione um contato manualmente ou importe uma planilha com nome e telefone.",
        filtering
          ? h("button", { class: "btn ghost sm", onClick: () => { qs.q = ""; qs.list_id = ""; qs.page = 1; search.value = ""; load(); } }, "Limpar filtros")
          : h("button", { class: "btn primary sm", onClick: () => openContact() }, "Adicionar contato"),
      ));
      return;
    }

    const head = h("tr", null,
      h("th", null, "Contato"),
      h("th", null, "Telefone"),
      h("th", null, "Variaveis"),
      h("th", null, "Tags"),
      h("th", null, "Ultimo resultado"),
      h("th", { class: "right" }, ""),
    );

    mount(tableHost, h("table", { class: "data" },
      h("thead", null, head),
      h("tbody", null, rows.map(contactRow)),
    ));
  }

  function contactRow(c) {
    const vars = Object.entries(c.vars || {});
    const tags = c.tags || [];
    const listLabel = listName(c.list_id);

    return h("tr", null,
      h("td", null,
        h("div", { class: "row", style: { gap: "10px" } },
          avatar(c.name, c.phone, toneFor(c.phone)),
          h("div", { style: { minWidth: 0 } },
            h("div", { class: "truncate", style: { fontWeight: 600 } }, c.name || "Sem nome"),
            h("div", { class: "dim truncate", style: { fontSize: "11.5px" } }, listLabel || "Sem lista"),
          ),
        ),
      ),
      h("td", { class: "mono nowrap" }, fmt.phone(c.phone)),
      h("td", null,
        vars.length
          ? h("div", { class: "row wrap", style: { gap: "4px" } },
              vars.slice(0, 3).map(([k, v]) => pill(`${k}: ${v}`, "idle", false)),
              vars.length > 3 ? h("span", { class: "dim", style: { fontSize: "11.5px" } }, `+${vars.length - 3}`) : null)
          : h("span", { class: "dim" }, "-"),
      ),
      h("td", null,
        tags.length
          ? h("div", { class: "row wrap", style: { gap: "4px" } }, tags.map((t) => pill(t, "info", false)))
          : h("span", { class: "dim" }, "-"),
      ),
      h("td", null,
        c.last_result
          ? h("div", null,
              resultPill(c.last_result),
              h("div", { class: "dim", style: { fontSize: "11px", marginTop: "3px" } }, fmt.datetime(c.last_called)))
          : h("span", { class: "dim" }, "Sem ligacao"),
      ),
      h("td", { class: "right" },
        h("div", { class: "row", style: { gap: "4px", justifyContent: "flex-end" } },
          h("button", { class: "btn ghost icon sm", title: "Editar contato", onClick: () => openContact(c) },
            h("span", { html: icon("gear", 14) })),
          h("button", { class: "btn ghost icon sm", title: "Excluir contato", onClick: () => confirmDeleteContact(c) },
            h("span", { html: icon("trash", 14) })),
        ),
      ),
    );
  }

  function renderPager() {
    if (!data.contacts.length) {
      mount(pager);
      return;
    }
    const from = (data.page - 1) * data.page_size + 1;
    const to = from + data.contacts.length - 1;
    mount(pager,
      h("span", { class: "dim", style: { fontSize: "12px" } },
        `${fmt.num(from)}-${fmt.num(to)} de ${fmt.num(data.total)} - pagina ${fmt.num(data.page)} de ${fmt.num(data.pages)}`),
      h("div", { class: "row", style: { gap: "6px" } },
        h("button", {
          class: "btn ghost sm",
          disabled: data.page <= 1,
          onClick: () => { qs.page = data.page - 1; load(); },
        }, "Anterior"),
        h("button", {
          class: "btn ghost sm",
          disabled: data.page >= data.pages,
          onClick: () => { qs.page = data.page + 1; load(); },
        }, "Proxima"),
      ),
    );
  }

  function confirmDeleteContact(c) {
    modal({
      title: "Excluir contato",
      sub: c.name || fmt.phone(c.phone),
      body: h("p", { class: "muted", style: { margin: 0 } },
        "O contato sai da base e das proximas campanhas. O historico de ligacoes ja feitas continua nos relatorios."),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Excluir",
          kind: "danger",
          onClick: async () => {
            try {
              await api(`/app/contacts/${c.id}`, { method: "DELETE" });
              toast("Contato excluido", { kind: "ok" });
              await load();
            } catch (err) {
              toast(err.message || "Nao foi possivel excluir", { kind: "bad" });
            }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------ novo contato
  function openContact(contact = null) {
    const editing = !!contact;

    const nameInput = h("input", {
      class: "input",
      placeholder: "Nome do contato",
      value: contact ? contact.name || "" : "",
    });
    const phoneInput = h("input", {
      class: "input",
      type: "tel",
      placeholder: "DDD + numero",
      value: contact ? contact.phone || "" : "",
    });
    const tagsInput = h("input", {
      class: "input",
      placeholder: "vip, cliente, indicacao",
      value: contact ? (contact.tags || []).join(", ") : "",
    });

    const listField = h("select", { class: "select" });
    listField.append(h("option", { value: "" }, "Sem lista"));
    for (const l of lists) {
      listField.append(h("option", { value: String(l.id) }, l.name));
    }
    listField.value = contact && contact.list_id ? String(contact.list_id) : (qs.list_id || "");

    const varRows = h("div", { class: "stack", style: { gap: "8px" } });
    const addVarRow = (key = "", value = "") => {
      const keyInput = h("input", { class: "input", placeholder: "chave", value: key });
      const valueInput = h("input", { class: "input", placeholder: "valor", value: value });
      const row = h("div", { class: "row", style: { gap: "8px" } },
        keyInput,
        valueInput,
        h("button", {
          class: "btn ghost icon sm",
          type: "button",
          title: "Remover variavel",
          onClick: () => row.remove(),
        }, h("span", { html: icon("trash", 14) })),
      );
      varRows.append(row);
    };
    const initialVars = Object.entries((contact && contact.vars) || {});
    initialVars.forEach(([k, v]) => addVarRow(k, v));
    if (!initialVars.length) addVarRow();

    const note = h("div", { style: { color: "var(--bad)", fontSize: "12.5px", minHeight: "16px" } });

    const body = h("div", { class: "stack", style: { gap: "13px" } },
      h("div", { class: "field" }, h("label", null, "Nome"), nameInput),
      h("div", { class: "field" },
        h("label", null, "Telefone"), phoneInput,
        h("div", { class: "hint" }, "Pode colar com espacos, parenteses e traco. O numero e normalizado ao salvar.")),
      h("div", { class: "field" }, h("label", null, "Lista"), listField),
      h("div", { class: "field" },
        h("label", null, "Variaveis"),
        varRows,
        h("button", { class: "btn ghost sm", type: "button", style: { justifySelf: "start" }, onClick: () => addVarRow() },
          h("span", { html: icon("plus", 14) }), "Adicionar variavel"),
        h("div", { class: "hint" }, "Usadas nos textos e no audio com {chave}. Ex.: plano=ouro.")),
      h("div", { class: "field" },
        h("label", null, "Tags"), tagsInput,
        h("div", { class: "hint" }, "Separe por virgula.")),
      note,
    );

    modal({
      title: editing ? "Editar contato" : "Novo contato",
      sub: editing ? "Atualize os dados e as variaveis deste contato" : "Cadastre um contato na base",
      body,
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: editing ? "Salvar" : "Criar contato",
          kind: "primary",
          onClick: async () => {
            note.textContent = "";
            const vars = {};
            for (const row of varRows.children) {
              const inputs = row.querySelectorAll("input");
              const key = inputs[0].value.trim();
              const value = inputs[1].value.trim();
              if (key) vars[key] = value;
            }
            const payload = {
              name: nameInput.value.trim(),
              phone: phoneInput.value.trim(),
              list_id: listField.value ? Number(listField.value) : null,
              vars,
              tags: tagsInput.value,
            };
            if (!payload.phone) {
              note.textContent = "Informe o telefone do contato.";
              return false;
            }
            try {
              if (editing) {
                await api(`/app/contacts/${contact.id}`, { method: "PATCH", body: payload });
                toast("Contato atualizado", { kind: "ok" });
              } else {
                await post("/app/contacts", payload);
                toast("Contato criado", { kind: "ok" });
              }
              await load();
            } catch (err) {
              note.textContent = err.message || "Nao foi possivel salvar.";
              return false;
            }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------ nova lista
  function openListModal() {
    const nameInput = h("input", { class: "input", placeholder: "Ex.: Leads novembro" });
    const note = h("div", { style: { color: "var(--bad)", fontSize: "12.5px", minHeight: "16px" } });

    modal({
      title: "Nova lista",
      sub: "Listas agrupam contatos por campanha ou origem",
      body: h("div", { class: "stack", style: { gap: "12px" } },
        h("div", { class: "field" }, h("label", null, "Nome da lista"), nameInput),
        note,
      ),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Criar lista",
          kind: "primary",
          onClick: async () => {
            const name = nameInput.value.trim();
            if (!name) {
              note.textContent = "Informe o nome da lista.";
              return false;
            }
            try {
              await post("/app/lists", { name });
              toast(`Lista "${name}" criada`, { kind: "ok" });
              await load();
            } catch (err) {
              note.textContent = err.message || "Nao foi possivel criar a lista.";
              return false;
            }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------ importar
  function openImport() {
    const textarea = h("textarea", {
      class: "input",
      rows: "9",
      placeholder: "Cole aqui a planilha com a primeira linha de cabecalho",
    });
    const nameInput = h("input", { class: "input", placeholder: "Ex.: Leads novembro" });
    const createBox = h("input", { type: "checkbox", checked: true });
    const note = h("div", { style: { fontSize: "12.5px", minHeight: "16px", color: "var(--text-2)" } });
    const resultHost = h("div");

    const body = h("div", { class: "stack", style: { gap: "13px" } },
      h("div", { class: "field" },
        h("label", null, "Planilha (CSV)"),
        textarea,
        h("div", { class: "hint" },
          "Copie do Excel ou do Google Sheets. Aceita virgula ou ponto e virgula, com ou sem BOM."),
        h("div", { class: "mono", style: { color: "var(--text-3)", fontSize: "11.5px" } },
          "nome;telefone;tags;plano;cidade")),
      h("div", { class: "field" }, h("label", null, "Nome da lista"), nameInput),
      h("label", { class: "check" }, createBox, "Criar a lista se ela nao existir"),
      note,
      resultHost,
    );

    modal({
      title: "Importar planilha",
      sub: "Colunas reconhecidas: nome/name, telefone/phone/numero/whatsapp, tags. As demais viram variaveis.",
      wide: true,
      body,
      actions: [
        { label: "Fechar", kind: "ghost" },
        {
          label: "Importar",
          kind: "primary",
          keepOpen: true,
          onClick: async () => {
            note.textContent = "Importando...";
            note.style.color = "var(--text-2)";
            try {
              const res = await post("/app/contacts/import", {
                csv: textarea.value,
                list_name: nameInput.value.trim(),
                create_list: createBox.checked,
              });
              note.textContent = "";
              renderImportResult(resultHost, res);
              toast(`${fmt.num(res.imported)} importado(s), ${fmt.num(res.skipped)} ignorado(s)`,
                { kind: res.imported ? "ok" : "info" });
              await load();
            } catch (err) {
              note.style.color = "var(--bad)";
              note.textContent = err.message || "Nao foi possivel importar.";
            }
            return false;
          },
        },
      ],
    });
  }

  function renderImportResult(host, res) {
    const errors = res.errors || [];
    const sample = res.sample || [];
    const children = [
      h("div", { class: "row wrap", style: { gap: "8px" } },
        pill(`${fmt.num(res.imported)} importados`, "ok"),
        pill(`${fmt.num(res.skipped)} ignorados`, res.skipped ? "warn" : "idle"),
        res.list ? pill(`Lista: ${res.list.name}`, "info", false) : pill("Sem lista", "idle", false),
      ),
    ];

    if (sample.length) {
      children.push(h("div", { class: "table-wrap" },
        h("table", { class: "data" },
          h("thead", null, h("tr", null,
            h("th", null, "Nome"), h("th", null, "Telefone"), h("th", null, "Variaveis"))),
          h("tbody", null, sample.map((c) => h("tr", null,
            h("td", null, c.name || "Sem nome"),
            h("td", { class: "mono" }, fmt.phone(c.phone)),
            h("td", { class: "dim" }, Object.entries(c.vars || {}).map(([k, v]) => `${k}=${v}`).join(" · ") || "-"),
          ))),
        )));
    }

    if (errors.length) {
      children.push(h("div", { class: "stack", style: { gap: "4px" } },
        h("div", { class: "dim", style: { fontSize: "11.5px", letterSpacing: ".1em", textTransform: "uppercase" } }, "Avisos"),
        errors.slice(0, 6).map((e) => h("div", { class: "dim", style: { fontSize: "12px" } },
          e.line ? `Linha ${e.line}: ${e.error}` : e.error)),
        errors.length > 6 ? h("div", { class: "dim", style: { fontSize: "12px" } }, `+${errors.length - 6} aviso(s)`) : null,
      ));
    }

    mount(host, h("div", { class: "card" }, h("div", { class: "card-body stack", style: { gap: "12px" } }, children)));
  }
}
