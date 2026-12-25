(() => {
  const languages = {
    tr: "Türkçe",
    en: "English",
    uk: "Ukraynaca",
    de: "Deutsch",
    fr: "Français",
    es: "Español"
  };
  const languageLocales = {
    "uk-UA": "uk",
    "tr-TR": "tr",
    "en-US": "en",
    "de-DE": "de",
    "fr-FR": "fr",
    "es-ES": "es"
  };
  const elements = Object.fromEntries([
    "join-form", "join-overlay", "join-error", "join-button", "display-name", "room-id", "copy-invite",
    "create-room-mode", "join-room-mode", "room-help",
    "source-language", "join-target-language", "target-language", "privacy-consent",
    "local-video", "local-card", "local-placeholder", "local-label", "stage-grid", "call-status",
    "meeting-state", "participant-count", "meeting-copy-invite", "mic-button", "camera-button", "speech-button",
    "camera-settings-button", "camera-settings-dialog", "camera-quality", "camera-effect", "camera-position", "camera-size", "camera-size-value",
    "caption-toggle", "transcript", "speech-preview", "speech-preview-text", "empty-transcript", "clear-transcript", "hand-button",
    "leave-button", "toast", "ended-overlay", "return-button"
  ].map((id) => [id, document.getElementById(id)]));

  let socket;
  let localStream;
  let audioContext;
  let audioSource;
  let audioProcessor;
  let mutedAudio;
  let speechActive = false;
  let captionsEnabled = true;
  let toastTimer;
  let effectRenderer = null;
  let cameraFreePosition = null;
  const peerConnections = new Map();
  const pendingPeerConnections = new Map();
  const peerCards = new Map();
  const pendingCandidates = new Map();
  const roomFromLink = new URLSearchParams(window.location.search).get("room");
  const roomCodePattern = /^[a-zA-Z0-9_-]{1,64}$/;
  const cameraFilters = {
    none: "none",
    vivid: "saturate(1.32) contrast(1.07)",
    warm: "sepia(.24) saturate(1.18)",
    mono: "grayscale(1) contrast(1.08)",
    cool: "hue-rotate(12deg) saturate(1.08)"
  };

  function syncCameraLayout() {
    const position = elements["camera-position"].value;
    const size = Number(elements["camera-size"].value);
    const stage = elements["stage-grid"];
    elements["local-card"].dataset.localPosition = position;
    stage.style.setProperty("--camera-width", `${size}%`);
    stage.style.setProperty("--camera-width-mobile", `${size}vw`);
    elements["camera-size-value"].value = `${size}%`;
    stage.classList.toggle("custom-layout", peerCards.size > 0);
    if (position !== "free") return;

    if (!cameraFreePosition) cameraFreePosition = { x: 12, y: 12 };
    const stageBounds = stage.getBoundingClientRect();
    const cameraBounds = elements["local-card"].getBoundingClientRect();
    const maxX = Math.max(12, stageBounds.width - cameraBounds.width - 12);
    let visibleBottom = stageBounds.bottom;
    if (window.matchMedia("(max-width: 680px)").matches) {
      visibleBottom = Math.min(visibleBottom, document.querySelector(".side-panel").getBoundingClientRect().top - 12);
    }
    const maxY = Math.max(12, visibleBottom - stageBounds.top - cameraBounds.height - 12);
    cameraFreePosition.x = Math.min(Math.max(12, cameraFreePosition.x), maxX);
    cameraFreePosition.y = Math.min(Math.max(12, cameraFreePosition.y), maxY);
    stage.style.setProperty("--camera-left", `${cameraFreePosition.x}px`);
    stage.style.setProperty("--camera-top", `${cameraFreePosition.y}px`);
  }

  function updateEffectResolution() {
    if (!effectRenderer) return;
    const settings = localStream?.getVideoTracks()[0]?.getSettings();
    if (!settings?.width || !settings?.height) return;
    effectRenderer.canvas.width = Math.min(settings.width, 1920);
    effectRenderer.canvas.height = Math.min(settings.height, 1080);
  }

  function stopEffectRenderer(renderer) {
    if (!renderer) return;
    renderer.active = false;
    window.cancelAnimationFrame(renderer.frame);
    renderer.stream.getTracks().forEach((track) => track.stop());
  }

  function getOutgoingVideoTrack() {
    return effectRenderer?.track || localStream?.getVideoTracks()[0];
  }

  async function applyCameraEffect(effect) {
    const sourceTrack = localStream?.getVideoTracks()[0];
    if (!sourceTrack || !cameraFilters[effect]) return;

    const previousRenderer = effectRenderer;
    const previousTrack = previousRenderer?.track || sourceTrack;
    let nextRenderer = null;
    const changedSenders = [];
    try {
      if (effect !== "none") {
        const canvas = document.createElement("canvas");
        const settings = sourceTrack.getSettings();
        canvas.width = Math.min(settings.width || 1280, 1920);
        canvas.height = Math.min(settings.height || 720, 1080);
        const context = canvas.getContext("2d");
        if (!context || !("filter" in context) || typeof canvas.captureStream !== "function") {
          throw new Error("Bu tarayıcı kamera efektlerini desteklemiyor.");
        }
        const stream = canvas.captureStream(30);
        const track = stream.getVideoTracks()[0];
        if (!track) throw new Error("Kamera efekti akışı başlatılamadı.");
        nextRenderer = { canvas, context, stream, track, frame: 0, active: true, effect };
        let lastFrame = 0;
        const drawFrame = (timestamp) => {
          if (!nextRenderer.active) return;
          if (timestamp - lastFrame >= 1000 / 30
            && elements["local-video"].readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            context.filter = cameraFilters[effect];
            context.drawImage(elements["local-video"], 0, 0, canvas.width, canvas.height);
            lastFrame = timestamp;
          }
          nextRenderer.frame = window.requestAnimationFrame(drawFrame);
        };
        nextRenderer.frame = window.requestAnimationFrame(drawFrame);
      }

      const nextTrack = nextRenderer?.track || sourceTrack;
      for (const connection of peerConnections.values()) {
        const sender = connection.getSenders().find((item) => item.track?.kind === "video");
        if (!sender) continue;
        await sender.replaceTrack(nextTrack);
        changedSenders.push(sender);
      }
    } catch (error) {
      for (const sender of changedSenders) {
        try {
          await sender.replaceTrack(previousTrack);
        } catch (rollbackError) {
          console.error("Could not restore the previous camera track:", rollbackError);
        }
      }
      stopEffectRenderer(nextRenderer);
      elements["camera-effect"].value = previousRenderer?.effect || "none";
      console.error("Could not apply camera effect:", error);
      showToast(error.message || "Kamera efekti uygulanamadı.");
      return;
    }

    effectRenderer = nextRenderer;
    elements["local-video"].style.filter = cameraFilters[effect];
    elements["camera-effect"].dataset.applied = effect;
    stopEffectRenderer(previousRenderer);
    showToast(effect === "none" ? "Doğal kamera görüntüsü seçildi" : "Kamera efekti görüşmeye uygulandı");
  }

  async function applyCameraQuality(value) {
    const track = localStream?.getVideoTracks()[0];
    if (!track) return;
    const previousValue = elements["camera-quality"].dataset.applied || "1280x720";
    const [width, height] = value.split("x").map(Number);
    try {
      await track.applyConstraints({
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 30, max: 30 }
      });
      elements["camera-quality"].dataset.applied = value;
      updateEffectResolution();
      const actual = track.getSettings();
      const actualQuality = actual.width && actual.height ? `${actual.width}×${actual.height}` : "seçilen kalite";
      showToast(actual.width < width || actual.height < height
        ? `Cihazın desteklediği en iyi kalite kullanılıyor: ${actualQuality}`
        : `Kamera kalitesi güncellendi: ${actualQuality}`);
    } catch (error) {
      elements["camera-quality"].value = previousValue;
      console.error("Could not apply camera quality:", error);
      showToast("Kamera kalitesi uygulanamadı; önceki ayar korundu.");
    }
  }

  const transcriptResizeObserver = "ResizeObserver" in window
    ? new ResizeObserver((entries) => entries.forEach(({ target }) => updateExpandableText(target)))
    : null;

  function updateExpandableText(textElement) {
    if (!textElement.isConnected || !textElement.clientWidth || textElement.getClientRects().length === 0) return;
    if (textElement.classList.contains("text-expanded")) return;
    const overflowing = textElement.scrollWidth > textElement.clientWidth + 1;
    textElement.dataset.expandable = String(overflowing);
    if (!overflowing) {
      textElement.classList.remove("text-truncated", "text-expanded");
      textElement.removeAttribute("role");
      textElement.removeAttribute("tabindex");
      textElement.removeAttribute("aria-expanded");
      textElement.removeAttribute("title");
      return;
    }
    textElement.setAttribute("role", "button");
    textElement.setAttribute("tabindex", "0");
    textElement.setAttribute("aria-expanded", String(textElement.classList.contains("text-expanded")));
    textElement.setAttribute("title", textElement.classList.contains("text-expanded") ? "Metni kısalt" : "Devamını oku");
    textElement.classList.toggle("text-truncated", !textElement.classList.contains("text-expanded"));
  }
  function generateRoomCode() {
    const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
    const randomBytes = window.crypto.getRandomValues(new Uint8Array(12));
    return Array.from(randomBytes, (byte) => alphabet[byte % alphabet.length]).join("");
  }

  if (roomFromLink && roomCodePattern.test(roomFromLink)) {
    elements["room-id"].value = roomFromLink;
    elements["join-room-mode"].setAttribute("aria-pressed", "true");
    elements["create-room-mode"].setAttribute("aria-pressed", "false");
    elements["room-id"].placeholder = "Davet bağlantısından dolduruldu";
    elements["room-help"].textContent = "Paylaşılan oda koduyla katılıyorsunuz.";
  } else {
    elements["room-id"].value = generateRoomCode();
  }

  function setStatus(message, isError = false) {
    elements["call-status"].textContent = message;
    elements["call-status"].classList.toggle("error-text", isError);
  }

  function showToast(message) {
    elements.toast.textContent = message;
    elements.toast.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => elements.toast.classList.remove("show"), 2600);
  }

  function updateParticipantCount() {
    const count = peerCards.size + (localStream ? 1 : 0);
    elements["participant-count"].textContent = count ? ` · ${count} katılımcı` : "";
  }

  function enableCallControls(enabled) {
    ["meeting-copy-invite", "mic-button", "camera-button", "camera-settings-button", "speech-button", "caption-toggle", "hand-button", "leave-button"]
      .forEach((id) => { elements[id].disabled = !enabled; });
  }

  function addPeerCard(peerId, name) {
    if (peerCards.has(peerId)) return;
    const card = document.createElement("article");
    card.className = "video-card";
    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.dataset.peer = peerId;
    const audio = document.createElement("audio");
    audio.autoplay = true;
    audio.playsInline = true;
    audio.className = "peer-audio";
    audio.setAttribute("aria-hidden", "true");
    const placeholder = document.createElement("div");
    placeholder.className = "video-placeholder";
    placeholder.textContent = name.trim().slice(0, 2).toLocaleUpperCase();
    const label = document.createElement("div");
    label.className = "video-label";
    label.textContent = name;
    card.append(video, audio, placeholder, label);
    elements["stage-grid"].append(card);
    peerCards.set(peerId, { card, video, audio, stream: new MediaStream(), placeholder, label, name });
    syncCameraLayout();
    updateParticipantCount();
  }

  function removePeer(peerId) {
    peerConnections.get(peerId)?.close();
    peerConnections.delete(peerId);
    peerCards.get(peerId)?.card.remove();
    peerCards.delete(peerId);
    syncCameraLayout();
    updateParticipantCount();
  }

  function createPeerConnection(peerId, name) {
    if (peerConnections.has(peerId)) return Promise.resolve(peerConnections.get(peerId));
    if (pendingPeerConnections.has(peerId)) return pendingPeerConnections.get(peerId);

    const creation = (async () => {
      const response = await fetch("/api/config");
      if (!response.ok) throw new Error("Görüşme yapılandırması alınamadı.");
      const config = await response.json();
      const connection = new RTCPeerConnection({ iceServers: config.iceServers });
      peerConnections.set(peerId, connection);
      addPeerCard(peerId, name);

      localStream.getAudioTracks().forEach((track) => connection.addTrack(track, localStream));
      const videoTrack = getOutgoingVideoTrack();
      if (videoTrack) connection.addTrack(videoTrack, localStream);
      connection.onicecandidate = (event) => {
        if (event.candidate) socket.emit("signal", { to: peerId, candidate: event.candidate });
      };
      connection.ontrack = (event) => {
        const peer = peerCards.get(peerId);
        if (!peer) return;
        const stream = event.streams[0] || peer.stream;
        if (!event.streams[0] && !stream.getTracks().includes(event.track)) stream.addTrack(event.track);
        if (peer.video.srcObject !== stream) peer.video.srcObject = stream;
        if (peer.audio.srcObject !== stream) peer.audio.srcObject = stream;
        peer.placeholder.hidden = true;
        if (event.track.kind === "audio") {
          peer.audio.play().catch((error) => {
            console.warn("Could not start remote audio playback:", error);
            showToast("Katılımcı sesini başlatmak için görüşme ekranına dokunun.");
          });
        } else {
          peer.video.play().catch((error) => console.warn("Could not start remote video playback:", error));
        }
      };
      connection.onconnectionstatechange = () => {
        if (connection.connectionState === "failed") {
          setStatus(`${name} ile bağlantı kurulamadı. Bu ağ için TURN sunucusu gerekebilir.`, true);
        }
      };
      return connection;
    })();

    pendingPeerConnections.set(peerId, creation);
    creation.finally(() => {
      if (pendingPeerConnections.get(peerId) === creation) pendingPeerConnections.delete(peerId);
    }).catch((error) => console.error("Could not create peer connection:", error));
    return creation;
  }

  async function negotiateOffer(peerId, name) {
    const connection = await createPeerConnection(peerId, name);
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    socket.emit("signal", { to: peerId, description: connection.localDescription });
  }

  function connectSocket(roomId, name, sourceLang) {
    socket = window.io();
    socket.on("connect", () => {
      const targetLang = elements["target-language"].value;
      socket.emit("join-room", { roomId, name, sourceLang: languageLocales[sourceLang], targetLang }, (result) => {
        if (result?.error) {
          setStatus(result.error, true);
          return;
        }
        elements["meeting-state"].textContent = `Görüşmede · ${roomId}`;
        setStatus("Bağlandınız. Konuşmanız için altyazı algılamayı başlatın.");
        enableCallControls(true);
      });
    });

    socket.on("connect_error", (error) => {
      setStatus(`Görüşme sunucusuna bağlanılamadı: ${error.message}`, true);
    });

    socket.on("room-peers", async (peers) => {
      for (const peer of peers) {
        if (socket.id.localeCompare(peer.id) > 0) {
          addPeerCard(peer.id, peer.name);
          continue;
        }
        try {
          await negotiateOffer(peer.id, peer.name);
        } catch (error) {
          console.error("Could not establish peer connection:", error);
          setStatus(`${peer.name} ile bağlantı başlatılamadı.`, true);
        }
      }
    });

    socket.on("peer-joined", ({ id, name: peerName }) => {
      addPeerCard(id, peerName);
      showToast(`${peerName} görüşmeye katıldı`);
      if (socket.id.localeCompare(id) < 0) {
        negotiateOffer(id, peerName).catch((error) => {
          console.error("Could not establish peer connection:", error);
          setStatus(`${peerName} ile bağlantı başlatılamadı.`, true);
        });
      }
    });

    socket.on("peer-left", ({ id }) => {
      const peer = peerCards.get(id);
      if (peer) showToast(`${peer.name} görüşmeden ayrıldı`);
      removePeer(id);
    });

    socket.on("signal", async ({ from, description, candidate }) => {
      try {
        const peerName = peerCards.get(from)?.name || "Katılımcı";
        const connection = await createPeerConnection(from, peerName);
        if (description) {
          await connection.setRemoteDescription(description);
          const candidates = pendingCandidates.get(from) || [];
          pendingCandidates.delete(from);
          for (const pendingCandidate of candidates) {
            await connection.addIceCandidate(pendingCandidate);
          }
          if (description.type === "offer") {
            const answer = await connection.createAnswer();
            await connection.setLocalDescription(answer);
            socket.emit("signal", { to: from, description: connection.localDescription });
          }
        } else if (candidate) {
          if (connection.remoteDescription) {
            await connection.addIceCandidate(candidate);
          } else {
            const candidates = pendingCandidates.get(from) || [];
            candidates.push(candidate);
            pendingCandidates.set(from, candidates);
          }
        }
      } catch (error) {
        console.error("Could not process WebRTC signal:", error);
        setStatus("Görüşme bağlantısı kurulurken hata oluştu.", true);
      }
    });

    socket.on("caption", addCaption);
    socket.on("caption-preview", ({ text }) => {
      elements["speech-preview-text"].textContent = text || "";
      elements["speech-preview"].hidden = !text;
    });
    socket.on("caption-error", ({ message }) => {
      stopRecognition();
      setStatus(message, true);
      showToast(message);
    });
  }

  function addCaption(caption) {
    elements["empty-transcript"].hidden = true;

    const article = document.createElement("article");
    article.className = "utterance";
    const top = document.createElement("div");
    top.className = "utterance-top";
    const speaker = document.createElement("span");
    speaker.className = "utterance-speaker";
    speaker.textContent = `${caption.speaker} · ${languages[caption.sourceLang] || caption.sourceLang}`;
    const finalState = document.createElement("span");
    finalState.className = "caption-state";
    finalState.textContent = "KESİN";
    const time = document.createElement("time");
    time.className = "utterance-time";
    time.dateTime = new Date(caption.timestamp).toISOString();
    time.textContent = new Date(caption.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const original = document.createElement("div");
    original.className = "original";
    original.textContent = caption.originalText;
    const translated = document.createElement("div");
    translated.className = "translated";
    translated.textContent = caption.translatedText
      || (caption.sourceLang === caption.targetLang ? caption.originalText : "Çeviri kullanılamıyor; özgün metin yukarıda.");
    top.append(speaker, finalState, time);
    article.append(top);
    if (caption.sourceLang !== caption.targetLang) article.append(original);
    article.append(translated);
    elements.transcript.append(article);
    article.querySelectorAll(".original, .translated").forEach((textElement) => {
      updateExpandableText(textElement);
      transcriptResizeObserver?.observe(textElement);
    });
    const utterances = elements.transcript.querySelectorAll(".utterance");
    if (utterances.length > 3) {
      utterances[0].querySelectorAll(".original, .translated").forEach((textElement) => transcriptResizeObserver?.unobserve(textElement));
      utterances[0].remove();
    }
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
  }

  function stopRecognition(notifyServer = true) {
    speechActive = false;
    if (notifyServer && socket?.connected) socket.emit("caption-stop");
    if (audioProcessor) {
      audioProcessor.onaudioprocess = null;
      audioProcessor.disconnect();
      audioProcessor = null;
    }
    audioSource?.disconnect();
    audioSource = null;
    mutedAudio?.disconnect();
    mutedAudio = null;
    if (audioContext) {
      audioContext.close().catch((error) => console.error("Could not close audio processing:", error));
      audioContext = null;
    }
    elements["speech-preview"].hidden = true;
    elements["speech-preview-text"].textContent = "";
    elements["speech-button"].setAttribute("aria-pressed", "false");
    elements["speech-button"].setAttribute("aria-label", "Altyazı algıla");
    elements["speech-button"].title = "Altyazı algıla";
    elements["speech-button"].querySelector(".tool-label").textContent = "Altyazı algıla";
  }

  function convertToPcm16(input, inputRate, outputRate = 16000) {
    const outputLength = Math.floor(input.length * outputRate / inputRate);
    const pcm = new Int16Array(outputLength);
    for (let index = 0; index < outputLength; index += 1) {
      const sourcePosition = index * inputRate / outputRate;
      const left = Math.floor(sourcePosition);
      const right = Math.min(left + 1, input.length - 1);
      const fraction = sourcePosition - left;
      const sample = input[left] * (1 - fraction) + input[right] * fraction;
      const clampedSample = Math.max(-1, Math.min(1, sample));
      pcm[index] = clampedSample < 0 ? clampedSample * 32768 : clampedSample * 32767;
    }
    return pcm;
  }

  async function startRecognition() {
    if (!localStream?.getAudioTracks().some((track) => track.enabled)) {
      showToast("Altyazı algılamak için mikrofonun açık olması gerekir.");
      return;
    }
    if (!socket?.connected) {
      showToast("Altyazı için önce görüşme sunucusuna bağlanın.");
      return;
    }

    const button = elements["speech-button"];
    button.disabled = true;
    setStatus("Canlı altyazı servisine bağlanılıyor…");
    try {
      const result = await new Promise((resolve, reject) => {
        socket.timeout(10000).emit("caption-start", (error, response) => {
          if (error) reject(new Error("Canlı altyazı servisi yanıt vermedi."));
          else if (response?.error) reject(new Error(response.error));
          else resolve(response);
        });
      });
      if (!result?.ok) throw new Error("Canlı altyazı bağlantısı kurulamadı.");

      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error("Bu tarayıcıda canlı ses işleme desteklenmiyor.");
      audioContext = new AudioContextClass({ latencyHint: "interactive" });
      await audioContext.resume();
      audioSource = audioContext.createMediaStreamSource(localStream);
      audioProcessor = audioContext.createScriptProcessor(2048, 1, 1);
      mutedAudio = audioContext.createGain();
      mutedAudio.gain.value = 0;
      audioProcessor.onaudioprocess = (event) => {
        if (!speechActive || !socket?.connected) return;
        const samples = convertToPcm16(event.inputBuffer.getChannelData(0), audioContext.sampleRate);
        if (samples.length) socket.emit("caption-audio", samples.buffer);
      };
      audioSource.connect(audioProcessor);
      audioProcessor.connect(mutedAudio);
      mutedAudio.connect(audioContext.destination);

      speechActive = true;
      button.setAttribute("aria-pressed", "true");
      button.setAttribute("aria-label", "Altyazıyı durdur");
      button.title = "Altyazıyı durdur";
      button.querySelector(".tool-label").textContent = "Altyazı açık · durdur";
      setStatus(`Canlı altyazı açık · ${elements["source-language"].selectedOptions[0].textContent}`);
    } catch (error) {
      stopRecognition();
      setStatus(error.message || "Canlı altyazı başlatılamadı.", true);
      showToast(error.message || "Canlı altyazı başlatılamadı.");
    } finally {
      button.disabled = false;
    }
  }

  elements["join-target-language"].addEventListener("change", (event) => {
    elements["target-language"].value = event.target.value;
  });
  elements["create-room-mode"].addEventListener("click", () => {
    elements["create-room-mode"].setAttribute("aria-pressed", "true");
    elements["join-room-mode"].setAttribute("aria-pressed", "false");
    elements["room-id"].value = generateRoomCode();
    elements["room-id"].placeholder = "Otomatik oluşturuldu";
    elements["room-help"].textContent = "Bu yeni odanın kodunu diğer katılımcılarla paylaşın.";
  });
  elements["join-room-mode"].addEventListener("click", () => {
    elements["create-room-mode"].setAttribute("aria-pressed", "false");
    elements["join-room-mode"].setAttribute("aria-pressed", "true");
    elements["room-id"].value = "";
    elements["room-id"].placeholder = "Oda sahibinin verdiği kodu yazın";
    elements["room-help"].textContent = "Katılmak istediğiniz odanın kodunu ev sahibinden alın ve buraya yazın.";
    elements["room-id"].focus();
  });
  async function copyInviteLink() {
    const roomId = elements["room-id"].value.trim();
    if (!roomCodePattern.test(roomId)) {
      showToast("Geçerli bir görüşme kodu girin.");
      return;
    }
    const inviteUrl = new URL(window.location.href);
    inviteUrl.search = "";
    inviteUrl.searchParams.set("room", roomId);
    try {
      await navigator.clipboard.writeText(inviteUrl.toString());
      showToast("Davet bağlantısı kopyalandı.");
    } catch (error) {
      console.error("Could not copy meeting invite:", error);
      showToast("Bağlantı kopyalanamadı; görüşme kodunu katılımcıyla paylaşın.");
    }
  }
  elements["copy-invite"].addEventListener("click", copyInviteLink);
  elements["meeting-copy-invite"].addEventListener("click", copyInviteLink);
  elements["camera-settings-button"].addEventListener("click", () => {
    if (typeof elements["camera-settings-dialog"].showModal === "function") {
      elements["camera-settings-dialog"].showModal();
    } else {
      showToast("Kamera ayarları bu tarayıcıda desteklenmiyor.");
    }
  });
  elements["camera-quality"].addEventListener("change", (event) => applyCameraQuality(event.target.value));
  elements["camera-effect"].addEventListener("change", (event) => applyCameraEffect(event.target.value));
  elements["camera-position"].addEventListener("change", syncCameraLayout);
  elements["camera-size"].addEventListener("input", syncCameraLayout);
  syncCameraLayout();

  const cameraDragHandle = elements["local-label"];
  let activeCameraPointer = null;
  cameraDragHandle.addEventListener("pointerdown", (event) => {
    if (!elements["stage-grid"].classList.contains("custom-layout") || event.button !== 0) return;
    event.preventDefault();
    activeCameraPointer = event.pointerId;
    cameraDragHandle.setPointerCapture(event.pointerId);
  });
  cameraDragHandle.addEventListener("pointermove", (event) => {
    if (activeCameraPointer !== event.pointerId) return;
    const bounds = elements["stage-grid"].getBoundingClientRect();
    const cameraBounds = elements["local-card"].getBoundingClientRect();
    let visibleBottom = bounds.bottom;
    if (window.matchMedia("(max-width: 680px)").matches) {
      visibleBottom = Math.min(visibleBottom, document.querySelector(".side-panel").getBoundingClientRect().top - 12);
    }
    cameraFreePosition = {
      x: Math.min(Math.max(12, event.clientX - bounds.left - cameraBounds.width / 2), Math.max(12, bounds.width - cameraBounds.width - 12)),
      y: Math.min(Math.max(12, event.clientY - bounds.top - cameraBounds.height / 2), Math.max(12, visibleBottom - bounds.top - cameraBounds.height - 12))
    };
    elements["camera-position"].value = "free";
    syncCameraLayout();
  });
  const finishCameraDrag = (event) => {
    if (activeCameraPointer !== event.pointerId) return;
    activeCameraPointer = null;
    if (cameraDragHandle.hasPointerCapture(event.pointerId)) cameraDragHandle.releasePointerCapture(event.pointerId);
  };
  cameraDragHandle.addEventListener("pointerup", finishCameraDrag);
  cameraDragHandle.addEventListener("pointercancel", finishCameraDrag);
  cameraDragHandle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const [vertical, horizontal] = elements["camera-position"].value.split("-");
    if (elements["camera-position"].value === "free") {
      const bounds = elements["stage-grid"].getBoundingClientRect();
      const cameraBounds = elements["local-card"].getBoundingClientRect();
      const step = 20;
      if (!cameraFreePosition) cameraFreePosition = { x: 12, y: 12 };
      cameraFreePosition.x += event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      cameraFreePosition.y += event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      cameraFreePosition.x = Math.min(Math.max(12, cameraFreePosition.x), bounds.width - cameraBounds.width - 12);
      cameraFreePosition.y = Math.min(Math.max(12, cameraFreePosition.y), bounds.height - cameraBounds.height - 12);
      syncCameraLayout();
      return;
    }
    const nextHorizontal = event.key === "ArrowLeft" ? "left" : event.key === "ArrowRight" ? "right" : horizontal;
    const nextVertical = event.key === "ArrowUp" ? "top" : event.key === "ArrowDown" ? "bottom" : vertical;
    elements["camera-position"].value = `${nextVertical}-${nextHorizontal}`;
    syncCameraLayout();
  });
  function toggleExpandedTranscriptText(target) {
    if (!(target instanceof HTMLElement) || target.dataset.expandable !== "true") return;
    const expanded = target.classList.toggle("text-expanded");
    target.setAttribute("aria-expanded", String(expanded));
    target.setAttribute("title", expanded ? "Metni kısalt" : "Devamını oku");
    target.classList.toggle("text-truncated", !expanded);
  }
  elements.transcript.addEventListener("click", (event) => {
    const target = event.target.closest(".original, .translated");
    if (target) toggleExpandedTranscriptText(target);
  });
  elements.transcript.addEventListener("keydown", (event) => {
    const target = event.target.closest(".original, .translated");
    if (target && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      toggleExpandedTranscriptText(target);
    }
  });
  window.addEventListener("resize", () => {
    syncCameraLayout();
    elements.transcript.querySelectorAll(".original, .translated").forEach(updateExpandableText);
  });
  elements["target-language"].addEventListener("change", () => {
    if (socket?.connected) {
      socket.emit("set-language", elements["target-language"].value, (result) => {
        if (result?.error) showToast(result.error);
      });
    }
  });

  elements["join-form"].addEventListener("submit", async (event) => {
    event.preventDefault();
    elements["join-error"].textContent = "";
    elements["join-button"].disabled = true;
    elements["join-button"].textContent = "Odaya katılınıyor…";
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Mikrofon/kamera için tarayıcı desteği yok; HTTPS veya localhost kullanın.");
      }
      const [cameraWidth, cameraHeight] = elements["camera-quality"].value.split("x").map(Number);
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: { ideal: true },
          noiseSuppression: { ideal: true },
          autoGainControl: { ideal: true },
          channelCount: { ideal: 1 }
        },
        video: {
          width: { ideal: cameraWidth },
          height: { ideal: cameraHeight },
          frameRate: { ideal: 30, max: 30 }
        }
      });
      elements["local-video"].srcObject = localStream;
      elements["local-placeholder"].hidden = true;
      const name = elements["display-name"].value.trim();
      const roomId = elements["room-id"].value.trim();
      elements["local-label"].textContent = `${name} · siz`;
      elements["target-language"].value = elements["join-target-language"].value;
      elements["join-overlay"].hidden = true;
      document.querySelector(".workspace").classList.add("meeting-active");
      enableCallControls(false);
      updateParticipantCount();
      connectSocket(roomId, name, elements["source-language"].value);
    } catch (error) {
      localStream?.getTracks().forEach((track) => track.stop());
      localStream = null;
      elements["join-error"].textContent = error.message || "Mikrofon/kamera erişimi başarısız oldu.";
    } finally {
      elements["join-button"].disabled = false;
      elements["join-button"].textContent = "Odaya katıl";
    }
  });

  elements["mic-button"].addEventListener("click", () => {
    const track = localStream?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    elements["mic-button"].setAttribute("aria-pressed", String(!track.enabled));
    elements["mic-button"].setAttribute("aria-label", track.enabled ? "Mikrofon açık" : "Mikrofon kapalı");
    elements["mic-button"].title = track.enabled ? "Mikrofon açık" : "Mikrofon kapalı";
    elements["mic-button"].querySelector(".tool-label").textContent = track.enabled ? "Mikrofon" : "Mikrofon kapalı";
    if (!track.enabled && speechActive) {
      stopRecognition();
      setStatus("Mikrofon kapalı; altyazı algılama durduruldu.");
    }
    showToast(track.enabled ? "Mikrofon açıldı" : "Mikrofon kapatıldı");
  });

  elements["camera-button"].addEventListener("click", () => {
    const track = localStream?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    elements["camera-button"].setAttribute("aria-pressed", String(!track.enabled));
    elements["camera-button"].querySelector(".tool-label").textContent = track.enabled ? "Kamera" : "Kamera kapalı";
    elements["local-placeholder"].hidden = track.enabled;
    showToast(track.enabled ? "Kamera açıldı" : "Kamera kapatıldı");
  });

  elements["speech-button"].addEventListener("click", () => {
    if (speechActive) {
      stopRecognition();
      setStatus("Altyazı algılama durduruldu.");
    } else {
      startRecognition();
    }
  });

  elements["caption-toggle"].addEventListener("click", () => {
    captionsEnabled = !captionsEnabled;
    elements["transcript"].hidden = !captionsEnabled;
    elements["caption-toggle"].setAttribute("aria-pressed", String(captionsEnabled));
    elements["caption-toggle"].textContent = captionsEnabled ? "Altyazıları kapat" : "Altyazıları aç";
    elements["caption-toggle"].classList.toggle("off", !captionsEnabled);
    if (captionsEnabled) {
      requestAnimationFrame(() => elements.transcript.querySelectorAll(".original, .translated").forEach(updateExpandableText));
    }
  });

  elements["clear-transcript"].addEventListener("click", () => {
    elements.transcript.querySelectorAll(".utterance").forEach((line) => line.remove());
    elements["empty-transcript"].hidden = false;
  });

  elements["hand-button"].addEventListener("click", () => {
    const raised = elements["hand-button"].getAttribute("aria-pressed") !== "true";
    elements["hand-button"].setAttribute("aria-pressed", String(raised));
    elements["hand-button"].querySelector(".tool-label").textContent = raised ? "El kaldırıldı" : "El kaldır";
    showToast(raised ? "El kaldırıldı" : "El indirildi");
  });

  elements["leave-button"].addEventListener("click", () => {
    stopRecognition();
    socket?.disconnect();
    peerConnections.forEach((connection) => connection.close());
    peerConnections.clear();
    pendingCandidates.clear();
    peerCards.clear();
    stopEffectRenderer(effectRenderer);
    effectRenderer = null;
    localStream?.getTracks().forEach((track) => track.stop());
    elements["ended-overlay"].hidden = false;
  });

  elements["return-button"].addEventListener("click", () => window.location.reload());
})();
