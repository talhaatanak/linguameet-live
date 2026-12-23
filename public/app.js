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
    "meeting-state", "participant-count", "mic-button", "camera-button", "speech-button",
    "caption-toggle", "transcript", "empty-transcript", "clear-transcript", "hand-button",
    "leave-button", "toast", "ended-overlay", "return-button"
  ].map((id) => [id, document.getElementById(id)]));

  let socket;
  let localStream;
  let recognition;
  let speechActive = false;
  let recognitionNetworkFailures = 0;
  let recognitionRestartDelay = 1000;
  let recognitionRestartTimer;
  let captionsEnabled = true;
  let toastTimer;
  const peerConnections = new Map();
  const pendingPeerConnections = new Map();
  const peerCards = new Map();
  const pendingCandidates = new Map();
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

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
    ["mic-button", "camera-button", "speech-button", "caption-toggle", "hand-button", "leave-button"]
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
    socket.on("caption-error", ({ message }) => showToast(message));
  }

  async function translateCaption(text, sourceLang, targetLang) {
    const endpoint = new URL("https://api.mymemory.translated.net/get");
    endpoint.searchParams.set("q", text);
    endpoint.searchParams.set("langpair", `${sourceLang}|${targetLang}`);
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Çeviri servisi HTTP ${response.status}`);
    const data = await response.json();
    if (data.responseStatus !== 200 || typeof data.responseData?.translatedText !== "string") {
      throw new Error(data.responseDetails || "Çeviri yapılamadı");
    }
    return data.responseData.translatedText;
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
    const time = document.createElement("time");
    time.className = "utterance-time";
    time.dateTime = new Date(caption.timestamp).toISOString();
    time.textContent = new Date(caption.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const original = document.createElement("div");
    original.className = "original";
    original.textContent = caption.originalText;
    const translated = document.createElement("div");
    translated.className = "translated";
    translated.textContent = caption.translatedText || "Çeviri deneniyor…";
    top.append(speaker, time);
    article.append(top, original, translated);
    elements.transcript.append(article);
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
    if (!caption.translatedText && caption.sourceLang !== caption.targetLang) {
      translateCaption(caption.originalText, caption.sourceLang, caption.targetLang)
        .then((text) => { translated.textContent = text; })
        .catch((error) => {
          console.error("Could not translate caption in browser:", error);
          translated.textContent = "Çeviri şu anda kullanılamıyor.";
          showToast("Çeviri başarısız oldu; özgün altyazı yukarıda gösteriliyor.");
        });
    }
  }

  function stopRecognition() {
    speechActive = false;
    window.clearTimeout(recognitionRestartTimer);
    if (recognition) {
      recognition.onend = null;
      recognition.stop();
      recognition = null;
    }
    recognitionNetworkFailures = 0;
    recognitionRestartDelay = 1000;
    elements["speech-button"].setAttribute("aria-pressed", "false");
    elements["speech-button"].querySelector(".tool-label").textContent = "Altyazı algıla";
  }

  function startRecognition() {
    if (!SpeechRecognition) {
      showToast("Canlı konuşma tanıma için güncel Chrome veya Edge kullanın.");
      return;
    }
    if (!localStream?.getAudioTracks().some((track) => track.enabled)) {
      showToast("Altyazı algılamak için mikrofonun açık olması gerekir.");
      return;
    }
    speechActive = true;
    recognitionNetworkFailures = 0;
    recognitionRestartDelay = 1000;
    const currentRecognition = new SpeechRecognition();
    recognition = currentRecognition;
    currentRecognition.lang = elements["source-language"].value;
    currentRecognition.continuous = true;
    currentRecognition.interimResults = false;
    currentRecognition.onresult = (event) => {
      recognitionNetworkFailures = 0;
      recognitionRestartDelay = 1000;
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal && result[0]?.transcript.trim()) {
          socket.emit("caption", { text: result[0].transcript });
        }
      }
    };
    currentRecognition.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        stopRecognition();
        setStatus("Tarayıcı konuşma tanıma izni vermedi. Site izinlerini kontrol edin.", true);
      } else if (event.error === "network") {
        recognitionNetworkFailures += 1;
        recognitionRestartDelay = Math.min(8000, 1000 * (2 ** recognitionNetworkFailures));
        if (recognitionNetworkFailures >= 3) {
          stopRecognition();
          const message = /Electron/i.test(navigator.userAgent)
            ? "VS Code gömülü tarayıcısı konuşma tanıma servisine bağlanamıyor. Sayfayı Microsoft Edge veya Google Chrome'un kendi penceresinde açıp yeniden deneyin."
            : "Tarayıcının konuşma tanıma servisine bağlanılamadı. İnternet bağlantısını kontrol edin; sorun sürerse Chrome veya Edge'de yeniden deneyin.";
          setStatus(message, true);
        } else {
          setStatus(`Konuşma tanıma servisine bağlanılamadı; ${recognitionNetworkFailures}/3 yeniden deneme yapılıyor.`, true);
        }
      } else if (event.error === "audio-capture") {
        stopRecognition();
        setStatus("Mikrofon yakalanamadı. Mikrofonun başka bir uygulama tarafından kullanılmadığını kontrol edin.", true);
      } else if (event.error !== "no-speech" && event.error !== "aborted") {
        setStatus(`Konuşma tanıma hatası: ${event.error}`, true);
      }
    };
    currentRecognition.onend = () => {
      if (speechActive && recognition === currentRecognition) {
        recognitionRestartTimer = window.setTimeout(() => {
          if (speechActive && recognition === currentRecognition) {
            try {
              currentRecognition.start();
            } catch (error) {
              stopRecognition();
              setStatus(`Konuşma tanıma yeniden başlatılamadı: ${error.message}`, true);
            }
          }
        }, recognitionRestartDelay);
      }
    };
    try {
      currentRecognition.start();
    } catch (error) {
      stopRecognition();
      setStatus(`Konuşma tanıma başlatılamadı: ${error.message}`, true);
      return;
    }
    elements["speech-button"].setAttribute("aria-pressed", "true");
    elements["speech-button"].querySelector(".tool-label").textContent = "Altyazı algılanıyor";
    setStatus(`Konuşma tanıma açık · ${elements["source-language"].selectedOptions[0].textContent}`);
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
  elements["copy-invite"].addEventListener("click", async () => {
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
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      elements["local-video"].srcObject = localStream;
      elements["local-placeholder"].hidden = true;
      const name = elements["display-name"].value.trim();
      const roomId = elements["room-id"].value.trim();
      elements["local-label"].textContent = `${name} · siz`;
      elements["target-language"].value = elements["join-target-language"].value;
      elements["join-overlay"].hidden = true;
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
    if (!track.enabled && speechActive) stopRecognition();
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
    if (speechActive) stopRecognition();
    else startRecognition();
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
