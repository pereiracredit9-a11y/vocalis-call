"use strict";

/* =========================================================================
   Vocalis Call — page hook (MAIN world, roda dentro do WhatsApp Web)

   Usa o wa-js (vendor/wppconnect-wa.js) para discar, detectar atendimento e
   tocar o áudio da campanha dentro da chamada. O áudio do arquivo entra na
   chamada pelo mesmo caminho do microfone: o elemento de áudio é ligado a um
   AudioContext cujo MediaStreamDestination é devolvido ao WhatsApp no lugar
   do getUserMedia.

   Fala com o content script por window.postMessage (namespace __vocalis).
   ========================================================================= */

(() => {
  const GUARD = "__vocalisPage";
  if (window[GUARD]) return;
  window[GUARD] = true;

  const ORIGIN = location.origin;
  const RATE = 16000;
  const MAX_CAPTURE_BYTES = 16000 * 2 * 240;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clamp = (value, lo, hi) => Math.min(Math.max(value, lo), hi);

  let activeCall = null;
  let sharedContext = null;
  // Monitor local: o áudio da campanha também sai na caixa de som de quem
  // está operando, para conferir o que o contato está ouvindo.
  let monitorLevel = 0;
  let monitorNode = null;

  function setMonitorLevel(value) {
    const level = Math.min(1, Math.max(0, Number(value) || 0));
    monitorLevel = level;
    if (monitorNode) {
      try {
        monitorNode.gain.setTargetAtTime(level, monitorNode.context.currentTime, 0.02);
      } catch (err) {
        try {
          monitorNode.gain.value = level;
        } catch (err2) {
          /* nó já desconectado */
        }
      }
    }
    return monitorLevel;
  }

  function post(msg) {
    window.postMessage(Object.assign({ __vocalis: true, dir: "toContent" }, msg), ORIGIN);
  }

  /* ---------------------------------------------------------------- *
   * estado do motor
   * ---------------------------------------------------------------- */

  function plainName(value) {
    if (!value) return null;
    if (typeof value === "string") return value.trim() || null;
    if (typeof value === "object") {
      const text = value.pushname || value.name || value._serialized || value.user;
      return typeof text === "string" && text.trim() ? text.trim() : null;
    }
    return null;
  }

  function deviceLabel() {
    const ua = navigator.userAgent || "";
    let browser = "Navegador";
    if (/Edg\//.test(ua)) browser = "Edge";
    else if (/OPR\//.test(ua)) browser = "Opera";
    else if (/Brave/i.test(ua)) browser = "Brave";
    else if (/Chrome\//.test(ua)) browser = "Chrome";
    else if (/Firefox\//.test(ua)) browser = "Firefox";
    else if (/Safari\//.test(ua)) browser = "Safari";

    let os = "";
    if (/Windows/.test(ua)) os = "Windows";
    else if (/Mac OS X/.test(ua)) os = "macOS";
    else if (/Android/.test(ua)) os = "Android";
    else if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
    else if (/Linux/.test(ua)) os = "Linux";

    return os ? browser + " · " + os : browser;
  }

  /** Quem esta conectado nesta aba: nome do perfil, aparelho e wid. */
  function waIdentity() {
    const W = window.WPP;
    const out = { name: null, device: deviceLabel(), wid: null };
    if (!W) return out;

    try {
      const C = W.whatsapp && W.whatsapp.Store && W.whatsapp.Store.Conn;
      if (C) {
        out.name = plainName(C.pushname) || plainName(C.displayName);
        const wid = C.wid;
        out.wid = wid ? (typeof wid === "string" ? wid : wid._serialized || null) : null;
        if (C.platform) {
          const platform = String(C.platform);
          out.device = platform + " · " + out.device;
        }
      }
    } catch (err) {
      /* store indisponivel nesta versao */
    }

    if (!out.name) {
      try {
        if (W.profile && typeof W.profile.getMyProfileName === "function") {
          out.name = plainName(W.profile.getMyProfileName());
        }
      } catch (err) {
        /* ignora */
      }
    }
    return out;
  }

  async function micPermission() {
    try {
      const result = await navigator.permissions.query({ name: "microphone" });
      return result.state;
    } catch (err) {
      return "unknown";
    }
  }

  function engineStatus() {
    const W = window.WPP;
    const errors = window.__vocalisWppErrors || [];
    const tail = errors.length ? " — erro: " + errors[errors.length - 1] : "";

    if (!W) {
      return { wpp: false, ready: false, phone: null, canCall: false, detail: "O motor do WhatsApp (wa-js) ainda não carregou nesta aba" + tail };
    }

    const canCall = !!(W.call && typeof W.call.offer === "function" && W.whatsapp && W.whatsapp.CallStore);

    if (!W.isReady) {
      return { wpp: true, ready: false, phone: null, canCall: canCall, detail: "O wa-js está carregando os módulos do WhatsApp" + tail };
    }

    try {
      const conn = W.conn || {};
      let phone = null;
      try {
        const me = typeof conn.getMyUserId === "function" ? conn.getMyUserId() : null;
        phone = me && me.user ? me.user : null;
      } catch (err) {
        phone = null;
      }

      let authenticated = false;
      try {
        authenticated = typeof conn.isAuthenticated === "function" ? !!conn.isAuthenticated() : false;
      } catch (err) {
        authenticated = false;
      }

      if (!phone && !authenticated) {
        return { wpp: true, ready: false, phone: null, canCall: canCall, detail: "Sem usuário conectado no WhatsApp Web" };
      }

      let mode;
      try {
        const stream = typeof conn.getStreamData === "function" ? conn.getStreamData() : null;
        mode = (stream && stream.mode) || (W.whatsapp && W.whatsapp.Stream && W.whatsapp.Stream.mode);
      } catch (err) {
        mode = undefined;
      }

      if (mode === "QR" || mode === "OFFLINE" || mode === "CONFLICT") {
        let detail = "Aguardando a leitura do QR";
        if (mode === "CONFLICT") detail = "O WhatsApp Web está aberto em outra janela";
        if (mode === "OFFLINE") detail = "WhatsApp Web sem internet";
        return { wpp: true, ready: false, phone: phone, canCall: canCall, detail: detail };
      }

      return {
        wpp: true,
        ready: true,
        phone: phone,
        canCall: canCall,
        detail: mode === "SYNCING" ? "Baixando o histórico de conversas" : null
      };
    } catch (err) {
      return {
        wpp: true,
        ready: false,
        phone: null,
        canCall: canCall,
        detail: "Erro no wa-js: " + String((err && err.message) || err).slice(0, 120)
      };
    }
  }

  async function status() {
    const base = engineStatus();
    return Object.assign({}, base, {
      mic: await micPermission(),
      activated: !!(navigator.userActivation && navigator.userActivation.hasBeenActive),
      audioActive: !!(sharedContext && sharedContext.state === "running"),
      calling: !!activeCall,
      inboundHook: !!(window.WPP && (window.WPP.__vocalisInbound || window.__vocalisScan))
    });
  }

  async function requestMic() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch (err) {
      /* negado: o estado reflete a permissão real */
    }
    return micPermission();
  }

  function getContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!sharedContext) sharedContext = new Ctx();
    return sharedContext;
  }

  async function resumeAudio() {
    try {
      const ctx = getContext();
      await ctx.resume();
      return ctx.state === "running";
    } catch (err) {
      return false;
    }
  }

  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((resolve, reject) => setTimeout(() => reject(new Error(label + " timeout")), ms))
    ]);
  }

  async function probeCalling() {
    const out = { mic: await micPermission(), iface: false, voip: null, activeCall: false };
    const W = window.WPP;
    if (!W || !W.call) return out;

    try {
      await withTimeout(Promise.resolve(W.call.enableCallInterface()), 30000, "enableCallInterface");
      out.iface = true;
    } catch (err) {
      out.ifaceError = String((err && err.message) || err);
    }

    const wa = W.whatsapp || {};
    const fn = (wa.functions && wa.functions.getVoipStackInterface) || wa.getVoipStackInterface;
    if (typeof fn === "function") {
      const startedAt = Date.now();
      try {
        out.voip = !!(await withTimeout(Promise.resolve(fn()), 45000, "voip"));
      } catch (err) {
        out.voip = false;
        out.voipError = String((err && err.message) || err);
      }
      out.voipMs = Date.now() - startedAt;
    }

    out.activeCall = !!(wa.CallStore && wa.CallStore.activeCall);
    return out;
  }

  /* ---------------------------------------------------------------- *
   * audio
   * ---------------------------------------------------------------- */

  function base64ToBytes(b64) {
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    const chunk = 0x8000;
    let out = "";
    for (let i = 0; i < bytes.length; i += chunk) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(out);
  }

  function joinBase64(chunks) {
    let total = 0;
    const parts = chunks.map((chunk) => {
      const bytes = base64ToBytes(chunk);
      total += bytes.length;
      return bytes;
    });
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  function resampleTo16k(chunks, inputRate) {
    let total = 0;
    for (const chunk of chunks) total += chunk.length;
    const flat = new Float32Array(total);
    let at = 0;
    for (const chunk of chunks) {
      flat.set(chunk, at);
      at += chunk.length;
    }
    const step = inputRate / RATE;
    const count = Math.max(1, Math.floor(total / step));
    const pcm = new Int16Array(count);
    for (let i = 0; i < count; i++) {
      let value = flat[Math.floor(i * step)] || 0;
      value = Math.max(-1, Math.min(1, value));
      pcm[i] = value < 0 ? value * 32768 : value * 32767;
    }
    return new Uint8Array(pcm.buffer);
  }

  function packPcm(bytes, startedAt, answeredAt) {
    if (!bytes || bytes.length < RATE) return null;
    return {
      pcm: bytesToBase64(bytes),
      offsetMs: Math.max(0, (startedAt || answeredAt || 0) - (answeredAt || 0))
    };
  }

  function buildRecording(capture, answeredAt, isLive) {
    try {
      const remote = capture.remote.length ? packPcm(joinBase64(capture.remote), capture.remoteStart, answeredAt) : null;
      let local = null;
      if (isLive) {
        local = capture.local.length ? packPcm(joinBase64(capture.local), capture.localStart, answeredAt) : null;
      } else if (capture.tap.length && capture.tapRate) {
        local = packPcm(resampleTo16k(capture.tap, capture.tapRate), capture.tapStart, answeredAt);
      }
      if (!remote && !local) {
        return { rate: RATE, capture: capture.mode === "none" ? "none" : "empty", remote: null, local: null };
      }
      return { rate: RATE, capture: capture.mode, remote: remote, local: local };
    } catch (err) {
      return { rate: RATE, capture: "error", error: String((err && err.message) || err), remote: null, local: null };
    }
  }

  async function decodeDataUrl(dataUrl) {
    const match = /^data:[^,]*;base64,(.*)$/s.exec(dataUrl || "");
    if (!match) throw new Error("áudio sem data URL");
    const bytes = base64ToBytes(match[1]);
    const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const offline = new Ctx(1, 1, 48000);
    return await new Promise((resolve, reject) => {
      const maybe = offline.decodeAudioData(bytes.buffer, resolve, reject);
      if (maybe && typeof maybe.then === "function") maybe.then(resolve, reject);
    });
  }

  function createBufferPlayer(buffer) {
    const player = {
      isBuffer: true,
      duration: buffer.duration,
      ended: false,
      onended: null,
      ctx: null,
      out: null
    };
    let sourceNode = null;
    let startedAt = 0;
    let offset = 0;

    Object.defineProperty(player, "currentTime", {
      get() {
        if (!player.ctx || !sourceNode) return offset;
        return Math.min(offset + (player.ctx.currentTime - startedAt), player.duration);
      },
      set(value) {
        offset = Math.max(0, Number(value) || 0);
      }
    });

    player.play = function () {
      if (!player.ctx || !player.out) return Promise.reject(new Error("grafo de áudio não montado"));
      const node = player.ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(player.out);
      node.onended = () => {
        if (sourceNode !== node) return;
        offset = player.duration;
        sourceNode = null;
        player.ended = true;
        if (typeof player.onended === "function") player.onended();
      };
      player.ended = false;
      sourceNode = node;
      startedAt = player.ctx.currentTime;
      node.start(0, Math.min(offset, player.duration));
      return Promise.resolve();
    };

    player.pause = function () {
      if (!sourceNode) return;
      offset = player.currentTime;
      const node = sourceNode;
      sourceNode = null;
      try {
        node.onended = null;
        node.stop();
      } catch (err) {
        /* já parado */
      }
    };

    return player;
  }

  async function loadPlayer(dataUrl) {
    const audio = new Audio();
    audio.preload = "auto";

    const loaded = new Promise((resolve) => {
      audio.addEventListener("loadedmetadata", () => resolve(true), { once: true });
      audio.addEventListener("error", () => resolve(false), { once: true });
    });

    audio.src = dataUrl;
    const ok = await Promise.race([loaded, sleep(8000).then(() => false)]);
    const duration = Number(audio.duration);

    if (ok && isFinite(duration) && duration > 0) {
      try {
        audio.currentTime = 0;
      } catch (err) {
        /* alguns formatos não aceitam seek antes do play */
      }
      return audio;
    }

    try {
      return createBufferPlayer(await decodeDataUrl(dataUrl));
    } catch (err) {
      return null;
    }
  }

  function buildGraph(ctx, player, capture) {
    const dest = ctx.createMediaStreamDestination();
    let source;
    let node = null;

    if (player.isBuffer) {
      node = ctx.createGain();
      player.ctx = ctx;
      player.out = node;
      source = node;
    } else {
      source = ctx.createMediaElementSource(player);
    }

    source.connect(dest);

    // Monitor local: ganho controlado pelo painel lateral ("ouvir junto").
    const monitor = ctx.createGain();
    monitor.gain.setValueAtTime(monitorLevel, ctx.currentTime);
    source.connect(monitor);
    monitor.connect(ctx.destination);

    if (capture && !capture.tapNode && ctx.createScriptProcessor) {
      try {
        const tap = ctx.createScriptProcessor(4096, 1, 1);
        capture.tapRate = ctx.sampleRate;
        tap.onaudioprocess = (event) => {
          if (!capture.tapStart) capture.tapStart = Date.now();
          capture.tap.push(new Float32Array(event.inputBuffer.getChannelData(0)));
          if (capture.tap.length > 6000) capture.tap.shift();
        };
        source.connect(tap);
        tap.connect(monitor);
        capture.tapNode = tap;
      } catch (err) {
        /* sem tap: a gravação fica só com o lado remoto */
      }
    }

    return { dest, source, node, monitor };
  }

  /* ---------------------------------------------------------------- *
   * ligação
   * ---------------------------------------------------------------- */

  const CONSENT_TEXT = /sobre a liga[cç][aã]o|about (this|the) call|servi[cç]o seguro da meta|secure service from meta/i;
  const CONSENT_BUTTON = /^(continuar|continue)$/i;

  function clickConsent() {
    try {
      const dialogs = document.querySelectorAll('[role="dialog"], [data-animate-modal-popup="true"], [data-animate-modal-body="true"]');
      for (const dialog of dialogs) {
        if (!CONSENT_TEXT.test(dialog.innerText || "")) continue;
        const buttons = dialog.querySelectorAll('button, [role="button"]');
        for (const button of buttons) {
          const text = (button.innerText || button.getAttribute("aria-label") || "").trim();
          if (CONSENT_BUTTON.test(text)) {
            button.click();
            return true;
          }
        }
      }
    } catch (err) {
      /* DOM mudou */
    }
    return false;
  }

  function isNotOnWhatsApp(err) {
    const code = err && err.code;
    const message = String((err && err.message) || err);
    return code === "contact_not_found" || /does not exist on WhatsApp|contact_not_found|not on WhatsApp/i.test(message);
  }

  async function waitReady(W, limitMs) {
    const deadline = Date.now() + (limitMs || 45000);
    while (Date.now() < deadline) {
      if (W.isReady && W.whatsapp && W.whatsapp.CallStore) return true;
      await sleep(500);
    }
    return false;
  }

  /* Foto de perfil: guarda no painel a imagem que o WhatsApp Web mostrar do
     contato. Roda depois que a conversa e resolvida e nunca atrapalha a ligacao. */
  async function capturePhoto(W, chatId, phone, jobId) {
    try {
      if (!W || !W.contact || typeof W.contact.getProfilePictureUrl !== "function") return;
      const digits = String(phone || "").replace(/\D/g, "");
      let wid = "";
      if (/@c\.us$/i.test(String(chatId || ""))) wid = String(chatId);
      else if (digits) wid = digits + "@c.us";
      if (!wid) return;
      const url = await withTimeout(
        Promise.resolve(W.contact.getProfilePictureUrl(wid, false)),
        6000,
        "getProfilePictureUrl"
      ).catch(() => null);
      if (typeof url === "string" && /^https?:\/\//i.test(url)) {
        post({ kind: "photo", jobId: jobId || null, phone: digits, url: url });
      }
    } catch (err) {
      /* sem foto: a ligacao continua normalmente */
    }
  }

  async function checkExists(W, chatId) {
    const contact = W.contact || {};
    const fn = typeof contact.queryExists === "function"
      ? contact.queryExists.bind(contact)
      : typeof contact.checkNumberStatus === "function"
        ? contact.checkNumberStatus.bind(contact)
        : null;
    if (!fn) return null;

    try {
      const res = await withTimeout(Promise.resolve(fn(chatId)), 10000, "queryExists");
      if (res == null) return null;
      if (res.exists === false || res.numberExists === false) return false;
      const wid = res.wid && (typeof res.wid === "string" ? res.wid : res.wid._serialized);
      return wid || null;
    } catch (err) {
      // incerto: segue para o offer, que responde com o erro real
      return null;
    }
  }

  async function performCall(jobId, opts) {
    const o = opts || {};
    const isLive = o.live === true;
    const hasAudio = !isLive && typeof o.audioDataUrl === "string" && o.audioDataUrl.length > 0;
    const ringLimit = clamp(Number(o.ringMs) || 25000, 3000, 120000);
    const maxCallMs = clamp(Number(o.maxCallMs) || 600000, 10000, 1800000);
    const wantsRecording = o.record === true;
    // "Ouvir junto": o áudio que o contato recebe também toca no computador.
    setMonitorLevel(o.monitor === false ? 0 : clamp(Number(o.monitorLevel) || 0.85, 0, 1));

    const call = { hangup: false };
    activeCall = call;

    const snap = {
      phase: "dialing",
      startedAt: Date.now(),
      answeredAt: null,
      audioMs: 0,
      audioPosMs: 0,
      result: null,
      chatId: o.chatId || null
    };
    const phases = [];

    const emit = (patch) => {
      if (patch) Object.assign(snap, patch);
      snap.at = Date.now();
      if (patch && patch.phase && phases[phases.length - 1] !== patch.phase) phases.push(patch.phase);
      post({ kind: "live", jobId: jobId, snap: JSON.parse(JSON.stringify(snap)) });
    };
    emit({ phase: "dialing" });

    return await runCall();

    async function runCall() {
      const W = window.WPP;
      let store = null;
      let player = null;
      let ctx = null;
      let dest = null;
      let source = null;
      let monitor = null;
      let node = null;
      let capture = null;
      let restoreMic = null;
      let recording = null;
      let listenersOn = false;
      let cleaned = false;
      let answered = false;
      let answeredAt = 0;
      let done = false;
      let result = null;
      let errorMessage = null;
      let sawActiveCall = false;
      let offerSettled = false;
      let chatId = o.chatId || null;

      function stop(name, message) {
        if (done) return;
        done = true;
        result = name;
        if (message) errorMessage = message;
      }

      function audioFinished() {
        if (!player || !player.duration) return false;
        return player.ended === true || player.currentTime >= player.duration - 0.25;
      }

      function onActiveChange() {
        if (done || !store) return;
        if (store.activeCall) {
          sawActiveCall = true;
          return;
        }
        if (answered) stop(audioFinished() ? "listened_full" : "hung_up_during_audio");
        else if (offerSettled) stop("rejected");
      }

      function onConnectedChange() {
        if (done || !store) return;
        const inCall = !!store.isInConnectedCall;

        if (inCall && !answered) {
          answered = true;
          answeredAt = Date.now();
          sawActiveCall = true;
          emit({ phase: "connected", answeredAt: answeredAt });

          if (isLive) {
            emit({ phase: "talking" });
            return;
          }
          if (!player) {
            stop("answered_no_audio");
            return;
          }
          try {
            ctx.resume();
          } catch (err) {
            /* contexto já rodando */
          }
          player.currentTime = 0;
          player.onended = () => stop("listened_full");
          Promise.resolve(player.play())
            .then(() => emit({ phase: "playing" }))
            .catch((err) => stop("error", "Falha ao tocar o áudio: " + ((err && err.message) || err)));
          return;
        }

        if (!inCall && answered) {
          if (isLive) stop("talked");
          else stop(audioFinished() ? "listened_full" : "hung_up_during_audio");
        }
      }

      function setupCapture() {
        const cap = {
          remote: [],
          local: [],
          remoteStart: 0,
          localStart: 0,
          tap: [],
          tapStart: 0,
          tapRate: 0,
          bytes: 0,
          mode: "wajs",
          tapNode: null
        };
        if (!W || !W.call || typeof W.call.enableAudioCapture !== "function") {
          cap.mode = "none";
          return cap;
        }
        cap.onFrame = (frame) => {
          try {
            if (!frame || typeof frame.samples !== "string") return;
            if (cap.bytes > MAX_CAPTURE_BYTES) return;
            const which = frame.source === "local" ? "local" : "remote";
            if (which === "local" && !isLive) return;
            if (!cap[which + "Start"]) cap[which + "Start"] = Date.now();
            cap[which].push(frame.samples);
            cap.bytes += frame.samples.length * 0.75;
          } catch (err) {
            /* frame inválido */
          }
        };
        try {
          W.call.enableAudioCapture({ format: "int16-base64", source: isLive ? "both" : "remote" });
          W.on("call.audio_frame", cap.onFrame);
        } catch (err) {
          cap.mode = "none";
        }
        return cap;
      }

      function stopCapture() {
        if (!capture) return;
        try {
          if (typeof W.removeListener === "function") W.removeListener("call.audio_frame", capture.onFrame);
          else if (typeof W.off === "function") W.off("call.audio_frame", capture.onFrame);
        } catch (err) {
          /* listener já removido */
        }
        try {
          W.call.enableAudioCapture(false);
        } catch (err) {
          /* captura já desligada */
        }
        try {
          if (capture.tapNode) capture.tapNode.onaudioprocess = null;
        } catch (err) {
          /* nó já descartado */
        }
      }

      function buildOutcome(name, message) {
        const finalName = name || "error";
        const ringMs = (answeredAt || Date.now()) - snap.startedAt;
        const position = player ? Math.round((player.currentTime || 0) * 1000) : 0;
        const listenedMs = finalName === "listened_full" && snap.audioMs ? snap.audioMs : position;
        emit({ phase: "ended", result: finalName, audioPosMs: position });
        return {
          ok: finalName !== "error",
          result: finalName,
          error: message || errorMessage || null,
          retry: false,
          ringMs: ringMs,
          listenedMs: listenedMs,
          audioMs: snap.audioMs || 0,
          chatId: chatId,
          states: phases,
          recording: recording
        };
      }

      async function cleanup() {
        if (cleaned) return;
        cleaned = true;

        try {
          if (player) player.pause();
        } catch (err) {
          /* player já parado */
        }

        try {
          if (listenersOn && store) {
            store.off("change:activeCall", onActiveChange);
            store.off("change:isInConnectedCall", onConnectedChange);
          }
        } catch (err) {
          /* store morto */
        }

        try {
          if (store && store.activeCall && W && W.call && typeof W.call.end === "function") {
            await Promise.race([W.call.end(), sleep(5000)]);
          }
        } catch (err) {
          /* chamada já encerrada */
        }

        try {
          if (restoreMic) restoreMic();
        } catch (err) {
          /* patch já desfeito */
        }

        if (capture) {
          stopCapture();
          if (answeredAt) recording = buildRecording(capture, answeredAt, isLive);
        }

        for (const target of [node, source, monitor]) {
          try {
            if (target && typeof target.disconnect === "function") target.disconnect();
          } catch (err) {
            /* nó já desconectado */
          }
        }
        if (monitorNode === monitor) monitorNode = null;
      }

      try {
        if (!W || !W.call || typeof W.call.offer !== "function" || !W.whatsapp || !W.whatsapp.CallStore) {
          await cleanup();
          return buildOutcome("error", "O motor de ligações do WhatsApp Web não está disponível. Recarregue a aba do WhatsApp Web e tente de novo.");
        }

        if (!(await waitReady(W))) {
          await cleanup();
          return buildOutcome("error", "O WhatsApp Web ainda não terminou de conectar. O contato volta para a fila.");
        }

        store = W.whatsapp.CallStore;

        if (!chatId) {
          await cleanup();
          return buildOutcome("error", "O job chegou sem telefone para discar.");
        }

        if (o.checkExists !== false) {
          const found = await checkExists(W, chatId);
          if (found === false) {
            await cleanup();
            return buildOutcome("not_on_whatsapp");
          }
          if (typeof found === "string") chatId = found;
        }
        snap.chatId = chatId;
        capturePhoto(W, chatId, o.phone, jobId);

        if (hasAudio) {
          player = await loadPlayer(o.audioDataUrl);
          if (!player) {
            await cleanup();
            return buildOutcome("error", "Falha ao carregar o áudio da ligação.");
          }
          snap.audioMs = Math.round((player.duration || 0) * 1000);
        }

        if (wantsRecording) capture = setupCapture();

        if (!isLive && player) {
          ctx = getContext();
          try {
            await ctx.resume();
          } catch (err) {
            /* segue: o play avisa se o áudio não puder rodar */
          }
          const graph = buildGraph(ctx, player, capture);
          dest = graph.dest;
          source = graph.source;
          monitor = graph.monitor;
          monitorNode = monitor;
          node = graph.node;

          const media = navigator.mediaDevices;
          if (media && typeof media.getUserMedia === "function" && dest) {
            const original = media.getUserMedia.bind(media);
            restoreMic = () => {
              media.getUserMedia = original;
            };
            media.getUserMedia = async function (constraints) {
              const wantsAudio = !constraints || constraints.audio;
              if (!wantsAudio) return original(constraints);
              try {
                await ctx.resume();
              } catch (err) {
                /* sem gesto: o WhatsApp trata o erro */
              }
              const tracks = dest.stream.getAudioTracks().map((track) => track.clone());
              return new MediaStream(tracks);
            };
          }
        }

        store.on("change:activeCall", onActiveChange);
        store.on("change:isInConnectedCall", onConnectedChange);
        listenersOn = true;

        Promise.resolve()
          .then(() => W.call.offer(chatId, { isVideo: o.isVideo === true }))
          .then(() => {
            offerSettled = true;
            if (!done && !answered) emit({ phase: "ringing" });
          })
          .catch((err) => {
            offerSettled = true;
            if (done) return;
            const message = String((err && err.message) || err);
            if (isNotOnWhatsApp(err)) {
              stop("not_on_whatsapp");
            } else if (/Another call is already being started|call_start_in_progress/i.test(message)) {
              stop("error", "O WhatsApp Web ainda estava preso na ligação anterior. O contato volta para a fila.");
            } else {
              stop("error", "Falha ao ligar: " + message);
            }
          });

        let lastPositionPush = 0;
        let consentClicks = 0;

        while (!done) {
          const now = Date.now();

          if (!answered && consentClicks < 3 && clickConsent()) {
            consentClicks += 1;
            emit({ phase: "dialing" });
          }

          if (call.hangup) {
            stop(isLive && answered ? "talked" : "canceled_by_user");
            break;
          }

          if (!answered && now - snap.startedAt > ringLimit) {
            if (!offerSettled) {
              stop("error", "O WhatsApp não iniciou a chamada (sem resposta do WhatsApp Web em " + Math.round(ringLimit / 1000) + "s).");
            } else if (!sawActiveCall) {
              stop("error", "O WhatsApp não iniciou a chamada nesta aba.");
            } else {
              stop("no_answer");
            }
            break;
          }

          if (answered && player && now - lastPositionPush > 500) {
            lastPositionPush = now;
            emit({ phase: "playing", audioPosMs: Math.round((player.currentTime || 0) * 1000) });
          }

          if (answered && now - answeredAt > maxCallMs) {
            stop(isLive ? "talked" : audioFinished() ? "listened_full" : "answered_no_audio");
            break;
          }

          await sleep(150);
        }

        await cleanup();
        return buildOutcome(result);
      } catch (err) {
        await cleanup();
        return buildOutcome("error", String((err && err.message) || err).slice(0, 300));
      }
    }
  }

  /* ---------------------------------------------------------------- *
   * ponte
   * ---------------------------------------------------------------- */

  async function handle(method, args) {
    switch (method) {
      case "status":
        return await status();
      case "hangup":
        if (activeCall) activeCall.hangup = true;
        return true;
      case "requestMic":
        return await requestMic();
      case "resumeAudio":
        return await resumeAudio();
      case "setMonitor":
        return setMonitorLevel(Array.isArray(args) ? args[0] : args);
      case "sendReply":
        return await sendReply(args[0] || {});
      case "activeChat":
        return activeChatId();
      case "probeCalling":
        return await probeCalling();
      default:
        throw new Error("Método desconhecido: " + method);
    }
  }

  /* ---------------------------------------------------------------- *
   * resposta automatica (mensagem + audio + pdf)
   * ---------------------------------------------------------------- */

  function chatKeyOf(msg) {
    try {
      const chat = msg.chat;
      if (chat) {
        if (typeof chat === "string") return chat;
        if (chat.id && chat.id._serialized) return chat.id._serialized;
        if (chat._serialized) return chat._serialized;
      }
      const remote = msg.id && msg.id.remote;
      if (remote) return typeof remote === "string" ? remote : remote._serialized || null;
    } catch (err) {
      return null;
    }
    return null;
  }

  function dataUrlToFile(dataUrl, filename, mime) {
    const raw = String(dataUrl || "");
    const comma = raw.indexOf(",");
    if (comma < 0) throw new Error("Arquivo da resposta em formato inesperado.");
    const binary = atob(raw.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], filename || "arquivo", { type: mime || "application/octet-stream" });
  }

  function activeChatId() {
    try {
      const W = window.WPP;
      const fn = W && W.chat && W.chat.getActiveChat;
      let chat = null;
      if (typeof fn === "function") chat = fn.call(W.chat);
      if (!chat) {
        const models = chatModels() || [];
        chat = models.find((c) => c && c.active) || null;
      }
      const id = chat && chat.id && (chat.id._serialized || chat.id);
      return id ? String(id) : null;
    } catch (err) {
      return null;
    }
  }

  async function resolveChatId(reply) {
    const W = window.WPP;
    const digits = String(reply.phone || "").replace(/\D/g, "");
    let id = String(reply.chatId || reply.chat_id || "");
    if (/@lid/i.test(id)) {
      if (W && W.contact && typeof W.contact.getPnLidEntry === "function") {
        try {
          const entry = await W.contact.getPnLidEntry(id);
          const pn = entry && entry.phoneNumber && entry.phoneNumber.id;
          if (pn) return String(pn).replace(/\D/g, "") + "@c.us";
        } catch (err) {
          /* segue para o telefone conhecido */
        }
      }
      return digits ? digits + "@c.us" : id;
    }
    if (!id && digits) return digits + "@c.us";
    if (id && !id.includes("@")) return id.replace(/\D/g, "") + "@c.us";
    return id;
  }

  async function sendReply(reply) {
    const W = window.WPP;
    if (!W || !W.chat) throw new Error("O WhatsApp Web ainda não está pronto para enviar.");
    const chatId = await resolveChatId(reply);
    if (!chatId) throw new Error("Resposta sem conversa de destino.");

    if (reply.delayMs) await sleep(Math.min(120000, Number(reply.delayMs) || 0));

    async function deliver(target) {
      const sent = [];
      // 1) audio (como mensagem de voz), 2) PDF com o texto como legenda
      if (reply.audio && reply.audio.dataUrl) {
        const audioName = reply.audio.name || "audio.mp3";
        const audioMime = reply.audio.mime || "audio/mpeg";
        await W.chat.sendFileMessage(target, dataUrlToFile(reply.audio.dataUrl, audioName, audioMime), {
          type: "audio",
          filename: audioName,
          mimetype: audioMime,
          isPtt: /ogg|opus/i.test(audioMime)
        });
        sent.push("audio");
      }
      const caption = String(reply.text || "").trim();
      const captionOnFile = caption && caption.length <= 900 ? caption : "";
      if (reply.document && reply.document.dataUrl) {
        const docName = reply.document.name || "documento.pdf";
        const docMime = reply.document.mime || "application/pdf";
        await W.chat.sendFileMessage(target, dataUrlToFile(reply.document.dataUrl, docName, docMime), {
          type: "document",
          filename: docName,
          mimetype: docMime,
          caption: captionOnFile || undefined
        });
        sent.push("documento");
        if (caption && !captionOnFile) {
          await W.chat.sendTextMessage(target, caption);
          sent.push("mensagem");
        }
      } else if (caption) {
        await W.chat.sendTextMessage(target, caption);
        sent.push("mensagem");
      }
      return { ok: true, sent: sent };
    }

    try {
      return await deliver(chatId);
    } catch (err) {
      // "wid error: invalid" = destino @lid sem numero na cache; tenta pelo telefone
      const message = (err && err.message) || String(err);
      const digits = String(reply.phone || "").replace(/\D/g, "");
      if (digits && /wid|invalid/i.test(message) && !chatId.startsWith(digits)) {
        return await deliver(digits + "@c.us");
      }
      throw err;
    }
  }

  const seenInbound = new Set();

  async function phoneOfChat(chatId) {
    const W = window.WPP;
    const raw = String(chatId || "");
    let digits = raw.replace(/\D/g, "");
    if (/@lid/i.test(raw) && W && W.contact && typeof W.contact.getPnLidEntry === "function") {
      try {
        const entry = await W.contact.getPnLidEntry(raw);
        const pn = entry && entry.phoneNumber && entry.phoneNumber.id;
        if (pn) digits = String(pn).replace(/\D/g, "");
      } catch (err) {
        /* sem o numero na cache: o servidor tenta casar pelo @lid */
      }
    }
    return digits;
  }

  async function onNewMessage(msg) {
    try {
      if (!msg || !msg.id) return;
      if (msg.id.fromMe) return;
      if (msg.isStatusV3 || msg.isNotification) return;
      const chatId = chatKeyOf(msg);
      if (!chatId || chatId.includes("@g.us") || chatId.includes("status@") || chatId.includes("broadcast")) return;
      const key = String(msg.id._serialized || msg.id.id || msg.id) + "|" + chatId;
      if (seenInbound.has(key)) return;
      seenInbound.add(key);
      if (seenInbound.size > 400) seenInbound.clear();
      const phone = await phoneOfChat(chatId);
      post({ kind: "inbound", chatId: chatId, phone: phone, preview: String(msg.body || "").slice(0, 120) });
    } catch (err) {
      /* evento em formato inesperado */
    }
  }

  function hookInbound() {
    const W = window.WPP;
    if (!W || typeof W.on !== "function") return false;
    if (W.__vocalisInbound) return true;
    W.__vocalisInbound = true;
    try {
      W.on("chat.new_message", onNewMessage);
      return true;
    } catch (err) {
      W.__vocalisInbound = false;
      return false;
    }
  }

  hookInbound();
  // o WPP carrega depois e pode ser recriado; o gancho e idempotente
  setInterval(hookInbound, 5000);

  /* rede de seguranca: o evento chat.new_message pode nao chegar (aba em
     segundo plano, conversa arquivada). A varredura olha a ultima mensagem
     de cada conversa e avisa o servidor, sem repetir a mesma mensagem. */
  const inboundMark = new Map();

  function chatModels() {
    const W = window.WPP;
    const store = W && W.whatsapp && W.whatsapp.ChatStore;
    if (!store) return null;
    try {
      if (typeof store.getModelsArray === "function") {
        const list = store.getModelsArray();
        if (list && list.length) return list;
      }
    } catch (err) {
      /* colecao em formato inesperado */
    }
    try {
      if (typeof store.map === "function") {
        const list = store.map((c) => c);
        if (list && list.length) return list;
      }
    } catch (err) {
      /* idem */
    }
    return null;
  }

  let scanReadySent = false;

  function scanInbound() {
    const models = chatModels();
    if (!models || !models.length) return;
    if (!scanReadySent) {
      scanReadySent = true;
      post({ kind: "inboundReady", chats: models.length });
    }
    for (const chat of models) {
      try {
        const wid = chat && chat.id;
        const id = wid && (wid._serialized || wid);
        if (!id) continue;
        if (typeof wid.isUser === "function") {
          if (!wid.isUser()) continue;
        } else if (!/@c\.us|@lid/i.test(String(id))) {
          continue;
        }
        const last = chat.lastMessage;
        if (!last || !last.id) continue;
        const ts = Number(last.t || last.id.t || 0);
        if (!ts) continue;
        const fromMe = last.id.fromMe === true;
        const prev = inboundMark.get(id);
        if (prev === undefined) {
          inboundMark.set(id, ts);
          continue;
        }
        if (ts <= prev) continue;
        inboundMark.set(id, ts);
        if (!fromMe) onNewMessage(last);
      } catch (err) {
        /* conversa em formato inesperado */
      }
    }
    if (inboundMark.size > 800) {
      for (const key of Array.from(inboundMark.keys()).slice(0, 400)) inboundMark.delete(key);
    }
  }

  window.__vocalisScan = true;
  setTimeout(scanInbound, 2500);
  setInterval(scanInbound, 4000);

  function startCall(jobId, opts) {
    if (activeCall) {
      post({
        kind: "done",
        jobId: jobId,
        outcome: {
          ok: false,
          result: "error",
          retry: true,
          error: "Já existe uma ligação em andamento nesta aba.",
          ringMs: 0,
          listenedMs: 0,
          audioMs: 0,
          chatId: (opts && opts.chatId) || null
        }
      });
      return;
    }
    performCall(jobId, opts)
      .then((outcome) => post({ kind: "done", jobId: jobId, outcome: outcome }))
      .catch((err) => {
        post({
          kind: "done",
          jobId: jobId,
          outcome: {
            ok: false,
            result: "error",
            retry: true,
            error: String((err && err.message) || err).slice(0, 300),
            ringMs: 0,
            listenedMs: 0,
            audioMs: 0,
            chatId: (opts && opts.chatId) || null
          }
        });
      })
      .finally(() => {
        activeCall = null;
      });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.__vocalis !== true || event.data.dir !== "toPage") return;
    const msg = event.data;

    if (msg.method === "call" && msg.jobId && msg.opts) {
      startCall(msg.jobId, msg.opts);
      return;
    }

    handle(msg.method, msg.args || [])
      .then((value) => post({ kind: "res", id: msg.id, ok: true, value: value }))
      .catch((err) => post({ kind: "res", id: msg.id, ok: false, error: String((err && err.message) || err).slice(0, 300) }));
  });
})();
