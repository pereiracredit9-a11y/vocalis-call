/* Vocalis Call - Numeros.
   Lista os WhatsApps conectados, cria novos e conduz o fluxo de QR Code. */

import { get, post, del, h, mount, fmt, toast, pill, emptyState, modal,
  poll, icon } from "../core.js";

const STATUS = {
  open: { label: "Conectado", kind: "ok" },
  qr: { label: "Aguardando QR", kind: "info" },
  connecting: { label: "Conectando", kind: "warn" },
  offline: { label: "Desconectado", kind: "idle" },
  blocked: { label: "Bloqueado", kind: "bad" },
};

const TONES = ["a", "b", "c", "d"];

function statusOf(raw) {
  return STATUS[raw] || { label: String(raw || "Desconhecido"), kind: "idle" };
}

function statLine(label, value, title) {
  return h("div", { style: { display: "grid", gap: "2px", minWidth: "72px" } },
    h("div", {
      class: "dim",
      style: { fontSize: "10px", letterSpacing: ".1em", textTransform: "uppercase" },
    }, label),
    h("div", { style: { fontSize: "12.5px", color: "var(--text-2)" }, title: title || null }, value),
  );
}

function instructionList() {
  const steps = [
    "Abra o WhatsApp no celular.",
    "Toque em Aparelhos conectados.",
    "Toque em Conectar aparelho.",
    "Aponte a camera para o QR Code.",
  ];
  return h("div", { class: "stack", style: { gap: "10px" } },
    h("div", { class: "kpi-label" }, "No celular"),
    ...steps.map((text, i) => h("div", { class: "row", style: { alignItems: "center", gap: "10px" } },
      h("span", { class: "badge-count", style: { flex: "none" } }, String(i + 1)),
      h("span", { style: { fontSize: "13px", color: "var(--text-2)" } }, text))),
  );
}

export async function render(view, ctx) {
  let alive = true;
  let numbers = [];
  let limits = { max: 1 };
  let stopList = null;

  const warnHost = h("div");
  const gridHost = h("div", { class: "grid c3" });

  const head = h("div", { class: "page-head" },
    h("div", null,
      h("h2", null, "Numeros"),
      h("p", null, "Cada numero e um WhatsApp conectado por QR Code. A ligacao sai sempre por um deles.")),
    h("div", { class: "actions" },
      h("button", { class: "btn primary", onClick: () => askNew() },
        h("span", { html: icon("plus", 15) }), "Novo numero")),
  );

  mount(view, h("div", { class: "stack" }, head, warnHost, gridHost));

  // ------------------------------------------------------------ lista

  async function load() {
    const d = await get("/app/numbers");
    if (!alive) return;
    numbers = Array.isArray(d.numbers) ? d.numbers : [];
    limits = d.limits || { max: 1 };
    paint();
  }

  function paint() {
    const online = numbers.filter((x) => x.status === "open").length;
    paintWarning(online);
    paintGrid();
  }

  function paintWarning(online) {
    if (online > 0) { warnHost.replaceChildren(); return; }
    warnHost.replaceChildren(
      h("section", { class: "card" },
        h("div", { class: "card-body", style: { display: "flex", gap: "16px", alignItems: "flex-start", flexWrap: "wrap" } },
          h("div", { class: "avatar lg tone-d", html: icon("plug", 20) }),
          h("div", { style: { flex: "1", minWidth: "280px" } },
            h("div", { style: { fontSize: "14px", fontWeight: "620" } }, "Nenhum numero online"),
            h("div", { class: "dim", style: { fontSize: "12.5px", marginTop: "4px", maxWidth: "76ch" } },
              "As ligacoes so saem com um WhatsApp conectado. Duas formas de conectar: abra o WhatsApp Web ",
              "com a extensao do Vocalis Call no Chrome e use a aba lateral; ou rode o simulador com ",
              h("span", { class: "mono" }, "python tools/sim_worker.py"), " nesta maquina."),
          ),
          h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
            h("button", { class: "btn primary sm", onClick: () => askNew() },
              h("span", { html: icon("qr", 14) }), "Conectar numero"),
            h("a", { class: "btn ghost sm", href: "#/academy" }, "Como conectar")),
        ),
      ),
    );
  }

  function numberCard(item, index) {
    const st = statusOf(item.status);
    const tone = TONES[index % TONES.length];
    const digits = String(item.phone || "").replace(/\D/g, "");
    return h("section", {
      class: "card number-card",
      style: { cursor: "pointer", gridTemplateColumns: "minmax(0, 1fr)" },
      role: "button",
      tabindex: "0",
      onClick: () => openConnect(item),
      onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openConnect(item); } },
    },
      h("div", { class: "top" },
        h("div", { class: `avatar lg tone-${tone}`, html: icon("phone", 18) }),
        h("div", { style: { flex: "1", minWidth: "0" } },
          h("div", { class: "truncate", style: { fontWeight: "620", fontSize: "14px" } }, item.label || "Numero"),
          h("div", { class: "mono dim truncate" }, digits ? fmt.phone(item.phone) : "sem numero")),
      ),
      h("div", { class: "stat-line", style: { flexWrap: "wrap" } },
        statLine("Conectado em", item.connected_at ? fmt.date(item.connected_at) : "—",
          item.connected_at ? fmt.datetime(item.connected_at) : null),
        statLine("Ultimo sinal", item.last_seen ? fmt.ago(item.last_seen) : "—"),
        statLine("Hoje", `${fmt.num(item.calls_today)} ligacoes`),
      ),
      h("div", { class: "hr", style: { margin: "2px 0" } }),
      h("div", { class: "row between" },
        pill(st.label, st.kind),
        h("button", {
          class: "btn ghost sm",
          onClick: (e) => { e.stopPropagation(); openConnect(item); },
        }, item.status === "open" ? "Gerenciar" : "Conectar"),
      ),
    );
  }

  function addCard() {
    const max = Number(limits.max || 0);
    const full = max > 0 && numbers.length >= max;
    return h("section", {
      class: "card",
      style: { cursor: full ? "default" : "pointer", borderStyle: "dashed", opacity: full ? ".7" : "1" },
      onClick: () => askNew(),
    },
      emptyState(icon("plus", 34), "Conectar novo numero",
        max ? `Um WhatsApp por conexao. Seu plano permite ${max} ${max === 1 ? "numero" : "numeros"} e voce usa ${numbers.length}.`
          : "Um WhatsApp por conexao, escaneado por QR Code.",
        h("button", {
          class: "btn primary sm",
          disabled: full,
          onClick: (e) => { e.stopPropagation(); askNew(); },
        }, full ? "Limite atingido" : "Criar numero")),
    );
  }

  function paintGrid() {
    gridHost.replaceChildren(
      ...numbers.map((item, i) => numberCard(item, i)),
      addCard(),
    );
  }

  // ------------------------------------------------------------ criar

  function askNew() {
    const max = Number(limits.max || 0);
    if (max > 0 && numbers.length >= max) {
      toast(`Limite de ${max} ${max === 1 ? "numero" : "numeros"} do plano. Exclua um numero ou suba de plano.`, { kind: "bad" });
      return;
    }
    const input = h("input", {
      class: "input",
      placeholder: "Ex.: Comercial, Suporte, Cobranca",
      maxlength: "60",
      onKeydown: (e) => { if (e.key === "Enter") e.target.blur(); },
    });
    const err = h("div", { class: "dim", style: { fontSize: "12px", minHeight: "16px", color: "var(--bad)" } });

    modal({
      title: "Conectar novo numero",
      sub: "O numero fica offline ate o QR Code ser escaneado.",
      body: h("div", { class: "stack", style: { gap: "12px" } },
        h("div", { class: "field" },
          h("label", null, "Rotulo do numero"),
          input,
          h("div", { class: "hint" }, "Aparece no painel para voce escolher a saida da campanha.")),
        err,
      ),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Criar e conectar",
          kind: "primary",
          onClick: async () => {
            const label = input.value.trim();
            if (!label) {
              err.textContent = "Informe um rotulo para continuar.";
              input.focus();
              return false;
            }
            try {
              const r = await post("/app/numbers", { label });
              const created = r.number || (Array.isArray(r.numbers) ? r.numbers[0] : null);
              toast("Numero criado. Escaneie o QR para conectar.", { kind: "ok" });
              await load();
              if (created) openConnect(created);
            } catch (e) {
              if (e.status === 409 || e.code === "limit_reached") {
                toast("Limite de numeros do plano atingido.", { kind: "bad" });
                return false;
              }
              err.textContent = e.message || "Nao foi possivel criar o numero.";
              return false;
            }
          },
        },
      ],
    });
    setTimeout(() => input.focus(), 60);
  }

  // ------------------------------------------------------------ conectar

  function openConnect(item) {
    let closed = false;
    let stopQr = null;
    let shownQr = "";
    let waitingShown = false;
    let connected = false;

    const body = h("div");

    const dialog = modal({
      title: item.label || "Numero",
      sub: fmt.phone(item.phone) || "ainda sem numero",
      wide: true,
      body,
      actions: [
        {
          label: "Desconectar",
          kind: "danger",
          onClick: async () => {
            const canDisconnect = ["open", "qr", "connecting"].includes(item.status);
            if (!canDisconnect) {
              toast("Este numero ja esta desconectado.", { kind: "info" });
              return false;
            }
            try {
              await post(`/app/numbers/${item.id}/action`, { action: "disconnect" });
              toast("Numero desconectado.", { kind: "ok" });
              await load();
            } catch (e) {
              toast(e.message || "Nao foi possivel desconectar.", { kind: "bad" });
              return false;
            }
          },
        },
        {
          label: "Excluir",
          kind: "danger",
          onClick: () => {
            confirmDelete(item, dialog);
            return false;
          },
        },
        { label: "Fechar", kind: "ghost" },
      ],
      onClose: () => {
        closed = true;
        if (stopQr) { stopQr(); stopQr = null; }
      },
    });

    function paintWaiting() {
      waitingShown = true;
      body.replaceChildren(
        h("div", { class: "qr-zone", style: { padding: "26px" } },
          h("div", { class: "skel", style: { width: "220px", height: "220px", borderRadius: "14px" } }),
          h("div", { class: "row", style: { gap: "8px", fontSize: "13px" } },
            h("i", { class: "dot on" }), "aguardando QR do WhatsApp Web..."),
          h("p", { class: "dim center", style: { margin: "0", fontSize: "12.5px", maxWidth: "48ch" } },
            "Deixe o WhatsApp Web aberto na extensao do Chrome. O codigo aparece aqui assim que o worker pedir a conexao."),
        ),
      );
    }

    function paintQr(qr, status) {
      shownQr = qr;
      const st = statusOf(status);
      body.replaceChildren(
        h("div", { class: "row", style: { gap: "10px", flexWrap: "wrap" } },
          pill(st.label, st.kind),
          h("span", { class: "dim", style: { fontSize: "12px" } },
            "O codigo expira em poucos minutos. Se falhar, feche e abra esta janela de novo."),
        ),
        h("div", { class: "grid c2", style: { alignItems: "start", gap: "22px" } },
          h("div", { class: "qr-zone" },
            h("div", {
              style: { background: "#fff", padding: "12px", borderRadius: "14px", boxShadow: "0 12px 30px -18px rgba(0,0,0,.9)" },
            }, h("img", {
              src: qr,
              alt: "QR Code para conectar o WhatsApp",
              width: "232",
              height: "232",
              style: { display: "block" },
            })),
            h("span", { class: "dim", style: { fontSize: "12px" } }, "Escaneie com o WhatsApp do celular"),
          ),
          h("div", { class: "stack", style: { gap: "14px" } },
            instructionList(),
            h("div", { class: "hr" }),
            h("div", { class: "dim", style: { fontSize: "12px" } },
              "Depois de escanear, esta janela se atualiza sozinha e o numero passa a discar."),
          ),
        ),
      );
    }

    function paintConnected() {
      body.replaceChildren(
        emptyState(icon("check", 36),
          "WhatsApp conectado",
          "Este numero ja pode discar nas campanhas e nas ligacoes avulsas.",
          pill("Conectado", "ok")),
      );
    }

    function paintError(message) {
      body.replaceChildren(
        emptyState(icon("plug", 36), "Nao foi possivel consultar o numero",
          message || "O worker nao respondeu. Verifique a extensao ou o simulador.",
          h("button", { class: "btn ghost sm", onClick: () => { void start(); } }, "Tentar de novo")),
      );
    }

    function onOpen() {
      if (connected) return;
      connected = true;
      if (stopQr) { stopQr(); stopQr = null; }
      item.status = "open";
      toast("WhatsApp conectado.", { kind: "ok" });
      paintConnected();
      paint();
      void load();
    }

    async function step() {
      if (closed) return;
      const d = await get(`/app/numbers/${item.id}/qr`);
      if (closed) return;
      item.status = d.status || item.status;
      if (d.status === "open") { onOpen(); return; }
      if (d.qr) {
        if (d.qr !== shownQr) paintQr(d.qr, d.status);
        return;
      }
      if (!waitingShown && !shownQr) paintWaiting();
    }

    function startPoll() {
      if (!stopQr && !closed) stopQr = poll(step, 2000);
    }

    async function start() {
      let d;
      try {
        d = await get(`/app/numbers/${item.id}/qr`);
      } catch (e) {
        if (!closed) paintError(e.message);
        return;
      }
      if (closed) return;
      item.status = d.status || item.status;
      if (d.status === "open") { onOpen(); return; }
      if (d.qr) {
        paintQr(d.qr, d.status);
        startPoll();
        return;
      }
      paintWaiting();
      try {
        await post(`/app/numbers/${item.id}/action`, { action: "connect" });
      } catch (e) {
        toast(e.message || "Nao foi possivel pedir a conexao.", { kind: "bad" });
      }
      if (closed) return;
      startPoll();
    }

    void start();
  }

  function confirmDelete(item, parent) {
    modal({
      title: "Excluir numero",
      sub: item.label || "Numero",
      body: h("div", { class: "stack", style: { gap: "10px" } },
        h("p", { class: "muted", style: { margin: "0", fontSize: "13px" } },
          "O WhatsApp desconecta na hora e o historico de ligacoes continua no relatorio. Esta acao nao pode ser desfeita."),
        h("div", { class: "dim", style: { fontSize: "12px" } }, fmt.phone(item.phone) || "sem numero"),
      ),
      actions: [
        { label: "Cancelar", kind: "ghost" },
        {
          label: "Excluir numero",
          kind: "danger",
          onClick: async () => {
            try {
              await del(`/app/numbers/${item.id}`);
              toast("Numero excluido.", { kind: "ok" });
              parent.close();
              await load();
            } catch (e) {
              toast(e.message || "Nao foi possivel excluir.", { kind: "bad" });
              return false;
            }
          },
        },
      ],
    });
  }

  // ------------------------------------------------------------ inicio

  try {
    await load();
  } catch (err) {
    if (alive) {
      mount(view, h("div", { class: "stack" }, head,
        emptyState(icon("qr", 34), "Nao foi possivel carregar os numeros",
          err.message || "Tente novamente em alguns segundos.",
          h("button", { class: "btn ghost sm", onClick: () => render(view, ctx) }, "Recarregar"))));
    }
    return () => { alive = false; };
  }

  stopList = poll(async () => { if (alive) await load(); }, 8000);

  return () => {
    alive = false;
    if (stopList) stopList();
  };
}
