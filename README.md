# Vocalis Call — ligações pelo WhatsApp

Clone funcional do LigZap, reconstruído do zero: painel próprio, motor de fila,
extensão do Chrome e um worker simulado para rodar a demonstração sem WhatsApp.

```
ligzap/
  server.py            servidor HTTP (stdlib, sem pip)
  seed.py              conta demo + dados realistas
  app/                 APIs (core + módulos por domínio)
  web/                 painel (HTML/CSS/JS sem build)
  extension/           extensão MV3 (side panel + WhatsApp Web)
  tools/sim_worker.py  worker simulado (o "WhatsApp" de mentira)
  docs/                arquitetura, bugs do original, extensão
  data/                banco SQLite e uploads
```

## Rodar

```powershell
cd ligzap
py seed.py                 # cria demo@vocalis.app / demo123 e os dados de exemplo
py server.py               # http://127.0.0.1:8787
```

Em outro terminal, para ver a fila andando:

```powershell
py tools/sim_worker.py --speed 4
```

## O que já funciona

- Login/registro, conta demo pronta e acesso completo (a plataforma não tem planos nem teto de volume).
- Números de WhatsApp com fluxo de QR e ações de conexão (consumidas pelo worker).
- Contatos com listas, variáveis, importação de CSV.
- Áudios: upload, geração por IA (modo offline gera um WAV de demonstração) e gravação pelo microfone direto no painel.
- Campanhas: áudio ou ao vivo, janela, dias, intervalo, limite diário, regras de mensagem por resultado.
- Motor de fila: claim, heartbeat, state, result, recording, requeue.
- Painel: visão geral ao vivo com placar do dia, números, campanhas, ligar agora, contatos, áudios, CRM, relatórios, conta.
- Extensão MV3: side panel com abas, configuração em 4 etapas, login, heartbeat, claim, chamada com áudio e hangup.
- Gravações: as duas pontas separadas (contato e operador/áudio) mais a faixa misturada, tocadas no painel.
- Transcrição opcional: provedor compatível com `/audio/transcriptions` configurado em Conta.

## Score de ligação

O placar do dia cruza três sinais em uma nota de 0 a 100: taxa de atendimento (50%),
audição completa (30%) e conclusão da fila (20%). Ao lado dele ficam as ligações
feitas e as não feitas (na fila ou encerradas sem concluir).

## Gravação e transcrição

A gravação vem ligada por padrão em cada campanha (`record_audio`). O Discador do
painel lateral também tem a chave "Gravar as ligações". Quando a ligação termina, a
extensão envia as duas faixas em PCM int16 16 kHz; o servidor grava a mistura e as
pontas separadas em `data/uploads/recordings` e o painel toca no detalhe da ligação.

Para ver o que o contato respondeu por escrito, configure em **Conta** uma URL
compatível com `/audio/transcriptions` (OpenAI, Groq, Whisper local) e o modelo.
Sem provedor configurado, o player continua funcionando e a transcrição fica
desligada.

## Contrato

`CONTRATO.md` descreve todas as rotas e o payload do worker — o mesmo contrato que a extensão usa.

## Deploy

Dois destinos, um repositório:

- **Painel + API no Vercel** — `vercel.json` monta o painel estático (`web/`) e
  publica `api/index.py`, que reaproveita o mesmo roteador do `server.py`. O
  rewrite manda `/api/*` para a função e devolve o caminho original em `__p`.
- **Banco e arquivos — Supabase** (`vocalis-call`, região us-east-1):
  - `LIGZAP_DATABASE_URL` = `postgresql://postgres.<ref>:<senha>@aws-2-us-east-1.pooler.supabase.com:6543/postgres`
    (transaction pooler: é o endereço IPv4, obrigatório para o Vercel).
  - `LIGZAP_SUPABASE_URL`, `LIGZAP_SUPABASE_KEY` (service role) e
    `LIGZAP_SUPABASE_BUCKET=vocalis` guardam áudios, PDFs e gravações.
  - Sem essas variáveis o projeto roda em SQLite + disco, como antes.

O mesmo código fala SQLite e Postgres: `app/pgdb.py` traduz o dialeto na hora da
execução (`?` → `%s`, `INSERT OR IGNORE/REPLACE`, `RETURNING id`, `date()` com
fuso, `LIKE` → `ILIKE`, DDL). Por isso nenhuma consulta precisou ser reescrita.

```powershell
# migrar o banco local e os uploads para o Supabase (idempotente)
py tools/migrate_to_supabase.py

# publicar a configuração no Vercel
vercel env add LIGZAP_DATABASE_URL production
vercel --prod
```

`GET /api/health` informa `storage.database` (`postgres`/`sqlite`) e
`storage.files` (`supabase`/`local`), e a página **Extensão** mostra onde os dados
estão guardados.

Comandos usados:

```powershell
gh repo create vocalis-call --public --source=. --remote=origin --push
vercel link --yes
vercel --prod
```

Para uma instalação só local, `py server.py` continua sendo o caminho.

