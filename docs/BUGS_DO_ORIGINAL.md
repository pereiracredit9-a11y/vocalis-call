# Defeitos do LigZap original e o que o Vocalis Call faz diferente

Análise feita sobre a extensão oficial (`Downloads\ligzap\ligzap`, v0.1.7, `background.js`
46 KB) e sobre o protocolo observado em `xn--disparodeligaes-qmb2v.online`.

## 1. Resultado enviado antes da gravação, sem retry

```js
await I(`/api/internal/worker/jobs/${t}/recording`, r)
  .catch(o => console.warn("[ligzap] falha ao enviar a gravação", o))
n.outcome = e
await q(n); await be(t, e, !1)
```

O upload da gravação é disparado e o erro é só logado. Se a rede oscilar, a gravação se perde e o
job fecha como concluído — não há fila local nem segunda tentativa.

**Vocalis Call:** o resultado carrega `recording` como pendência; o worker mantém a fila local e o
servidor aceita `POST .../recording` depois do `result` (idempotente por job).

## 2. `capacity` fixo em 1

```js
await I("/api/internal/worker/heartbeat", { worker_id: `ext-${...}`, kind, version, capacity: 1, ... })
```

Um navegador com dois números conectados continua anunciando capacidade 1; o servidor não tem como
distribuir carga entre números do mesmo worker.

**Vocalis Call:** `capacity` é calculada pelo número de linhas em status `open` no próprio extensor.

## 3. 401 encerra a sessão e abandona o job em voo

```js
if (e?.status === 401) { await D(m.authError, "Sua sessão foi encerrada...");
  await chrome.storage.local.remove("auth"); await V({ assigned: !1, ... }); return }
```

O `job` em execução continua na memória do worker, mas sem token o `result` nunca chega. No
servidor, o job fica `running` até algum reaper. Sem reaper, fica preso para sempre.

**Vocalis Call:** o servidor tem reaper de jobs `running` com `claimed_at` antigo (devolve para `queued`
até 3 tentativas), e o worker limpa o job local ao perder a sessão.

## 4. Throttle de estado existe em um caminho e não no outro

`lastPushAt` limita o envio periódico (`ro = 1500 ms`), mas `Jn()` chama `Et()` direto em eventos
`callLive`, sem passar pelo limite. Numa ligação com muitos eventos, o worker pode empurrar dezenas
de `state` por segundo.

**Vocalis Call:** todo envio de `state` passa por um único `emitState()` com janela mínima e `tick`
opcional, então evento e polling competem pelo mesmo orçamento.

## 5. Claim sem backoff

O tick chama `claim` a cada ciclo; em erro 500/429 o handler só grava `lastError` e o próximo tick
tenta de novo imediatamente. Uma indisponibilidade do servidor vira rajada de requisições de todos
os workers.

**Vocalis Call:** falha de claim entra em backoff exponencial (2s, 4s, 8s, até 60s) e volta ao normal no
primeiro sucesso.

## 6. QR órfão no cliente

O QR é convertido para data-URL e guardado num cache de uma posição (`bt`), sem expiração. Se o
WhatsApp rotacionar o QR, a tela pode continuar mostrando o antigo até o próximo `qr` do heartbeat.

**Vocalis Call:** o QR tem `expires_at` (o próprio servidor marca quando o worker para de reportar) e o
painel reduz a opacidade com aviso "gerando novo QR..." após 20 s sem atualização.

---

## O que não é defeito (verificado)

- Dois `chrome.tabs.onRemoved.addListener` diferentes (um reseta o estado do WPP, outro limpa o
  `tabId`) — são handlers distintos e não se anulam.
- `lastPushAt` é usado, sim, no caminho periódico; o problema é só o caminho de evento (item 4).
- O servidor original não devolve `401` para token de painel em `/v1` — são credenciais separadas,
  por desenho.
