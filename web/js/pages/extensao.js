/* Vocalis Call - Extensao.
   Baixa a extensao ja apontando para este painel e mostra se o WhatsApp
   conectado esta mandando os dados (heartbeat) e ouvindo as mensagens. */

import { get, h, mount, fmt, toast, pill, icon, poll } from "../core.js";

const STATUS = {
  open: { label: "Conectado", kind: "ok" },
  connecting: { label: "Conectando", kind: "warn" },
  qr: { label: "Aguardando QR", kind: "info" },
  offline: { label: "Desconectado", kind: "idle" },
  blocked: { label: "Bloqueado", kind: "bad" },
};

function statusPill(raw) {
  const item = STATUS[raw] || { label: String(raw || "-"), kind: "idle" };
  return pill(item.label, item.kind);
}

function ago(iso) {
  if (!iso) return "nunca";
  const ms = Date.parse(iso);
  if (!ms) return "nunca";
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 60000) return "agora";
  if (diff < 3600000) return Math.round(diff / 60000) + " min atras";
  if (diff < 86400000) return Math.round(diff / 3600000) + " h atras";
  return Math.round(diff / 86400000) + " d atras";
}

function step(n, title, text) {
  return h("div", { class: "row", style: { alignItems: "flex-start", gap: "10px" } },
    h("span", { class: "badge-count", style: { flex: "none" } }, String(n)),
    h("div", null,
      h("b", { style: { fontSize: "13px" } }, title),
      h("div", { class: "dim", style: { fontSize: "12px" } }, text)));
}

export async function render(view) {
  let alive = true;
  let info = { numbers: [], version: "", server_url: "", persistent_disk: true };

  const serverValue = h("code", { style: { fontSize: "12.5px", wordBreak: "break-all" } }, "-");
  const numbersHost = h("div", { class: "stack", style: { gap: "8px" } });
  const noteHost = h("div");

  const copyBtn = h("button", { class: "btn ghost sm", type: "button" }, "Copiar endereco");
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(info.server_url || "");
      toast("Endereco copiado", "ok");
    } catch {
      toast("Nao foi possivel copiar", "bad");
    }
  });

  const root = h("div", { class: "stack" },
    h("div", { class: "card" },
      h("div", { class: "card-body stack" },
        h("div", { class: "row between", style: { alignItems: "flex-start" } },
          h("div", null,
            h("b", null, "Extensao do Vocalis Call"),
            h("div", { class: "dim", style: { fontSize: "12px" } },
              "Baixe aqui para receber as ligacoes, gravar os resultados e responder quem chamou.")),
          h("a", { class: "btn primary", href: "/api/app/extension/download" },
            h("span", { html: icon("download", 15) }), "Baixar extensao")),

        h("div", { class: "stack", style: { gap: "10px", marginTop: "4px" } },
          step(1, "Baixe o zip", "O arquivo ja vem apontando para este painel."),
          step(2, "Abra chrome://extensions", "Ligue o modo desenvolvedor e clique em Carregar sem compactacao."),
          step(3, "Escolha a pasta extraida", "O Chrome mostra o icone do Vocalis Call na barra."),
          step(4, "Entre no painel lateral", "Use o mesmo e-mail e senha desta conta e deixe o WhatsApp Web aberto.")),

        h("div", { class: "field", style: { marginTop: "6px" } },
          h("label", null, "Endereco que a extensao vai usar"),
          h("div", { class: "row between", style: { gap: "10px" } },
            serverValue,
            h("div", { class: "row", style: { gap: "8px" } },
              copyBtn,
              h("a", { class: "btn ghost sm", href: "/api/app/extension/download", target: "_blank", rel: "noopener" }, "Baixar de novo"))),
          h("span", { class: "hint" },
            "Este e o mesmo endereco do painel. Se voce trocar de servidor, baixe a extensao de novo por aqui.")),
      )),

    h("div", { class: "grid c2", style: { alignItems: "start" } },
      h("section", { class: "card" },
        h("div", { class: "card-body stack" },
          h("div", { class: "row between" },
            h("b", null, "WhatsApp conectado"),
            h("span", { class: "pill", id: "ext-count" }, "0 numeros")),
          numbersHost)),

      h("section", { class: "card" },
        h("div", { class: "card-body stack" },
          h("b", null, "O que a extensao faz"),
          h("div", { class: "dim", style: { fontSize: "12.5px", lineHeight: "1.55" } },
            "Disca a fila das campanhas e das ligacoes avulsas, toca o audio da ligacao, grava o resultado, ",
            "manda mensagem/audio/PDF para quem foi chamado e voltou a falar, e envia o heartbeat que ",
            "mantem o painel com os dados atualizados."),
          h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
            h("span", { class: "pill ok" }, "Ligacoes"),
            h("span", { class: "pill ok" }, "Resultados"),
            h("span", { class: "pill ok" }, "Resposta automatica"))))),

    noteHost,
  );

  mount(view, root);

  function paintNumbers() {
    const list = info.numbers || [];
    numbersHost.replaceChildren(
      ...(list.length
        ? list.map((n) => h("div", { class: "row between", style: { gap: "10px", padding: "8px 0", borderBottom: "1px solid var(--line)" } },
          h("div", { style: { minWidth: 0 } },
            h("div", { style: { fontSize: "13px", fontWeight: 600 } }, n.wa_name || n.label || "WhatsApp"),
            h("div", { class: "dim", style: { fontSize: "11.5px" } },
              (n.phone ? fmt.phone(n.phone) + " - " : "") + "visto " + ago(n.last_seen))),
          h("div", { class: "row", style: { gap: "6px" } },
            n.inbound_hook ? pill("Ouvindo mensagens", "ok") : pill("Sem gancho", "warn"),
            statusPill(n.status))))
        : [h("div", { class: "dim", style: { fontSize: "12.5px" } },
            "Nenhum WhatsApp conectado ainda. Baixe a extensao, abra o painel lateral e entre nesta conta.")]),
    );
    document.getElementById("ext-count").textContent =
      list.length === 1 ? "1 numero" : list.length + " numeros";

    if (info.persistent_data === true) {
      noteHost.replaceChildren(
        h("section", { class: "card" },
          h("div", { class: "card-body stack", style: { gap: "6px" } },
            h("b", null, "Onde os dados ficam guardados"),
            h("div", { class: "dim", style: { fontSize: "12.5px", lineHeight: "1.55" } },
              "Contatos, ligacoes, historico e mensagens ficam num banco Postgres (Supabase), ",
              "e os audios/PDFs num bucket privado. Nada se perde quando o servidor reinicia."),
            h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
              h("span", { class: "pill ok" }, "Banco: Postgres"),
              h("span", { class: "pill ok" }, info.files === "supabase" ? "Arquivos: Supabase" : "Arquivos: disco")))));
    } else if (info.persistent_disk === false) {
      noteHost.replaceChildren(
        h("section", { class: "card" },
          h("div", { class: "card-body stack", style: { gap: "6px" } },
            h("b", null, "Onde os dados ficam guardados"),
            h("div", { class: "dim", style: { fontSize: "12.5px", lineHeight: "1.55" } },
              "Este endereco roda no Vercel: ele nao mantem arquivos entre reinicios. Contatos importados, ",
              "ligacoes e historico podem sumir quando a instancia reinicia. Para guardar tudo de forma ",
              "permanente, rode o server.py numa maquina com disco (ou numa hospedagem com volume) e baixe ",
              "a extensao por esse endereco - ela passa a mandar os dados para o servidor certo."))));
    } else {
      noteHost.replaceChildren();
    }
  }

  async function load() {
    try {
      const data = await get("/app/extension/info");
      if (!alive) return;
      info = data || info;
      serverValue.textContent = info.server_url || "-";
      paintNumbers();
    } catch (err) {
      if (!alive) return;
      numbersHost.replaceChildren(
        h("div", { class: "dim", style: { fontSize: "12.5px" } }, err.message || "Nao foi possivel carregar."));
    }
  }

  await load();
  const stop = poll(load, 8000);
  return () => { alive = false; stop && stop(); };
}
