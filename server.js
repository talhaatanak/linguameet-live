const express = require("express");
const http = require("node:http");
const path = require("node:path");
const { Server } = require("socket.io");
const WebSocket = require("ws");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const port = Number(process.env.PORT || 3000);
const publicDirectory = path.join(__dirname, "public");
const supportedLanguages = new Set(["tr", "en", "uk", "de", "fr", "es"]);

app.use(express.static(publicDirectory));

app.get("/api/config", (request, response) => {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];

  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(",").map((url) => url.trim()).filter(Boolean),
      username: process.env.TURN_USERNAME || "",
      credential: process.env.TURN_CREDENTIAL || ""
    });
  }

  response.json({ iceServers });
});

async function translate(text, source, target) {
  if (source.toLowerCase() === target.toLowerCase()) return text;

  if (process.env.DEEPL_AUTH_KEY) {
    const result = await fetch("https://api-free.deepl.com/v2/translate", {
      method: "POST",
      headers: {
        "Authorization": `DeepL-Auth-Key ${process.env.DEEPL_AUTH_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        text: [text],
        source_lang: source.toUpperCase(),
        target_lang: target.toUpperCase()
      }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await result.json();
    if (!result.ok) {
      const traceId = result.headers.get("X-Trace-ID");
      throw new Error(`DeepL API HTTP ${result.status}${traceId ? ` (trace: ${traceId})` : ""}: ${data.message || "Çeviri isteği başarısız."}`);
    }
    const translatedText = data.translations?.[0]?.text;
    if (typeof translatedText !== "string") {
      throw new Error("DeepL beklenen çeviri metnini döndürmedi.");
    }
    return translatedText;
  }

  if (process.env.GOOGLE_TRANSLATE_API_KEY) {
    const endpoint = new URL("https://translation.googleapis.com/language/translate/v2");
    endpoint.searchParams.set("key", process.env.GOOGLE_TRANSLATE_API_KEY);
    const result = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ q: text, source, target, format: "text" }),
      signal: AbortSignal.timeout(10000)
    });
    const data = await result.json();
    if (!result.ok) {
      throw new Error(data.error?.message || `Google Translate API HTTP ${result.status}`);
    }
    const translatedText = data.data?.translations?.[0]?.translatedText;
    if (typeof translatedText !== "string") {
      throw new Error("Google Translate beklenen çeviri metnini döndürmedi.");
    }
    return translatedText;
  }

  if (process.env.TRANSLATE_URL) {
    const endpoint = new URL("/translate", process.env.TRANSLATE_URL);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const result = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          q: text,
          source,
          target,
          format: "text",
          api_key: process.env.TRANSLATE_API_KEY || ""
        }),
        signal: controller.signal
      });
      if (!result.ok) throw new Error(`Çeviri servisi HTTP ${result.status}`);
      const data = await result.json();
      if (typeof data.translatedText !== "string") {
        throw new Error("Çeviri servisi beklenen metni döndürmedi");
      }
      return data.translatedText;
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error("Çeviri servisi yapılandırılmamış. Sunucuda DEEPL_AUTH_KEY, GOOGLE_TRANSLATE_API_KEY veya TRANSLATE_URL ayarlayın.");
}

async function broadcastCaption(socket, text) {
  const peers = await io.in(socket.data.roomId).fetchSockets();
  const cache = new Map();

  await Promise.all(peers.map(async (peer) => {
    const sourceLang = socket.data.sourceLang;
    const targetLang = peer.data.targetLang || sourceLang;
    try {
      if (!cache.has(targetLang)) {
        cache.set(targetLang, translate(text, sourceLang, targetLang));
      }
      const translatedText = await cache.get(targetLang);
      peer.emit("caption", {
        speaker: socket.data.name,
        sourceLang,
        targetLang,
        originalText: text,
        translatedText,
        timestamp: Date.now()
      });
    } catch (error) {
      console.error(`Translation failed (${sourceLang} -> ${targetLang}):`, error.message);
      peer.emit("caption", {
        speaker: socket.data.name,
        sourceLang,
        targetLang,
        originalText: text,
        translatedText: null,
        timestamp: Date.now()
      });
    }
  }));
}

function queueCaption(socket, text) {
  const previous = socket.data.captionQueue || Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => broadcastCaption(socket, text));
  socket.data.captionQueue = next;
  return next;
}

function closeTranscription(socket) {
  const transcription = socket.data.transcription;
  if (!transcription) return;
  socket.data.transcription = null;
  if (transcription.readyState === WebSocket.OPEN) {
    transcription.send(JSON.stringify({ type: "CloseStream" }));
  }
  transcription.close();
}

function validText(value, maxLength) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

io.on("connection", (socket) => {
  socket.on("join-room", async (payload, acknowledge) => {
    if (
      !payload ||
      !validText(payload.roomId, 64) ||
      !validText(payload.name, 48) ||
      !supportedLanguages.has(payload.sourceLang) ||
      !supportedLanguages.has(payload.targetLang)
    ) {
      acknowledge?.({ error: "Görüşme bilgileri geçersiz." });
      return;
    }

    const roomId = payload.roomId.trim();
    const existing = await io.in(roomId).fetchSockets();
    socket.data.roomId = roomId;
    socket.data.name = payload.name.trim();
    socket.data.sourceLang = payload.sourceLang;
    socket.data.targetLang = payload.targetLang;
    socket.data.captionQueue = Promise.resolve();
    await socket.join(roomId);

    socket.emit("room-peers", existing.map((peer) => ({
      id: peer.id,
      name: peer.data.name || "Katılımcı"
    })));
    socket.to(roomId).emit("peer-joined", { id: socket.id, name: socket.data.name });
    acknowledge?.({ ok: true, id: socket.id });
  });

  socket.on("set-language", (targetLang, acknowledge) => {
    if (!socket.data.roomId || !supportedLanguages.has(targetLang)) {
      acknowledge?.({ error: "Altyazı dili geçersiz." });
      return;
    }
    socket.data.targetLang = targetLang;
    acknowledge?.({ ok: true });
  });

  socket.on("caption-start", (acknowledge) => {
    if (!socket.data.roomId) {
      acknowledge?.({ error: "Önce görüşmeye katılın." });
      return;
    }
    if (!process.env.DEEPGRAM_API_KEY) {
      acknowledge?.({ error: "Canlı altyazı servisi yapılandırılmamış. Sunucuda DEEPGRAM_API_KEY ayarlanmalı." });
      return;
    }

    closeTranscription(socket);
    socket.data.lastFinalText = "";
    const params = new URLSearchParams({
      model: "nova-3",
      language: socket.data.sourceLang,
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
      interim_results: "true",
      smart_format: "true",
      utterance_end_ms: "1000"
    });
    const transcription = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
      headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` }
    });
    socket.data.transcription = transcription;
    let acknowledged = false;
    const timeout = setTimeout(() => {
      if (acknowledged) return;
      acknowledged = true;
      closeTranscription(socket);
      acknowledge?.({ error: "Konuşma tanıma servisine zamanında bağlanılamadı." });
    }, 10000);

    transcription.on("open", () => {
      clearTimeout(timeout);
      acknowledged = true;
      acknowledge?.({ ok: true });
    });
    transcription.on("message", (rawMessage) => {
      let message;
      try {
        message = JSON.parse(rawMessage.toString());
      } catch (error) {
        console.error("Could not parse transcription response:", error);
        return;
      }
      if (message.type === "Error") {
        const detail = message.description || message.message || "Konuşma tanıma servisi hata verdi.";
        socket.emit("caption-error", { message: detail });
        return;
      }
      const text = message.channel?.alternatives?.[0]?.transcript?.trim();
      if (!text) return;
      if (message.is_final) {
        if (socket.data.lastFinalText === text) return;
        socket.data.lastFinalText = text;
        socket.emit("caption-preview", { text: "" });
        queueCaption(socket, text).catch((error) => {
          console.error("Could not broadcast caption:", error);
          socket.emit("caption-error", { message: "Altyazı görüşmedeki katılımcılara iletilemedi." });
        });
      } else {
        socket.emit("caption-preview", { text });
      }
    });
    transcription.on("error", (error) => {
      clearTimeout(timeout);
      console.error("Transcription provider connection failed:", error.message);
      if (!acknowledged) {
        acknowledged = true;
        acknowledge?.({ error: "Konuşma tanıma servisine bağlanılamadı. API anahtarını ve servis durumunu kontrol edin." });
      } else {
        socket.emit("caption-error", { message: "Konuşma tanıma bağlantısı kesildi. Altyazıyı yeniden başlatın." });
      }
    });
    transcription.on("close", (code) => {
      clearTimeout(timeout);
      if (socket.data.transcription !== transcription) return;
      socket.data.transcription = null;
      if (acknowledged && code !== 1000) {
        socket.emit("caption-error", { message: "Konuşma tanıma bağlantısı kapandı. Altyazıyı yeniden başlatın." });
      }
    });
  });

  socket.on("caption-audio", (audio) => {
    const transcription = socket.data.transcription;
    if (!transcription || transcription.readyState !== WebSocket.OPEN) return;
    if (!(Buffer.isBuffer(audio) || audio instanceof ArrayBuffer || ArrayBuffer.isView(audio))) return;
    const chunk = Buffer.from(audio);
    if (chunk.length === 0 || chunk.length > 32768) return;
    transcription.send(chunk);
  });

  socket.on("caption-stop", () => closeTranscription(socket));

  socket.on("signal", async (payload) => {
    const roomId = socket.data.roomId;
    if (!roomId || !payload || typeof payload.to !== "string") return;
    const peers = await io.in(roomId).fetchSockets();
    if (!peers.some((peer) => peer.id === payload.to)) return;
    io.to(payload.to).emit("signal", {
      from: socket.id,
      description: payload.description,
      candidate: payload.candidate
    });
  });

  socket.on("disconnect", () => {
    closeTranscription(socket);
    if (socket.data.roomId) {
      socket.to(socket.data.roomId).emit("peer-left", { id: socket.id });
    }
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`LinguaMeet is running at http://localhost:${port}`);
});
