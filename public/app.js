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
    "local-video", "local-placeholder", "local-label", "stage-grid", "call-status",
    "caption-overlay",
    "meeting-state", "participant-count", "meeting-copy-invite", "mic-button", "camera-button", "speech-button",
    "caption-toggle", "transcript", "speech-preview", "empty-transcript", "clear-transcript", "hand-button",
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
  const peerConnections = new Map();
  const pendingPeerConnections = new Map();
  const peerCards = new Map();
  const pendingCandidates = new Map();
  const roomFromLink = new URLSearchParams(window.location.search).get("room");
  const roomCodePattern = /^[a-zA-Z0-9_-]{1,64}$/;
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
    ["meeting-copy-invite", "mic-button", "camera-button", "speech-button", "caption-toggle", "hand-button", "leave-button"]
      .forEach((id) => { elements[id].disabled = !enabled; });
  }

  function addPeerCard(peerId, name) {
    if (peerCards.has(peerId)) return;
    const card = document.createElement("article");
    card.className = "video-card";
    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.dataset.peer = peerId;
    const placeholder = document.createElement("div");
    placeholder.className = "video-placeholder";
    placeholder.textContent = name.trim().slice(0, 2).toLocaleUpperCase();
    const label = document.createElement("div");
    label.className = "video-label";
    label.textContent = name;
    card.append(video, placeholder, label);
    elements["stage-grid"].append(card);
    peerCards.set(peerId, { card, video, placeholder, label, name });
    updateParticipantCount();
  }

  function removePeer(peerId) {
    peerConnections.get(peerId)?.close();
    peerConnections.delete(peerId);
    peerCards.get(peerId)?.card.remove();
    peerCards.delete(peerId);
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

      localStream.getTracks().forEach((track) => connection.addTrack(track, localStream));
      connection.onicecandidate = (event) => {
        if (event.candidate) socket.emit("signal", { to: peerId, candidate: event.candidate });
      };
      connection.ontrack = (event) => {
        const peer = peerCards.get(peerId);
        if (!peer) return;
        if (peer.video.srcObject !== event.streams[0]) peer.video.srcObject = event.streams[0];
        peer.placeholder.hidden = true;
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
      elements["speech-preview"].textContent = text ? `Dinleniyor: ${text}` : "";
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
    elements["caption-overlay"].hidden = false;
    const translatedText = caption.translatedText
      || (caption.sourceLang === caption.targetLang ? caption.originalText : "Çeviri kullanılamıyor");
    const overlayLine = document.createElement("div");
    overlayLine.className = "caption-line";
    overlayLine.textContent = translatedText;
    elements["caption-overlay"].append(overlayLine);
    const overlayLines = elements["caption-overlay"].querySelectorAll(".caption-line");
    if (overlayLines.length > 3) overlayLines[0].remove();

    const article = document.createElement("article");
    article.className = "utterance";
    const top = document.createElement("div");
    top.className = "utterance-top";
    const speaker = document.createElement("span");
    speaker.className = "utterance-speaker";
    speaker.textContent = `${caption.speaker} · ${languages[caption.sourceLang] || caption.sourceLang}`;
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
    top.append(speaker, time);
    article.append(top, original, translated);
    elements.transcript.append(article);
    const utterances = elements.transcript.querySelectorAll(".utterance");
    if (utterances.length > 3) {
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
    elements["speech-preview"].textContent = "";
    elements["speech-button"].setAttribute("aria-pressed", "false");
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
      pcm[index] = Math.max(-1, Math.min(1, sample)) < 0
        ? Math.max(-1, Math.min(1, sample)) * 32768
        : Math.max(-1, Math.min(1, sample)) * 32767;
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
      audioContext = new AudioContextClass();
      await audioContext.resume();
      audioSource = audioContext.createMediaStreamSource(localStream);
      audioProcessor = audioContext.createScriptProcessor(4096, 1, 1);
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
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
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
  });

  elements["clear-transcript"].addEventListener("click", () => {
    elements.transcript.querySelectorAll(".utterance").forEach((line) => line.remove());
    elements["caption-overlay"].querySelectorAll(".caption-line").forEach((line) => line.remove());
    elements["caption-overlay"].hidden = true;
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
    localStream?.getTracks().forEach((track) => track.stop());
    elements["ended-overlay"].hidden = false;
  });

  elements["return-button"].addEventListener("click", () => window.location.reload());
})();
