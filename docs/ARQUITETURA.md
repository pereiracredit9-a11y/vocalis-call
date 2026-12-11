# Arquitetura do Vocalis Call

## Visão geral

```
┌──────────────────┐        HTTP/JSON        ┌───────────────────────────────┐
│  Painel (web/)   │ ──────────────────────► │  server.py (stdlib, 1 processo)│
│  SPA sem build   │ ◄────────────────────── │  ~40 rotas /api/*              │
└──────────────────┘                          │                               │
┌──────────────────┐   protocolo do worker    │  app/core.py  (banco, auth)   │
│ Extensão (MV3)   │ ◄──────────────────────► │  app/*_api.py (domínios)      │
│ sidepanel + WA   │                          └───────────────┬───────────────┘
└──────────────────┘                                          │
┌──────────────────┐                                          ▼
│ sim_worker.py    │                              SQLite (data/ligzap.db)
└──────────────────┘                              uploads (data/uploads/)
```

## Decisões

**Zero dependências no núcleo.** O servidor é `ThreadingHTTPServer` + `sqlite3` + `hmac`/`hashlib`.
Motivo: roda em qualquer máquina com Python, sem build, sem surpresa de versão. A única
dependência opcional é `pg8000` (Python puro), usada quando o banco é Postgres — em produção no
Vercel, onde disco local não persiste.

**Banco trocável.** Todas as consultas são escritas no dialeto do SQLite e `app/pgdb.py`
traduz na execução quando `LIGZAP_DATABASE_URL` existe. Nenhum módulo de domínio sabe qual
banco está por baixo; `core.local_date`/`core.local_hour` resolvem o fuso dos dois lados.

**Fila por pull, não por push.** O worker (extensão ou simulador) chama `claim`, executa a
ligação e devolve `state`/`result`. Isso deixa o worker sem estado, sobrevive a reload da
extensão e permite vários números em paralelo sem o servidor abrir conexão com ninguém.

**Sessão dupla.** O painel usa Bearer do usuário; a extensão também recebe um Bearer do mesmo
usuário em `/api/extension/login`. O servidor não guarda "sessão de extensão" separada — o
token é o mesmo tipo, então revogar a senha derruba os dois.

**Resultado é a unidade.** Cada ligação termina em um dos oito resultados
(`listened`, `partial`, `answered`, `no_answer`, `busy`, `not_on_whatsapp`, `talked`,
`hangup_panel`). Tudo é derivado disso: última interação do contato, mensagem de retorno,
relatório, CRM.

## Banco

| tabela | papel |
|---|---|
| `users`, `sessions`, `settings` | conta, autenticação e configuração de voz |
| `numbers` | WhatsApp que disca (`offline/qr/connecting/open/blocked`) |
| `lists`, `contacts` | base, com `vars` em JSON (colunas da planilha) |
| `audios` | arquivo ou TTS, com duração medida no servidor |
| `campaigns` | configuração + regras de mensagem por resultado |
| `jobs` | uma linha por contato×campanha, com todo o ciclo |
| `calls` | histórico consolidado (usado por relatórios e CRM) |
| `outbox` | mensagens pós-ligação pendentes de envio |
| `events` | trilha de auditoria leve |

## Ciclo de uma ligação

```
start  -> cria jobs queued (um por contato)
worker -> claim        (job: contact, audio, ring_ms, post_rules, live)
worker -> state ringing
worker -> state answered  ── painel pode pedir hangup a qualquer momento
worker -> result (result, ring_ms, listened_ms, audio_ms)
servidor: job done -> calls -> contacts.last_result -> outbox (mensagem da regra) -> events
```

`requeue:true` devolve para a fila quando o resultado foi `no_answer`/`busy` e ainda há tentativa.

## Segurança

- Senhas em scrypt (`n=2^14`), comparação em tempo constante, hash-dummy para e-mail inexistente.
- Token de sessão aleatório de 32 bytes, validado no banco a cada requisição.
- Toda rota `/api/app/*` filtra por `user_id` do token: não existe acesso cruzado por id.
- Upload limitado a 20 MB e a extensões de áudio; nome de arquivo é gerado, nunca vem do cliente.
- Nenhum dado do usuário é renderizado com `innerHTML` no painel (`h()` cria nós).

## Limites conhecidos

- Webhook e envio real das mensagens da `outbox` ficam para o worker/CRM externo.
- TTS offline gera um tom de demonstração; com chave configurada ele tenta o provedor real.
- Chamada real depende do WhatsApp Web + WPPConnect na extensão; o simulador cobre o resto.
