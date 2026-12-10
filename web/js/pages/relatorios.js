/* Relatorios — periodo, campanha, KPIs, serie diaria, resultado, campanha e hora. */

import { get, h, mount, fmt, kpi, emptyState, bar, areaChart, resultPill, toast, icon } from "../core.js";
import { openCallDetail } from "../calls.js";

const PERIODS = [
  { key: 7, label: "7 dias" },
  { key: 30, label: "30 dias" },
  { key: 90, label: "90 dias" },
  { key: 0, label: "Personalizado" },
];

const TONES = ["a", "b", "c", "d"];

function pad(n) { return String(n).padStart(2, "0"); }
function isoToday() { return new Date().toISOString().slice(0, 10); }
function isoShift(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
function dayLabel(day) {
  if (!day || day.length < 10) return "—";
  return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}
function hourLabel(hour) { return `${pad(hour)}h`; }
function rate(part, whole) { return whole ? (Number(part || 0) / Number(whole)) * 100 : 0; }
function pct(value, digits = 0) { return `${fmt.num(value, digits)}%`; }

function csvCell(value) {
  const s = String(value === null || value === undefined ? "" : value);
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function render(view, ctx) {
  const state = {
    period: 30,
    campaignId: "",
    customFrom: "",
    customTo: "",
    data: null,
    seq: 0,
  };

  let campaigns = [];
  try {
    const res = await get("/app/campaigns");
    campaigns = (res && res.campaigns) || [];
  } catch {
    campaigns = [];
  }

  // ---------------------------------------------------------------- datas
  function range() {
    if (state.period === 0) {
      const today = isoToday();
      let from = state.customFrom || isoShift(29);
      let to = state.customTo || today;
      if (from > to) [from, to] = [to, from];
      return { from, to };
    }
    return { from: isoShift(state.period - 1), to: isoToday() };
  }

  function campaignLabel() {
    if (!state.campaignId) return "Todas as campanhas";
    const found = campaigns.find((c) => String(c.id) === String(state.campaignId));
    return found ? found.name : `Campanha #${state.campaignId}`;
  }

  // ---------------------------------------------------------------- filtros
  const segButtons = PERIODS.map((p) => h("button", {
    class: `seg-btn ${state.period === p.key ? "on" : ""}`,
    onClick: () => {
      state.period = p.key;
      segButtons.forEach((btn, i) => btn.classList.toggle("on", PERIODS[i].key === state.period));
      customRow.style.display = state.period === 0 ? "" : "none";
      reload();
    },
  }, p.label));

  const fromInput = h("input", {
    class: "input", type: "date", value: state.customFrom || isoShift(29),
    onChange: (e) => { state.customFrom = e.target.value; if (state.period === 0) reload(); },
  });
  const toInput = h("input", {
    class: "input", type: "date", value: state.customTo || isoToday(),
    onChange: (e) => { state.customTo = e.target.value; if (state.period === 0) reload(); },
  });

  const customRow = h("div", { class: "field", style: { display: state.period === 0 ? "" : "none" } },
    h("label", null, "Intervalo"),
    h("div", { class: "row", style: { gap: "8px" } },
      fromInput,
      h("span", { class: "dim" }, "a"),
      toInput,
    ),
  );

  const campaignSelect = h("select", {
    class: "select",
    onChange: (e) => { state.campaignId = e.target.value; reload(); },
  },
    h("option", { value: "" }, "Todas as campanhas"),
    ...campaigns.map((c) => h("option", { value: String(c.id) }, c.name || `Campanha #${c.id}`)),
  );

  const rangeHint = h("div", { class: "dim", style: { fontSize: "12px", paddingBottom: "10px" } }, "");

  const exportBtn = h("button", { class: "btn", onClick: () => exportCsv() },
    h("span", { html: icon("download", 15) }), "Exportar CSV");

  const filterBar = h("div", { class: "card" },
    h("div", {
      class: "card-body",
      style: { display: "flex", gap: "16px", alignItems: "flex-end", flexWrap: "wrap" },
    },
      h("div", { class: "field" },
        h("label", null, "Periodo"),
        h("div", { class: "seg" }, segButtons),
      ),
      customRow,
      h("div", { class: "field", style: { minWidth: "210px" } },
        h("label", null, "Campanha"),
        campaignSelect,
      ),
      h("div", { class: "spacer" }),
      rangeHint,
    ),
  );

  const content = h("div", { class: "stack" });

  mount(view,
    h("div", { class: "page-head" },
      h("div", null,
        h("h2", null, "Relatorios"),
        h("p", null, "Resultado por dia, campanha, horario e desfecho de cada ligacao no periodo escolhido."),
      ),
      h("div", { class: "actions" }, exportBtn),
    ),
    h("div", { class: "stack" }, filterBar, content),
  );

  // ---------------------------------------------------------------- dados
  async function reload() {
    const my = ++state.seq;
    const { from, to } = range();
    rangeHint.textContent = "Carregando...";
    try {
      const data = await get("/app/reports", { from, to, campaign_id: state.campaignId });
      if (my !== state.seq) return;
      state.data = data;
      rangeHint.textContent = `${dayLabel(data.from)} a ${dayLabel(data.to)}`;
      exportBtn.disabled = !(data.totals && data.totals.calls);
      paint();
    } catch (err) {
      if (my !== state.seq) return;
      rangeHint.textContent = "";
      mount(content, h("div", { class: "card" },
        emptyState(icon("chart"), "Nao foi possivel carregar", err.message || String(err))));
    }
  }

  // ---------------------------------------------------------------- pintura
  function paint() {
    const data = state.data;
    if (!data) return;
    const totals = data.totals || {};
    const calls = Number(totals.calls || 0);

    if (!calls) {
      mount(content, h("div", { class: "card" },
        emptyState(
          icon("chart"),
          "Sem ligacoes no periodo",
          "Nenhuma chamada registrada entre " + dayLabel(data.from) + " e " + dayLabel(data.to) + ". Amplie o periodo ou escolha outra campanha.",
          h("button", {
            class: "btn primary",
            onClick: () => {
              state.period = 90;
              segButtons.forEach((btn, i) => btn.classList.toggle("on", PERIODS[i].key === 90));
              customRow.style.display = "none";
              reload();
            },
          }, "Ver 90 dias"),
        )));
      return;
    }

    const answeredRate = rate(totals.answered, calls);
    const listenedRate = rate(totals.listened, calls);

    const kpiGrid = h("div", { class: "grid c4" },
      kpi({ label: "Ligacoes", value: fmt.num(calls), foot: `${fmt.num(totals.answered)} atendidas` }),
      kpi({ label: "Taxa de atendimento", value: pct(answeredRate, 1), foot: `${fmt.num(totals.answered)} de ${fmt.num(calls)} ligacoes` }),
      kpi({ label: "Audicao completa", value: pct(listenedRate, 1), foot: `${fmt.num(totals.listened)} ouviram ate o fim` }),
      kpi({
        label: "Toque medio",
        value: totals.avg_ring_ms ? fmt.dur(totals.avg_ring_ms) : "—",
        foot: totals.avg_listened_ms ? `audicao media ${fmt.dur(totals.avg_listened_ms)}` : "tempo ate atender",
      }),
    );

    // serie diaria ------------------------------------------------------
    const byDay = data.by_day || [];
    const values = byDay.map((d) => Number(d.calls || 0));
    const labels = byDay.map((d, i) => {
      const every = Math.max(1, Math.ceil(byDay.length / 6));
      return i % every === 0 || i === byDay.length - 1 ? dayLabel(d.day) : "";
    });
    const chartCard = h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Ligacoes por dia"),
          h("div", { class: "sub" }, `${dayLabel(data.from)} a ${dayLabel(data.to)}`),
        ),
        h("div", { class: "actions" },
          h("div", { class: "legend" },
            h("span", null, h("i", { style: { background: "var(--accent)" } }), "ligacoes por dia"),
            h("span", { class: "dim" }, `${fmt.num(totals.answered)} atendidas no periodo`),
          ),
        ),
      ),
      h("div", { class: "card-body" },
        h("div", { html: areaChart(values, labels, { h: 200 }) }),
      ),
    );

    // por resultado ------------------------------------------------------
    const byResult = data.by_result || [];
    const resultMax = Math.max(1, ...byResult.map((r) => Number(r.count || 0)));
    const resultCard = h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Por resultado"),
          h("div", { class: "sub" }, "todos os desfechos no periodo"),
        ),
      ),
      h("div", { class: "card-body", style: { display: "grid", gap: "10px" } },
        byResult.map((r) => {
          const count = Number(r.count || 0);
          return h("div", { class: "result-row", style: { padding: "4px 0", gap: "12px" } },
            h("div", { style: { width: "164px", flex: "none" } }, resultPill(r.result)),
            h("div", { style: { flex: "1", minWidth: "40px" } }, bar(count, { max: resultMax })),
            h("div", {
              class: "num right",
              style: { width: "54px", fontVariantNumeric: "tabular-nums", fontWeight: 600 },
            }, fmt.num(count)),
            h("div", { class: "dim right", style: { width: "48px", fontSize: "12px" } },
              pct(rate(count, calls), 0)),
          );
        }),
      ),
    );

    // por campanha -------------------------------------------------------
    const byCampaign = data.by_campaign || [];
    const campaignCard = h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Por campanha"),
          h("div", { class: "sub" }, `${byCampaign.length} campanha(s) com ligacoes`),
        ),
      ),
      h("div", { class: "table-wrap" },
        h("table", { class: "data" },
          h("thead", null,
            h("tr", null,
              h("th", null, "Campanha"),
              h("th", { class: "right" }, "Ligacoes"),
              h("th", { class: "right" }, "Atendidas"),
              h("th", { class: "right" }, "Taxa"),
            )),
          h("tbody", null,
            byCampaign.length ? byCampaign.map((c) => h("tr", null,
              h("td", null, h("div", { class: "row", style: { gap: "10px" } },
                h("div", {
                  class: `avatar sm tone-${TONES[Number(c.id) % 4]}`,
                  style: { fontSize: "10px" },
                }, fmt.initials(c.name)),
                h("span", { class: "truncate", style: { fontWeight: 600 } }, c.name || `Campanha #${c.id}`),
              )),
              h("td", { class: "right num" }, fmt.num(c.calls)),
              h("td", { class: "right num" }, fmt.num(c.answered)),
              h("td", { class: "right" },
                h("span", { class: "pill ok" }, h("i", { class: "dot" }), pct(rate(c.answered, c.calls), 0))),
            )) : h("tr", null,
              h("td", { colspan: "4" },
                h("div", { class: "dim center", style: { padding: "20px 0" } }, "Sem campanhas com ligacoes no periodo."))),
          ),
        ),
      ),
    );

    // por hora -----------------------------------------------------------
    const byHour = data.by_hour || [];
    const hourMax = Math.max(1, ...byHour.map((x) => Number(x.calls || 0)));
    const peak = byHour.reduce((best, cur) => (Number(cur.calls) > Number(best.calls) ? cur : best), byHour[0] || { hour: 0, calls: 0 });
    const hourCard = h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Por hora"),
          h("div", { class: "sub" },
            peak && Number(peak.calls) > 0
              ? `pico as ${hourLabel(peak.hour)} com ${fmt.num(peak.calls)} ligacoes`
              : "sem ligacoes no periodo"),
        ),
      ),
      h("div", { class: "card-body" },
        h("div", {
          style: {
            display: "flex", alignItems: "flex-end", gap: "4px",
            height: "132px", padding: "4px 0",
          },
        },
          byHour.map((x) => {
            const value = Number(x.calls || 0);
            const isPeak = value > 0 && value === Number(peak.calls);
            return h("div", {
              title: `${hourLabel(x.hour)} — ${fmt.num(value)} ligacoes`,
              style: {
                flex: "1", height: "100%", display: "flex",
                alignItems: "flex-end", justifyContent: "center",
              },
            },
              h("div", {
                style: {
                  width: "100%", maxWidth: "26px",
                  height: `${(value / hourMax) * 100}%`,
                  minHeight: value ? "3px" : "0",
                  borderRadius: "5px 5px 2px 2px",
                  background: isPeak ? "var(--accent)" : value ? "rgba(59,130,246,.28)" : "transparent",
                },
              }),
            );
          }),
        ),
        h("div", { style: { display: "flex", gap: "4px", marginTop: "8px" } },
          byHour.map((x, i) => h("div", {
            style: {
              flex: "1", textAlign: "center", fontSize: "10px",
              color: "var(--text-3)",
            },
          }, i % 3 === 0 || i === 23 ? String(x.hour) : "")),
        ),
      ),
    );

    mount(content,
      kpiGrid,
      chartCard,
      h("div", { class: "grid c2" }, resultCard, campaignCard),
      buildCallsCard(),
      hourCard,
    );
  }

  // ---------------------------------------------------------------- ligacoes
  function buildCallsCard() {
    const listBody = h("div", { class: "card-body" }, h("div", { class: "dim", style: { padding: "8px 0" } }, "Carregando ligações…"));
    const count = h("div", { class: "sub" }, "");
    const card = h("div", { class: "card card-calls" },
      h("div", { class: "card-head" },
        h("div", null,
          h("h3", null, "Ligações do período"),
          count),
        h("div", { class: "spacer" }),
        h("div", { class: "hint-line" }, "clique para ouvir a gravação")),
      listBody);
    loadCalls(listBody, count);
    return card;
  }

  async function loadCalls(listBody, count) {
    const { from, to } = range();
    try {
      const data = await get("/app/calls", { from, to, campaign_id: state.campaignId, limit: 30 });
      const calls = data.calls || [];
      const totals = data.totals || {};
      count.textContent = `${fmt.num(totals.calls)} ligações · ${fmt.num(totals.recorded)} com gravação`;
      if (!calls.length) {
        listBody.replaceChildren(h("div", { class: "dim center", style: { padding: "18px 0" } },
          "Nenhuma ligação no período."));
        return;
      }
      listBody.replaceChildren(h("div", { class: "call-list" },
        calls.map((call) => {
          const contact = call.contact || {};
          return h("button", {
            class: "call-row",
            type: "button",
            onClick: () => openCallDetail(call.id),
          },
            h("div", { class: "avatar sm tone-c" }, fmt.initials(contact.name, contact.phone)),
            h("div", { class: "call-row-main" },
              h("strong", null, contact.name || fmt.phone(contact.phone)),
              h("span", { class: "dim" },
                `${fmt.phone(contact.phone)} · ${(call.campaign && call.campaign.name) || "Avulsa"} · ${fmt.datetime(call.ended_at)}`)),
            h("div", { class: "call-row-tags" },
              resultPill(call.result),
              call.has_recording
                ? h("span", { class: "pill ok", title: "Com gravação" }, h("i", { class: "dot" }),
                  fmt.dur(call.recording && call.recording.duration_ms))
                : h("span", { class: "pill idle" }, h("i", { class: "dot" }), "sem áudio"),
              call.has_transcript ? h("span", { class: "pill info" }, h("i", { class: "dot" }), "texto") : null),
            h("span", { class: "call-row-play", html: icon("play", 16) }));
        })));
    } catch (err) {
      listBody.replaceChildren(h("div", { class: "dim center", style: { padding: "18px 0" } },
        err.message || "Não foi possível carregar as ligações."));
    }
  }

  // ---------------------------------------------------------------- CSV
  function exportCsv() {
    const data = state.data;
    const totals = data && data.totals;
    if (!data || !totals || !Number(totals.calls)) {
      toast("Nada para exportar", { kind: "warn" });
      return;
    }
    const rows = [];
    rows.push(["Relatorio Vocalis Call"]);
    rows.push(["Periodo", `${data.from} a ${data.to}`]);
    rows.push(["Campanha", campaignLabel()]);
    rows.push([]);
    rows.push(["Totais"]);
    rows.push(["Ligacoes", "Atendidas", "Ouviram tudo", "Toque medio (ms)", "Audicao media (ms)"]);
    rows.push([totals.calls, totals.answered, totals.listened, totals.avg_ring_ms, totals.avg_listened_ms]);
    rows.push([]);
    rows.push(["Por resultado", "Ligacoes"]);
    (data.by_result || []).forEach((r) => rows.push([r.label || r.result, r.count]));
    rows.push([]);
    rows.push(["Por dia", "Ligacoes", "Atendidas"]);
    (data.by_day || []).forEach((d) => rows.push([d.day, d.calls, d.answered]));
    rows.push([]);
    rows.push(["Por campanha", "Ligacoes", "Atendidas"]);
    (data.by_campaign || []).forEach((c) => rows.push([c.name, c.calls, c.answered]));
    rows.push([]);
    rows.push(["Por hora", "Ligacoes"]);
    (data.by_hour || []).forEach((x) => rows.push([hourLabel(x.hour), x.calls]));

    const csv = "\ufeff" + rows.map((row) => row.map(csvCell).join(";")).join("\r\n") + "\r\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = h("a", { href: url, download: `relatorio-${data.from}-a-${data.to}.csv` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
    toast("CSV exportado", { kind: "ok", title: "Relatorio" });
  }

  reload();

  return () => { state.seq++; };
}
