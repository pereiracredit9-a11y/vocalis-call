/* Vocalis Call - Conta: perfil, consumo, voz/integracoes e saida.
   Usa apenas o design system de ../core.js e de web/css/app.css. */

import { get, post, patch, h, mount, fmt, toast, pill, emptyState, icon, avatar, bar, setToken } from "../core.js";

const PROVIDERS = [
  { id: "offline", label: "Offline (voz de demonstracao)" },
  { id: "openai", label: "OpenAI" },
  { id: "elevenlabs", label: "ElevenLabs" },
  { id: "fish", label: "Fish Audio" },
];

function voiceHint(providerId) {
  return {
    offline: "Sem provedor: audio sintetico gerado no servidor",
    openai: "Ex.: nova, alloy, echo",
    elevenlabs: "Ex.: rachel ou o id da voz",
    fish: "Ex.: default ou o id da voz",
  }[providerId] || "Nome da voz no provedor";
}

function skelPage() {
  return h("div", { class: "card" },
    h("div", { class: "card-body stack" },
      h("div", { class: "skel", style: { height: "28px", width: "240px" } }),
      h("div", { class: "skel", style: { height: "14px", width: "320px" } }),
      h("div", { class: "skel", style: { height: "14px", width: "260px" } }),
      h("div", { class: "skel", style: { height: "64px" } }),
    ),
  );
}

// ------------------------------------------------------------------ cabecalho
function headerCard(conta, onLogout) {
  const u = conta.user || {};
  return h("div", { class: "card" },
    h("div", { class: "card-body" },
      h("div", { class: "row wrap", style: { gap: "16px" } },
        avatar(u.name || u.email, "", "a", "lg"),
        h("div", { style: { minWidth: "0" } },
          h("h2", { style: { margin: "0", fontSize: "21px", letterSpacing: "-.02em" } }, u.name || "Sua conta"),
          h("div", { class: "dim truncate" }, u.email || ""),
          h("div", { class: "row wrap", style: { gap: "8px", marginTop: "9px" } },
            pill("Acesso completo", "ok"),
            pill(`Cliente desde ${u.created_at ? fmt.date(u.created_at) : "-"}`, "idle", false),
          ),
        ),
        h("div", { class: "spacer" }),
        h("button", { class: "btn ghost", onClick: onLogout },
          h("span", { html: icon("logout", 15) }), "Sair da conta"),
      ),
    ),
  );
}

// ------------------------------------------------------------------ consumo
function usageCard(label, value, { max = 0, foot = "", iconName = "grid" } = {}) {
  const limited = Number(max) > 0;
  return h("div", { class: "card kpi" },
    h("div", { class: "row between" },
      h("div", { class: "kpi-label" }, label),
      h("span", { class: "dim", html: icon(iconName, 15) }),
    ),
    h("div", { class: "kpi-value" }, fmt.num(value),
      limited ? h("small", null, ` / ${fmt.num(max)}`) : null),
    limited ? bar(value, { max }) : null,
    foot ? h("div", { class: "kpi-foot" }, foot) : null,
  );
}

// ------------------------------------------------------------------ voz
function voiceCard(conta) {
  const s = conta.settings || {};
  const provider = h("select", { class: "select" },
    PROVIDERS.map((p) => h("option", { value: p.id, selected: (s.tts_provider || "offline") === p.id }, p.label)));

  const key = h("input", {
    class: "input", type: "password", autocomplete: "off",
    placeholder: s.tts_key_set ? "Chave salva - em branco mantem a atual" : "Cole a chave do provedor",
  });
  const voice = h("input", { class: "input", value: s.tts_voice || "", placeholder: voiceHint(s.tts_provider || "offline") });
  const webhook = h("input", { class: "input", type: "url", value: s.webhook || "", placeholder: "https://seu-dominio.com/webhook" });
  provider.addEventListener("change", () => { voice.placeholder = voiceHint(provider.value); });

  const save = h("button", { class: "btn primary", type: "submit" },
    h("span", { html: icon("check", 15) }), "Salvar ajustes");

  const form = h("form", {
    class: "card-body stack",
    onSubmit: async (e) => {
      e.preventDefault();
      const body = {
        tts_provider: provider.value,
        tts_voice: voice.value.trim(),
        webhook: webhook.value.trim(),
      };
      const typedKey = key.value.trim();
      if (typedKey) body.tts_key = typedKey;
      save.disabled = true;
      try {
        const out = await patch("/app/conta", body);
        if (out && out.settings) conta.settings = out.settings;
        key.value = "";
        key.placeholder = conta.settings && conta.settings.tts_key_set
          ? "Chave salva - em branco mantem a atual"
          : "Cole a chave do provedor";
        toast("Preferencias de voz salvas", { kind: "ok" });
      } catch (err) {
        toast(err.message || "Nao foi possivel salvar", { kind: "bad", title: "Conta" });
      } finally {
        save.disabled = false;
      }
    },
  },
    h("div", { class: "grid c2" },
      h("div", { class: "field" },
        h("label", null, "Provedor de voz"), provider,
        h("span", { class: "hint" }, "Offline nao usa chave: gera um audio de demonstracao.")),
      h("div", { class: "field" },
        h("label", null, "Voz"), voice,
        h("span", { class: "hint" }, "Nome da voz dentro do provedor escolhido.")),
    ),
    h("div", { class: "field" },
      h("label", null, "Chave da API"), key,
      h("span", { class: "hint" }, s.tts_key_set
        ? "Existe uma chave salva. Deixe em branco para manter."
        : "A chave fica no servidor e nunca volta para o navegador.")),
    h("div", { class: "field" },
      h("label", null, "Webhook de resultado"), webhook,
      h("span", { class: "hint" }, "Recebe um POST com o desfecho de cada ligacao.")),
    h("div", { class: "row between wrap" },
      h("span", { class: "dim", style: { fontSize: "12px" } }, "A voz muda apenas o audio gerado; as chamadas saem do numero conectado."),
      save),
  );

  return h("div", { class: "card" },
    h("div", { class: "card-head" },
      h("div", null,
        h("h3", null, "Voz e integracoes"),
        h("div", { class: "sub" }, "Provedor de TTS, chave, voz padrao e webhook")),
      h("div", { class: "actions" }, pill(s.tts_key_set ? "chave configurada" : "sem chave", s.tts_key_set ? "ok" : "idle")),
    ),
    form,
  );
}

// ------------------------------------------------------------------ transcricao
function transcriptionCard(conta) {
  const s = conta.settings || {};
  const url = h("input", {
    class: "input", type: "url", value: s.stt_url || "", spellcheck: "false",
    placeholder: "https://api.openai.com/v1/audio/transcriptions",
  });
  const key = h("input", {
    class: "input", type: "password", autocomplete: "off",
    placeholder: s.stt_key_set ? "Chave salva - em branco mantem a atual" : "Cole a chave do provedor",
  });
  const model = h("input", { class: "input", value: s.stt_model || "", placeholder: "whisper-1" });

  const save = h("button", { class: "btn primary", type: "submit" },
    h("span", { html: icon("check", 15) }), "Salvar transcricao");
  const badge = pill(s.stt_ready ? "configurada" : "desligada", s.stt_ready ? "ok" : "idle");

  const form = h("form", {
    class: "card-body stack",
    onSubmit: async (e) => {
      e.preventDefault();
      const body = {
        stt_url: url.value.trim(),
        stt_model: model.value.trim() || "whisper-1",
      };
      const typedKey = key.value.trim();
      if (typedKey) body.stt_key = typedKey;
      save.disabled = true;
      try {
        const out = await patch("/app/conta", body);
        if (out && out.settings) conta.settings = out.settings;
        key.value = "";
        key.placeholder = conta.settings && conta.settings.stt_key_set
          ? "Chave salva - em branco mantem a atual"
          : "Cole a chave do provedor";
        const ready = !!(conta.settings && conta.settings.stt_ready);
        badge.textContent = ready ? "configurada" : "desligada";
        badge.className = "pill " + (ready ? "ok" : "idle");
        toast(ready ? "Transcricao configurada" : "Transcricao desligada", { kind: "ok" });
      } catch (err) {
        toast(err.message || "Nao foi possivel salvar", { kind: "bad", title: "Conta" });
      } finally {
        save.disabled = false;
      }
    },
  },
    h("div", { class: "field" },
      h("label", null, "URL do provedor de fala"), url,
      h("span", { class: "hint" }, "Endpoint compativel com /audio/transcriptions. Deixe em branco para desligar.")),
    h("div", { class: "grid c2" },
      h("div", { class: "field" },
        h("label", null, "Chave da API"), key,
        h("span", { class: "hint" }, "Opcional para provedores locais (Whisper).")),
      h("div", { class: "field" },
        h("label", null, "Modelo"), model,
        h("span", { class: "hint" }, "Padrao whisper-1.")),
    ),
    h("div", { class: "row between wrap" },
      h("span", { class: "dim", style: { fontSize: "12px" } },
        "As duas pontas da gravacao sao transcritas em sequencia: o que o contato falou e o que saiu daqui."),
      save),
  );

  return h("div", { class: "card" },
    h("div", { class: "card-head" },
      h("div", null,
        h("h3", null, "Transcricao das ligacoes"),
        h("div", { class: "sub" }, "Veja por escrito o que o contato respondeu")),
      h("div", { class: "actions" }, badge),
    ),
    form,
  );
}

// ------------------------------------------------------------------ pagina
export async function render(view, ctx) {
  mount(view, skelPage());

  let conta, numbers = null;
  try {
    conta = await get("/app/conta");
    numbers = await get("/app/numbers").catch(() => null);
  } catch (err) {
    toast(err.message || "Nao foi possivel carregar a conta", { kind: "bad", title: "Conta" });
    mount(view, h("div", { class: "card" },
      emptyState(icon("gear", 34), "Nao foi possivel carregar a conta", err.message || String(err),
        h("button", { class: "btn", onClick: () => render(view, ctx) }, "Tentar de novo"))));
    return;
  }

  const u = conta.user || {};
  const usage = conta.usage || {};

  const logout = async () => {
    try {
      await post("/auth/logout", {});
    } catch {
      // a sessao pode ja ter expirado; o efeito local e o mesmo
    }
    setToken("");
    location.hash = "#/login";
    // Recarrega para o app voltar ao login limpo (a casca do painel some).
    location.reload();
  };

  mount(view, h("div", { class: "stack", style: { gap: "18px" } },
    headerCard(conta, logout),
    h("div", { class: "grid c4" },
      usageCard("Numeros", usage.numbers || 0, {
        foot: numbers && numbers.numbers && numbers.numbers.length
          ? "Prontos para discar"
          : "Conecte o WhatsApp que vai discar",
        iconName: "qr",
      }),
      usageCard("Contatos", usage.contacts || 0, {
        foot: "Somando todas as listas",
        iconName: "users",
      }),
      usageCard("Campanhas", usage.campaigns || 0, {
        foot: "Criadas ate hoje",
        iconName: "megaphone",
      }),
      usageCard("Ligacoes (30 dias)", usage.calls_30d || 0, {
        foot: "Sem limite de volume",
        iconName: "phone",
      }),
    ),
    voiceCard(conta),
    transcriptionCard(conta),
  ));
}
