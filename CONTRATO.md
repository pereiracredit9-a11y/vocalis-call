# Vocalis Call — contrato de implementacao

Clone funcional do LigZap (disparo de ligacoes pelo WhatsApp). Sem dependencias externas:
Python da maquina + navegador. Servidor em `server.py`, painel em `web/`, extensao em `extension/`.

## Regras gerais

- Python: stdlib apenas. Nada de pip.
- JS: modulos ES nativos, sem build, sem CDN.
- Todo handler recebe `ctx` (ver `app/core.py`) e devolve `(status, dict|list)`.
- Sucesso: 200 com JSON. Erro: `raise core.HttpError(status, mensagem, codigo)`.
- Autenticacao: `Authorization: Bearer <token>`; rotas com `login=False` sao publicas.
- Banco: SQLite via `core.q/q1/ex/tx`; schema pronto em `core.SCHEMA`.
- Datas em ISO-8601 UTC (`core.now_iso()`).

## Helpers ja prontos em `app/core.py`

```
route(method, pattern, login=True)   # decorator; regex com grupos nomeados (?P<id>\d+)
get/post/patch/delete(pattern)       # atalhos
core.q / q1 / ex / tx                # banco
core.hash_password / verify_password # scrypt
core.create_session / user_from_token
core.log_event(user_id, type, message, **payload)
core.normalize_phone("11 99999-0000") -> "5511999990000"
core.result_label(result)
core.audio_duration_ms(path)         # caminho relativo a data/uploads
core.generate_tone_wav(text, seconds) -> bytes  # TTS offline
core.to_csv(rows, columns) -> str com BOM
core.UPLOAD_DIR                      # salvar arquivos aqui
ctx.user, ctx.user_id, ctx.body, ctx.query, ctx.files, ctx.path_params
```

## Rotas — painel (todas exigem login)

### auth (agent A) — `app/auth_api.py`
```
POST /api/auth/register {name,email,password} -> {token,user}
POST /api/auth/login {email,password}         -> {token,user}
GET  /api/auth/me                             -> {user,usage,license}
POST /api/auth/logout
```
`user` = `{id,email,name,created_at}`. Nunca devolver `pass`.

### conta (agent A) — `app/billing_api.py`
```
GET /api/app/conta  -> {user,usage:{numbers,contacts,campaigns,calls_30d},
                        settings:{tts_provider,tts_voice,webhook,caller_id,stt_url,stt_model,stt_key_set,stt_ready}}
PATCH /api/app/conta {name?,tts_provider?,tts_key?,tts_voice?,webhook?,stt_url?,stt_key?,stt_model?}
```
Grava configuracao de voz em `settings` (tabela pronta). `stt_url` e o endpoint
compativel com `/audio/transcriptions` usado pela transcricao das gravacoes.

### ligacoes (agent A) — `app/calls_api.py`
```
GET  /api/app/calls?from=&to=&campaign_id=&result=&recorded=1&q=&limit=&offset=
     -> {calls:[...],totals:{calls,recorded,transcribed},has_more}
GET  /api/app/calls/<id>                -> {call:{...,recording:{available,duration_ms,rate,tracks}}}
GET  /api/app/calls/<id>/recording?track=mixed|remote|local&token=  -> audio/wav
POST /api/app/calls/<id>/transcribe     -> 202 {call} | 400 stt_not_configured
GET  /api/app/calls/<id>/transcript     -> {id,has_recording,transcript:{status,text,segments}}
```

### numeros (agent A) — `app/numbers_api.py`
```
GET    /api/app/numbers                  -> {numbers:[{id,label,phone,status,qr,connected_at,last_seen,calls_today}],limits:{max}}
POST   /api/app/numbers {label}          -> {number}
DELETE /api/app/numbers/<id>
GET    /api/app/numbers/<id>/qr          -> {qr,status}
POST   /api/app/numbers/<id>/action {action:"connect"|"disconnect"}
```
`qr` e data-URL PNG/SVG (string), `status` em `offline|qr|connecting|open|blocked`.

### contatos (agent C) — `app/contacts_api.py`
```
GET    /api/app/lists                       -> {lists:[{id,name,count}]}
POST   /api/app/lists {name}                -> {list}
DELETE /api/app/lists/<id>
GET    /api/app/contacts?list_id=&q=&page=  -> {contacts,total,page,pages,page_size}
POST   /api/app/contacts {name,phone,list_id,vars:{},tags}
PATCH  /api/app/contacts/<id> {name?,phone?,list_id?,vars?,tags?}
DELETE /api/app/contacts/<id>
POST   /api/app/contacts/import {csv, list_name, create_list:true} -> {imported,skipped,list,errors:[]}
```
Importacao: CSV com cabecalho; reconhece `nome/name`, `telefone/phone/numero`, demais colunas viram `vars`.
Telefones normalizados; duplicado na mesma lista = skipped.

### audios (agent C) — `app/audios_api.py`
```
GET    /api/app/audios                  -> {audios:[{id,name,kind,duration_ms,voice,size_bytes,created_at,url}]}
POST   /api/app/audios/upload           multipart: file, name -> {audio}
POST   /api/app/audios/tts {name,text,provider,voice} -> {audio,preview_wav:bool}
DELETE /api/app/audios/<id>
GET    /api/app/audios/<id>/file         -> binario (login=False, aceita token na query)
```
Sem provedor configurado: gera WAV sintetico com `core.generate_tone_wav` (modo demo),
`preview_wav:true` e grava `duration_ms`. `url` = `/api/app/audios/<id>/file`.

### documentos (PDF) — `app/documents_api.py`
```
GET    /api/app/documents               -> {documents:[{id,name,mime,size_bytes,created_at,url}]}
POST   /api/app/documents/upload        multipart: file, name -> {document}
DELETE /api/app/documents/<id>
GET    /api/app/documents/<id>/file      -> binario (login=False, aceita token na query)
```
Limite de 15 MB por arquivo. `url` = `/api/app/documents/<id>/file`.

### resposta automatica — `app/autoreply_api.py`
```
GET    /api/app/autoreply  -> {config:{enabled,text,audio_id,document_id,delay_seconds,repeat_hours,
                                        only_called,updated_at},audio,document,log:[...]}
POST   /api/app/autoreply  {enabled,text,audio_id,document_id,delay_seconds,repeat_hours,only_called}
POST   /api/internal/worker/inbound {chat_id,phone} -> {reply:{log_id,contact_id,name,text,delay_ms,audio,document}}
                                                    ou {reply:null,reason}
POST   /api/internal/worker/inbound-result {log_id,ok,error} -> {ok,status}
POST   /api/internal/worker/outbox/claim {worker_id} -> {messages:[{id,phone,chat_id,text,job_id}]}
POST   /api/internal/worker/outbox/<id>/result {ok,error} -> {ok,id,status}
POST   /api/app/autoreply/test {phone|chat_id} -> {would_reply,reason,message,contact,called}
GET    /api/app/extension/info -> {version,server_url,download_url,persistent_disk,numbers:[...]}
GET    /api/app/extension/download -> application/zip (config.js com o endereco do painel)
```
`inbound` e chamado pela extensao quando chega mensagem (fora de grupo). So responde contato
conhecido que ja teve ligacao (`only_called`), respeita 90 s de deduplicacao, o intervalo
`repeat_hours` e devolve texto com `{nome}`/`{primeiro_nome}`/`{telefone}` trocados.
`inbound-result` fecha o registro em `auto_reply_log` como `sent` ou `failed`.

### campanhas (agent B) — `app/campaigns_api.py`
```
GET    /api/app/campaigns -> {campaigns:[{...,stats:{total,queued,done,answered,listened}}]}
POST   /api/app/campaigns {name,kind,list_id,audio_id,number_id,ring_ms,interval_min,interval_max,
                           interval_sec,window_start,window_end,days:[1..7],daily_cap,retry_no_answer,
                           post_rules:{},remarketing_campaign_id,remarketing_mode:"new",single_call:0|1} -> {campaign}
GET    /api/app/campaigns/<id> -> {campaign,stats,jobs:[{id,contact:{name,phone},status,result,ring_ms,listened_ms,ended_at}]}
PATCH  /api/app/campaigns/<id>
POST   /api/app/campaigns/<id>/start|pause|resume|stop -> {campaign}
POST   /api/app/campaigns/<id>/hangup {job_id} -> {ok:true}
GET    /api/app/campaigns/<id>/export.csv -> text/csv
```
`single_call:1` marca a campanha de discagem unica (a extensao e o "Ligar agora" mandam
esse campo); o painel separa essas linhas das campanhas em lote.
`PATCH` aceita qualquer campanha que nao esteja `done` e so afeta jobs que ainda nao comecaram.
`start` materializa os jobs da lista (status `queued`, `position`), seta `running` e `started_at`.
`interval_sec > 0` fixa o espacamento entre ligacoes em segundos (o claim do worker respeita e
devolve `next_dial_in_ms`); `0` volta a usar `interval_min`/`interval_max`.
`post_rules` = `{"listened":"texto","partial":"...","no_answer":"...","busy":"...","answered":"..."}`;
texto aceita `{nome}`, `{telefone}` e variaveis do contato.
`remarketing_campaign_id` manda quem nao atender (`no_answer`/`busy`) para a fila dessa campanha;
`remarketing_mode:"new"` cria essa campanha na hora, com a mesma lista, audio e numero.

### worker (agent B) — `app/worker_api.py`
Publicas (sem cookie; autenticam por token de sessao do usuario).
```
POST /api/extension/login {email,password,install_id,browser,version} -> {token,number_id,user:{id,email,name},license:{extension,calls_left}}
POST /api/internal/worker/heartbeat {worker_id,kind,version,capacity,numbers:[{id,status,qr,phone,name,device,wid,error}]}
     -> {numbers:[{id,action}],numbers_state:[...]}; atualiza numbers (status/qr/last_seen) e entrega acoes pendentes
POST /api/internal/worker/claim {worker_id,number_ids} -> {job}
POST /api/internal/worker/jobs/<id>/state {phase,answeredAt,audioMs,audioPosMs,result,tick} -> {hangup}
POST /api/internal/worker/jobs/<id>/result {result,error,ring_ms,listened_ms,audio_ms,chat_id,post_actions,requeue}
POST /api/internal/worker/jobs/<id>/recording {rate,capture,remote:{pcm,offsetMs},local:{pcm,offsetMs}}
     (o formato antigo multipart com "file" continua aceito)
```
`job` (claim):
```json
{"id":12,"number_id":3,"chat_id":null,"live":false,"record":false,"ring_ms":25000,
 "contact":{"name":"Mariana","phone":"5511999994821","photo":"/api/app/contacts/88/photo","vars":{"plano":"ouro"}},
 "campaign":{"id":4,"name":"Reativacao","kind":"audio","single_call":0},
 "queue":{"total":590,"remaining":589,"position":2,"finished":1,
          "next":{"name":"Robson","phone":"5511937783768"}},
 "audio":{"url":"/api/app/audios/2/file","duration_ms":9000},
 "post_rules":{"no_answer":"Oi {nome}, tentei te ligar..."}}
```
`contact.photo` (caminho no servidor, vazio quando o contato nao tem foto) e `queue` (posicao
da ligacao na campanha, quanto falta e o proximo da fila) alimentam a tela de ligacao da
extensao. `queue` tambem vem no `job`, nao precisa de outra chamada.
Ciclo: claim (marca `running`, `claimed_by`) -> state (atualiza `started_at`, `ring_ms`) -> result
(fecha job, grava `calls`, `contacts.last_result`, `outbox` com mensagem da regra, `log_event`).
`requeue:true` devolve o job para `queued` (attempts+1, maximo 3). `state` responde `{"hangup":true}`
quando o painel pediu desligar (`campaign_hangup`).

### relatorios + dashboard + CRM (agent D) — `app/reports_api.py`
```
GET /api/app/dashboard/summary -> {worker_online,numbers_online,active_campaign,
     kpis:{calls_today,answered_rate,listened_rate,avg_ring_ms,calls_total,calls_made,calls_not_made,queue_pending,completion_rate,score,score_grade},
     series:[{day,calls,answered}],
     results:[{result,label,count}],
     recent:[{id,contact:{name,phone},result,ended_at,campaign:{name}}],
     campaigns:[{id,name,status,total,done,progress}]}
GET /api/app/dashboard/live -> {calls:[{job_id,contact:{id,name,phone,photo},campaign:{id,name},
     number:{label,phone},phase,answered_at,audio_ms,position_ms}],
     next:{job_id,contact:{id,name,phone,photo},position}|null, queue:{queued}, campaign:{id,name}}
POST /api/internal/worker/photo {jobId?,phone,url} -> {ok,photo}
GET /api/app/contacts/<id>/photo?token= -> imagem da foto de perfil guardada
GET /api/app/reports?from=&to=&campaign_id= -> {totals:{calls,answered,listened,avg_ring_ms,avg_listened_ms},
     by_result:[{result,label,count}],by_day:[{day,calls,answered}],by_campaign:[{id,name,calls,answered}],
     by_hour:[{hour,calls}]}
GET /api/app/crm?filter=all|listened|no_answer|busy|talked&q= -> {contacts:[{id,name,phone,list_id,last_result,last_called,tags,vars}],counters:{all,listened,no_answer,busy,talked}}
```

## Contrato das paginas do painel

Arquivo: `web/js/pages/<nome>.js`

```js
import { api, get, post, h, mount, fmt, toast, pill, kpi, avatar, emptyState, bar,
         areaChart, resultPill, modal, poll, icon, state } from "../core.js";

export async function render(view, ctx) {
  // monta a pagina; pode retornar funcao de limpeza (parar polling)
}
```
- Usar apenas classes do design system em `web/css/app.css`.
- `h(tag, attrs, ...filhos)`: filhos podem ser string/Node/array.
- Nada de innerHTML com dados vindos da API (usar `h`).
- Estado vazio com `emptyState(...)`, carregamento com esqueleto (`.skel`) ou texto discreto.
- Polling com `poll(fn, ms)` (retorna `stop`).

## Estilo

Escuro, esmeralda `#2ee6a8`, cartoes `1px solid var(--line)`, raio 16, tipografia apertada.
Sem emoji, sem gradiente exagerado, sem sombra pesada. Portugues sem acento quando o arquivo for
gravado em ASCII (o servidor entrega UTF-8, mas mantenha o codigo estavel).

## Banco e arquivos

- SQLite local por padrao (`data/ligzap.db`), Postgres quando `LIGZAP_DATABASE_URL`
  aponta para um banco (Supabase em producao).
- `app/pgdb.py` traduz o dialeto SQLite na execucao: `?` -> `%s`,
  `INSERT OR IGNORE/REPLACE`, `RETURNING id`, `BEGIN IMMEDIATE`, `LIKE` -> `ILIKE`
  e o DDL (`INTEGER PRIMARY KEY AUTOINCREMENT` -> `BIGSERIAL PRIMARY KEY`).
- Use sempre `core.local_date(col)` e `core.local_hour(col)` para data/hora locais:
  elas montam a expressao certa para cada banco. Nunca escreva `date(col, ...)` a mao.
- Arquivos (audios, PDFs, gravacoes) passam por `core.file_put/file_path/file_get/file_remove`
  e sao espelhados no Supabase Storage quando `LIGZAP_SUPABASE_URL`/`KEY` existem.
- `py tools/migrate_to_supabase.py` copia banco + uploads do SQLite para o Supabase.

## Verificacao

```
py -c "import sys; sys.path.insert(0,'.'); import app.campaigns_api; print(len(__import__('app.core').ROUTES))"
py server.py 8799    # sobe e testa em outra porta
```
