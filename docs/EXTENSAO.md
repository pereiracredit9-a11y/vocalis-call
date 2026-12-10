# Extensão do Vocalis Call (Chrome, Manifest V3)

Extensão que transforma um número do WhatsApp Web em worker do Vocalis Call: recebe
jobs do servidor, disca, toca o áudio da campanha quando o contato atende e
devolve o resultado. O painel lateral cuida do login, do estado da conexão, do
QR, do job em andamento e do log.

Nada de build, nada de CDN. Carregue `ligzap/extension` como extensão sem
empacotamento.

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `manifest.json` | MV3: side panel, service worker, permissões e content scripts |
| `background.js` | Service worker: sessão, heartbeat 15 s, claim, state, result, recording, backoff, 401/403 |
| `content.js` | Isolated world: ponte `window.postMessage` ↔ `chrome.runtime`, leitura da fase no DOM, faixa "Ativar áudio" |
| `page.js` | MAIN world: usa `window.WPP` (wa-js) para discar, medir ring/escuta e tocar o áudio dentro da chamada |
| `early.js` | MAIN world em `document_start`: coleta erros do wa-js para diagnóstico |
| `sidepanel.html` / `sidepanel.css` / `sidepanel.js` | Painel lateral: abas Início/Discar/Campanhas/Histórico, configuração em 4 etapas e estado da ligação |
| `vendor/wppconnect-wa.js` | wa-js (copiado da extensão de referência, 595 KB) |
| `icons/` | Ícones 16/32/48/128 |

## Instalar

1. `chrome://extensions` → modo desenvolvedor → "Carregar sem compactação"
   → selecione `ligzap/extension`.
2. Suba o servidor: `py server.py` (padrão `http://127.0.0.1:8787`).
3. Clique no ícone do Vocalis Call (abre o side panel), informe servidor, e-mail e
   senha da conta do Vocalis Call e entre.
4. "Conectar WhatsApp" abre `https://web.whatsapp.com`. Se o WhatsApp pedir QR,
   ele aparece no painel e na aba.
5. Na primeira vez, o painel abre a configuração em 4 etapas: WhatsApp, Permissões
   (microfone e áudio da aba), Áudio (modo padrão, áudio, tempo chamando e gravar)
   e Verificação. O botão de engrenagem reabre o assistente depois.
6. Com o WhatsApp conectado, o worker passa a pedir jobs sozinho.

## Painel lateral

- **Início**: placar do dia, número/QR, ligação em andamento (com selo REC quando a
  campanha grava) e último resultado.
- **Discar**: número e contato avulsos, modo áudio ou ao vivo, áudio padrão e tempo
  chamando. Cria uma campanha "Avulsa" com as preferências do assistente.
- **Campanhas**: progresso e pausar/retomar/iniciar.
- **Histórico**: últimas ligações com resultado.

A chave "Gravar as ligações" do assistente vale para as ligações do Discador; nas
campanhas quem decide é o campo `record_audio` no painel web.

## Arquitetura

```
painel  --chrome.runtime-->  service worker  --fetch(Bearer)-->  servidor Vocalis Call
   ^                              |  ^
   | snapshot/log                 |  | callLive / callDone
   +------------------------------+  |
                                     |
                          content.js (isolated)  <--postMessage-->  page.js (MAIN, wa-js)
                                     |
                          probe: fase do DOM + status do wa-js
```

- O painel nunca fala com o servidor: pede `snapshot` ao worker a cada 1,5 s.
- O worker guarda a sessão em `chrome.storage.local` (sobrevive a reinícios) e
  o estado efêmero em `chrome.storage.session` (`wa`, `engine`, `job`, `live`,
  `log`, `last`).
- `alarms` (30 s) mantém o worker acordado; `setInterval` de 15 s faz o
  heartbeat pontual enquanto ele está vivo.

## Protocolo com o servidor

Todas as rotas `internal` levam `Authorization: Bearer <token>` (o token do
login da extensão). O corpo é JSON; a resposta é lida tanto no formato direto
(`{"numbers":[...]}`) quanto em envelope (`{"ok":true,"data":{...}}`).

### `POST /api/extension/login`

```json
{ "email": "...", "password": "...", "install_id": "abc123...", "browser": "Chrome", "version": "1.0.0" }
```

Resposta usada: `token`, `number_id`, `user`, `license`. O token e a URL do
servidor ficam em `storage.local`; `number_id` identifica o número que este
worker opera.

### `POST /api/internal/worker/heartbeat` (a cada 15 s)

```json
{
  "worker_id": "ext-<install_id>",
  "kind": "user",
  "version": "1.0.0",
  "capacity": 1,
  "numbers": [
    { "id": 3, "status": "open", "qr": null, "phone": "5511999990000", "error": null }
  ]
}
```

- `status`: `offline` (sem aba) · `connecting` (aba aberta, wa-js ainda subindo)
  · `qr` · `blocked` (navegador desatualizado) · `open`.
- `qr` é data-URL PNG do canvas do WhatsApp, e só existe em `status: "qr"`.
- `capacity` é **1 somente quando o número está `open`, o wa-js está pronto e
  não há job em andamento**; caso contrário 0.
- Resposta: `{numbers:[{id,action}], numbers_state:[...]}`. `action: "connect"`
  abre/foca a aba do WhatsApp; `action: "disconnect"` pausa o worker até um novo
  `connect`.

### `POST /api/internal/worker/claim`

```json
{ "worker_id": "ext-<install_id>", "number_ids": [3] }
```

Só é chamado quando o número está `open` e o wa-js pronto. `{job: null}` agenda
a próxima tentativa em 5 s. Erro de rede, `429` ou `5xx` entram em backoff
exponencial (2 s → 4 s → 8 s … teto de 60 s, com jitter).

### `POST /api/internal/worker/jobs/<id>/state`

```json
{ "phase": "playing", "answeredAt": 1733846000123, "audioMs": 9000,
  "audioPosMs": 3200, "result": null, "tick": true }
```

Uma única função (`emitState`) escreve state, com janela de **1200 ms**.
Transições obrigatórias furam a janela: `connected` (atendeu), `ended` e
qualquer envio com `result`. Fora isso, a chamada é coalescida em `pending` e
descarregada no próximo ciclo. Se a resposta trouxer `{"hangup": true}`, a
ligação é desligada.

### `POST /api/internal/worker/jobs/<id>/result`

```json
{ "result": "listened", "error": null, "ring_ms": 8400, "listened_ms": 9000,
  "audio_ms": 9000, "chat_id": "5511...@c.us", "post_actions": [],
  "requeue": false }
```

`post_actions` vai vazio de propósito: o servidor é quem materializa a regra
pós-ligação no `outbox`, a partir de `post_rules`. `requeue: true` é usado
quando a falha é transitória (aba recarregada, WhatsApp preso, chamada que não
iniciou), respeitando o limite de tentativas do servidor.

Mapa aplicado do resultado da página para o rótulo do contrato
(`core.result_label`):

| página (`page.js`) | servidor |
| --- | --- |
| `listened_full` | `listened` |
| `hung_up_during_audio` | `partial` |
| `answered_no_audio` | `answered` |
| `talked` | `talked` |
| `no_answer` | `no_answer` |
| `rejected` | `busy` |
| `canceled_by_user` | `hangup_panel` |
| `not_on_whatsapp` | `not_on_whatsapp` |
| `error` | `error` |

### `POST /api/internal/worker/jobs/<id>/recording`

```json
{ "rate": 16000, "capture": "wajs",
  "remote": { "pcm": "<base64 int16 mono 16 kHz>", "offsetMs": 0 },
  "local":  { "pcm": "<base64 int16 mono 16 kHz>", "offsetMs": 0 } }
```

`remote` vem de `WPP.call.enableAudioCapture` (frames `int16-base64`); `local`
é o áudio da campanha capturado por um `ScriptProcessor` no grafo de áudio (ou
o microfone do operador, em ligação ao vivo). A gravação só é enviada quando o
job tem `record: true` e existe pelo menos um lado com mais de 0,5 s.

## Mensagens internas

Painel → service worker (`chrome.runtime.sendMessage`):

| tipo | efeito |
| --- | --- |
| `snapshot` | estado completo (auth, wa, engine, job, live, last, log) |
| `login` | `{email,password,apiUrl}`; guarda token e abre a aba |
| `logout` | desliga a ligação, apaga token e estado |
| `openWa` | abre/foca a aba do WhatsApp Web |
| `reloadWa` | recarrega a aba (limpa o carimbo do wa-js) |
| `prepare` | pede microfone e aquece a interface de chamadas |
| `hangup` | encerra a ligação em andamento |
| `probe` | força leitura da aba e devolve o snapshot |

Aba → service worker: `waHello`, `callLive`, `callDone`, `audioActivated`.

`content.js` ↔ `page.js` (namespace `__vocalis`, `window.postMessage`):
requisições (`status`, `hangup`, `requestMic`, `resumeAudio`, `probeCalling`),
`call` (job + opções, sem resposta síncrona), `live` (snapshot da ligação) e
`done` (resultado final).

## Sequência de uma ligação (`page.js`)

1. confere `WPP.call.offer` e `WPP.whatsapp.CallStore`; espera `WPP.isReady`;
2. `WPP.contact.queryExists` (fallback `checkNumberStatus`) resolve o `wid` e
   detecta número sem WhatsApp;
3. carrega o áudio (data URL) num `Audio`; se o Chrome não decodificar, cai
   para `AudioBuffer` via `OfflineAudioContext`;
4. monta o grafo: `MediaStreamDestination` + monitor mudo, e substitui
   `navigator.mediaDevices.getUserMedia` devolvendo um `MediaStream` desse
   destino — é assim que o áudio entra na chamada;
5. escuta `change:activeCall` e `change:isInConnectedCall` no `CallStore`;
6. `WPP.call.offer(chatId,{isVideo:false})`, clicando "Continuar" no diálogo de
   consentimento até 3 vezes se ele aparecer;
7. ao atender: `phase:"connected"`, toca o áudio, mede `listenedMs`;
8. fim por áudio concluído, desligamento do contato, hangup do painel
   (`canceled_by_user` → `hangup_panel`) ou ring timeout (`no_answer`);
9. limpa listeners, encerra a chamada (`WPP.call.end`), restaura `getUserMedia`,
   monta a gravação e devolve `{result, ringMs, listenedMs, audioMs, chatId,
   states, recording}`.

Antes de tudo isso, `content.js` precisa ter a aba "ativada" para áudio
(autoplay). Se não estiver, uma faixa fixa no topo do WhatsApp Web oferece
"Ativar →"; o clique cria/retoma o `AudioContext`.

## Defeitos corrigidos

Itens herdados da extensão de referência que foram corrigidos nesta versão.

### (b) `capacity` fixo em 1 mesmo sem número pronto

O heartbeat anunciava `capacity: 1` sempre que havia login, mesmo com a aba
fechada, QR pendente ou wa-js ainda subindo. Agora a capacidade é derivada do
estado real: `1` só com `status === "open"`, wa-js pronto, nenhum job em
andamento e o worker não pausado; caso contrário `0`.

### (c) fim de job apagava o outcome antes de enviar a gravação

O fluxo de fim de job limpava o registro do job e o `outcome` e só depois
mandava `/recording`, de modo que a gravação se perdia (ou era enviada sem
contexto). Agora o `/recording` é enviado **antes** de qualquer limpeza, com o
`outcome` intacto, e o job só é apagado depois de `/result`. Uma falha no envio
da gravação é registrada no log e não impede o resultado.

### (d) throttle de state só no caminho periódico; o caminho de evento (callLive) empurra state sem respeitar a janela de 1500 ms

O throttle (`lastPushAt`, janela de 1500 ms) existia apenas no laço periódico.
O caminho de evento — `callLive` → snapshot da página → `state` — ia direto
para a rede, sem passar pela janela; durante a reprodução do áudio isso
significava um POST de state a cada snapshot (~500 ms), com risco de flood.

Agora **todo** envio de state passa por uma única função, `emitState(phase,
data, {tick})`, com janela mínima de **1200 ms**. Chamadas dentro da janela são
coalescidas em `pending` e descarregadas no ciclo seguinte; apenas as transições
obrigatórias furam a janela: `connected` (atendeu), `ended` e qualquer envio que
carregue `result`. O caminho periódico e o de evento usam a mesma porta.

### (e) claim sem backoff em 429/erro

O claim era repetido no próximo tick, sem espera, mesmo depois de `429`, `5xx`
ou falha de rede. Agora há backoff exponencial com jitter (2 s, 4 s, 8 s … teto
de 60 s), resetado em qualquer claim bem-sucedido, e o motivo aparece no log.
Claim vazio continua em cadência curta (5 s).

### (f) estado `blocked` não limpava o QR antigo

Ao entrar em `blocked` (WhatsApp Web pedindo atualização do navegador), o QR da
tentativa anterior continuava guardado e era reenviado no heartbeat. Agora
`saveWa` zera `qr` em qualquer fase diferente de `qr`, e o heartbeat também
envia `qr: null` fora de `qr`. O painel esconde a caixa do QR no mesmo instante.

## Não é defeito

- **Dois `chrome.tabs.onRemoved`**: a extensão de referência registra dois
  listeners, mas com handlers distintos — um reseta o estado do WhatsApp, o
  outro limpa o `tabId` e o carimbo de injeção. São responsabilidades
  separadas, não um bug. Aqui existe um único listener que executa as duas
  coisas em sequência, por economia; não é correção de defeito.

## Outros ajustes de comportamento

- Resultado da página traduzido para os rótulos de `core.result_label`
  (`listened_full` → `listened` etc.). A referência enviava o rótulo cru da
  página, que o servidor não conhece.
- `post_actions` vazio: a mensagem pós-ligação é responsabilidade do servidor
  (`outbox` + `post_rules`), evitando duplicidade.
- Timeout de preparação (90 s) e teto de job (12 min) encerram jobs presos com
  `requeue`, em vez de deixá-los travados.
- Hangup pedido pelo painel tem prazo (15 s): se a página não devolver o
  resultado, o job fecha como `hangup_panel`.
- Falha de áudio, aba fechada e WhatsApp preso geram mensagens específicas no
  log e no último resultado, com `requeue` quando faz sentido.
- `401` limpa a sessão e volta ao login; `403 subscription_inactive` mostra o
  bloqueio e interrompe heartbeat/claim.

## Limitações

- O QR é capturado do canvas da página (`[data-ref] canvas`). Se o build do
  WhatsApp Web desenhar o QR sem canvas, o painel mostra o aviso para ler o QR
  na aba; o estado `qr` continua correto no heartbeat.
- O áudio da campanha depende de o Chrome liberar o `AudioContext`/autoplay na
  aba do WhatsApp (a faixa "Ativar" resolve com um clique).
- Gravação usa PCM 16 kHz mono em base64; áudios longos respeitam o teto de
  ~4 min por lado.
- `getUserMedia` é substituído apenas durante a chamada com áudio e restaurado
  no fim; chamadas ao vivo usam o microfone real.

## Verificação

```
node --check background.js
node --check content.js
node --check page.js
node --check sidepanel.js
node --check early.js
py -c "import json;json.load(open('manifest.json'))"
```

O `vendor/wppconnect-wa.js` deve continuar com 595.429 bytes.
