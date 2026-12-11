/* Vocalis Call — boot, casca do painel e rotas.
   Cada pagina vive em /js/pages/*.js e exporta render(view, ctx). */

import { api, state, h, mount, icon, toast, modal, fmt, getToken, setToken, poll, emptyState, router } from "./core.js";

const ROUTES = [
  { path: "/dashboard", label: "Visao geral", icon: "grid", group: "Operacao", title: "Visao geral", sub: "Tudo o que esta acontecendo agora" },
  { path: "/ligar", label: "Ligar agora", icon: "phone", group: "Operacao", title: "Ligar agora", sub: "Uma ligacao avulsa, com audio ou ao vivo" },
  { path: "/campanhas", label: "Campanhas", icon: "megaphone", group: "Operacao", title: "Campanhas", sub: "Listas, audio, janela e regras de retorno" },
  { path: "/avulsos", label: "Avulsos", icon: "user", group: "Operacao", title: "Avulsos", sub: "Ligacoes de um contato so, fora das campanhas" },
  { path: "/respostas", label: "Respostas", icon: "message", group: "Operacao", title: "Responder quem ligou", sub: "Mensagem, audio e PDF automaticos para quem voltou a falar" },
  { path: "/numeros", label: "Numeros", icon: "qr", group: "Base", title: "Numeros", sub: "Conecte o WhatsApp que vai discar" },
  { path: "/contatos", label: "Contatos", icon: "users", group: "Base", title: "Contatos", sub: "Listas, variaveis e importacao de planilha" },
  { path: "/audios", label: "Audios", icon: "waveform", group: "Base", title: "Audios", sub: "Arquivos e vozes geradas por IA" },
  { path: "/crm", label: "CRM", icon: "inbox", group: "Analise", title: "CRM", sub: "Cada contato e o ultimo resultado da ligacao" },
  { path: "/relatorios", label: "Relatorios", icon: "chart", group: "Analise", title: "Relatorios", sub: "Resultado por campanha, dia e horario" },
  { path: "/extensao", label: "Extensao", icon: "download", group: "Sistema", title: "Extensao", sub: "Baixe e conecte o WhatsApp que disca" },
  { path: "/conta", label: "Conta", icon: "gear", group: "Sistema", title: "Conta", sub: "Plano, consumo e chaves" },
];

const LOADERS = {
  "/dashboard": () => import("./pages/dashboard.js"),
  "/ligar": () => import("./pages/ligar.js"),
  "/campanhas": () => import("./pages/campanhas.js"),
  "/avulsos": () => import("./pages/avulsos.js"),
  "/numeros": () => import("./pages/numeros.js"),
  "/respostas": () => import("./pages/respostas.js"),
  "/contatos": () => import("./pages/contatos.js"),
  "/audios": () => import("./pages/audios.js"),
  "/crm": () => import("./pages/crm.js"),
  "/relatorios": () => import("./pages/relatorios.js"),
  "/extensao": () => import("./pages/extensao.js"),
  "/conta": () => import("./pages/conta.js"),
};

// ------------------------------------------------------------------ login
function routePath() { return (location.hash.slice(1) || "/dashboard").split("?")[0]; }

function renderAuth(mode = "login") {
  const app = document.getElementById("app");
  const isLogin = mode === "login";
  document.getElementById("boot")?.classList.add("hide");
  app.className = "";
  mount(app, h("div", { class: "auth-wrap" },
    h("section", { class: "auth-side" },
      h("div", { class: "brand" },
        h("div", { class: "brand-mark", html: icon("phone", 19) }),
        h("div", null, h("div", { class: "brand-name" }, "Vocalis", h("span", null, " Call")),
          h("span", { class: "brand-sub" }, "Ligacoes pelo WhatsApp")),
      ),
      h("h2", null, "Sua lista inteira recebe uma ligacao, nao so uma mensagem."),
      h("p", null, "O Vocalis Call liga pelo WhatsApp, toca o audio quando a pessoa atende e registra o que aconteceu em cada chamada. Depois manda a mensagem certa para cada resultado."),
      h("div", { class: "auth-points" },
        ...[["Ligacao com audio", "Toca o seu audio na hora que atendem e mede ate onde ouviram."],
            ["Ao vivo", "Assuma a chamada e fale direto do painel, com transcricao."],
            ["Resultado por contato", "Oito desfechos registrados, e a mensagem certa em cada um."]]
          .map(([t, d]) => h("div", { class: "auth-point" },
            h("span", { html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m20 6-11 11-5-5"/></svg>' }),
            h("div", null, h("b", null, t), d))),
      ),
      h("p", { class: "dim", style: { fontSize: "12px" } }, "Sem API oficial: as ligacoes saem do seu proprio WhatsApp, conectado por QR Code."),
    ),
    h("section", { class: "auth-main" },
      h("form", { class: "auth-card", onSubmit: (e) => submitAuth(e, isLogin) },
        h("h1", null, isLogin ? "Entrar na sua conta" : "Criar conta"),
        h("p", { class: "sub" }, isLogin ? "Use o e-mail e a senha do Vocalis Call." : "Comeca com uma conta de teste com 200 ligacoes."),
        !isLogin ? h("div", { class: "field" }, h("label", null, "Seu nome"), h("input", { class: "input", name: "name", placeholder: "Como quer ser chamado" })) : null,
        h("div", { class: "field" }, h("label", null, "E-mail"), h("input", { class: "input", name: "email", type: "email", required: true, placeholder: "voce@empresa.com", autocomplete: "email" })),
        h("div", { class: "field" }, h("label", null, "Senha"), h("input", { class: "input", name: "password", type: "password", required: true, minlength: "6", placeholder: "Minimo 6 caracteres", autocomplete: isLogin ? "current-password" : "new-password" })),
        h("div", { class: "auth-err", style: { color: "var(--bad)", fontSize: "12.5px", minHeight: "16px" } }),
        h("button", { class: "btn primary wide", type: "submit" }, isLogin ? "Entrar" : "Criar conta e entrar"),
        h("div", { class: "auth-switch" }, isLogin ? "Ainda nao tem conta? " : "Ja tem conta? ",
          h("a", { onClick: () => renderAuth(isLogin ? "register" : "login") }, isLogin ? "Criar agora" : "Entrar")),
        isLogin ? h("div", { class: "auth-switch dim", style: { fontSize: "12px" } }, "Demo: demo@vocalis.app / demo123") : null,
      )),
  ));
}

async function submitAuth(e, isLogin) {
  e.preventDefault();
  const form = e.target;
  const errEl = form.querySelector(".auth-err");
  const btn = form.querySelector("button[type=submit]");
  errEl.textContent = "";
  btn.disabled = true;
  try {
    const body = {
      email: form.email.value.trim(),
      password: form.password.value,
    };
    if (!isLogin) body.name = form.name?.value || "";
    const data = await api(isLogin ? "/auth/login" : "/auth/register", { method: "POST", body });
    setToken(data.token);
    state.user = data.user;
    await boot(true);
  } catch (err) {
    errEl.textContent = err.message || "Nao foi possivel entrar.";
    btn.disabled = false;
  }
}

// ------------------------------------------------------------------ casca
function buildShell() {
  const app = document.getElementById("app");
  app.className = "app-shell";
  document.getElementById("boot")?.classList.add("hide");
  app.replaceChildren();

  const sidebar = h("aside", { class: "sidebar", id: "sidebar" });
  const topbar = h("header", { class: "topbar", id: "topbar" });
  const view = h("div", { class: "view", id: "view" });
  const zone = h("div", { class: "side-zone", "aria-hidden": "true" }, h("span", { class: "side-grip" }));
  app.append(zone, sidebar, h("main", { class: "main" }, topbar, view));

  // sidebar auto-oculta: aparece quando o mouse encosta na borda esquerda
  let sideTimer = 0;
  const openSide = () => { clearTimeout(sideTimer); app.classList.add("side-open"); };
  const closeSide = () => {
    clearTimeout(sideTimer);
    sideTimer = setTimeout(() => app.classList.remove("side-open"), 240);
  };
  zone.addEventListener("mouseenter", openSide);
  sidebar.addEventListener("mouseenter", openSide);
  sidebar.addEventListener("mouseleave", closeSide);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") app.classList.remove("side-open");
  });

  const groups = [...new Set(ROUTES.map((r) => r.group))];
  const u = state.user || {};
  sidebar.replaceChildren(
    h("div", { class: "brand" },
      h("div", { class: "brand-mark", html: icon("phone", 19) }),
      h("div", null, h("div", { class: "brand-name" }, "Vocalis", h("span", null, " Call")),
        h("span", { class: "brand-sub" }, "Ligacoes pelo WhatsApp")),
    ),
    ...groups.map((g) => h("div", { class: "nav-group" },
      h("div", { class: "nav-label" }, g),
      ...ROUTES.filter((r) => r.group === g).map((r) => h("div", {
        class: `nav-item ${state.route === r.path ? "active" : ""}`,
        dataset: { route: r.path },
        onClick: () => { location.hash = "#" + r.path; sidebar.classList.remove("open"); app.classList.remove("side-open"); },
      }, h("span", { html: icon(r.icon) }), r.label)),
    )),
    h("div", { class: "sidebar-foot" },
      h("div", { class: "side-card" },
        h("span", { class: "side-card-icon", html: icon("bolt", 16) }),
        h("b", null, "Pronto para ligar?"),
        "Seu numero conectado e o audio escolhido. E so disparar a proxima campanha.",
        h("a", { class: "btn sm side-card-btn", href: "#/ligar" },
          h("span", { html: icon("phone", 13) }), "Ligar agora"),
      ),
      h("div", { class: "side-user", onClick: () => { location.hash = "#/conta"; } },
        h("div", { class: "avatar tone-a" }, fmt.initials(u.name || u.email || "L")),
        h("div", { style: { minWidth: 0 } },
          h("div", { class: "truncate", style: { fontSize: "13px", fontWeight: 600 } }, u.name || u.email || "Conta"),
          h("div", { class: "dim truncate", style: { fontSize: "11.5px" } }, u.email || "")),
      ),
    ),
  );

  const meta = ROUTES.find((r) => r.path === routePath()) || ROUTES[0];
  topbar.replaceChildren(
    h("button", { class: "btn ghost icon", onClick: () => sidebar.classList.toggle("open"), style: { display: "none" }, "aria-label": "Menu" }, h("span", { html: icon("grid", 16) })),
    h("div", null,
      h("div", { class: "crumb" }, "Vocalis Call  /  " + meta.group),
      h("h1", null, meta.title),
    ),
    h("div", { class: "topbar-spacer" }),
    h("div", { class: "topbar-live", id: "live-chip" }, h("i", { class: "dot on" }), "worker pronto"),
    h("button", { class: "btn ghost sm", onClick: async () => {
        await api("/auth/logout", { method: "POST" }).catch(() => {});
        setToken(""); state.user = null; location.hash = "#/login"; renderAuth("login");
      } }, h("span", { html: icon("logout", 14) }), "Sair"),
  );
  if (window.innerWidth <= 900) topbar.querySelector(".btn.icon").style.display = "";
}

async function refreshLiveChip() {
  try {
    const d = await api("/app/dashboard/summary");
    state.live = !!d.worker_online;
    const chip = document.getElementById("live-chip");
    if (chip) {
      chip.replaceChildren(h("i", { class: `dot ${d.worker_online ? "on" : "warn"}` }),
        d.worker_online ? `${d.numbers_online || 0} numero(s) online` : "sem worker");
    }
  } catch { /* silencioso */ }
}

// ------------------------------------------------------------------ boot
async function boot(force = false) {
  const token = getToken();
  if (!token) { renderAuth("login"); return; }
  try {
    const me = await api("/auth/me");
    state.user = me.user;
    state.account = me;
  } catch {
    renderAuth("login");
    return;
  }
  if (!location.hash || location.hash === "#/login") location.hash = "#/dashboard";
  buildShell();

  registerRoutes();
  routerStart();
  refreshLiveChip();
  setInterval(refreshLiveChip, 6000);
}

// registro efetivo (separado para o router do core achar as paginas)
function registerRoutes() {
  for (const r of ROUTES) {
    router.register(r.path, async () => {
      try {
        const mod = await LOADERS[r.path]();
        return mod;
      } catch (err) {
        return { render: (v) => mount(v, emptyState(null, "Pagina indisponivel", String(err.message || err))) };
      }
    }, r);
  }
}
function routerStart() {
  window.addEventListener("hashchange", () => {
    const meta = ROUTES.find((x) => x.path === routePath());
    if (meta) {
      document.querySelector("#topbar h1").textContent = meta.title;
      document.querySelector("#topbar .crumb").textContent = "Vocalis Call  /  " + meta.group;
    }
    document.querySelectorAll(".nav-item[data-route]").forEach((el) => el.classList.toggle("active", el.dataset.route === routePath()));
  });
  router.start();
}

window.addEventListener("DOMContentLoaded", () => boot());
