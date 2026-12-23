const express = require("express");
const http = require("node:http");
const path = require("node:path");
const { Server } = require("socket.io");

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
  if (source === target) return text;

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

  const endpoint = new URL("https://api.mymemory.translated.net/get");
  endpoint.searchParams.set("q", text);
  endpoint.searchParams.set("langpair", `${source}|${target}`);
  const result = await fetch(endpoint, { signal: AbortSignal.timeout(10000) });
  if (!result.ok) throw new Error(`Çeviri servisi HTTP ${result.status}`);
  const data = await result.json();
  if (data.responseStatus !== 200 || typeof data.responseData?.translatedText !== "string") {
    throw new Error(data.responseDetails || "Çeviri yapılamadı");
  }
  return data.responseData.translatedText;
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

  socket.on("caption", async (payload) => {
    const roomId = socket.data.roomId;
    if (!roomId || !payload || !validText(payload.text, 500)) return;
    const peers = await io.in(roomId).fetchSockets();
    const cache = new Map();

    await Promise.all(peers.map(async (peer) => {
      const sourceLang = socket.data.sourceLang;
      const targetLang = peer.data.targetLang || sourceLang;
      try {
        if (!cache.has(targetLang)) {
          cache.set(targetLang, translate(payload.text.trim(), sourceLang, targetLang));
        }
        const translatedText = await cache.get(targetLang);
        peer.emit("caption", {
          speaker: socket.data.name,
          sourceLang,
          targetLang,
          originalText: payload.text.trim(),
          translatedText,
          timestamp: Date.now()
        });
      } catch (error) {
        console.error(`Translation failed (${sourceLang} -> ${targetLang}):`, error.message);
        peer.emit("caption", {
          speaker: socket.data.name,
          sourceLang,
          targetLang,
          originalText: payload.text.trim(),
          translatedText: null,
          timestamp: Date.now()
        });
      }
    }));
  });

  socket.on("disconnect", () => {
    if (socket.data.roomId) {
      socket.to(socket.data.roomId).emit("peer-left", { id: socket.id });
    }
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`LinguaMeet is running at http://localhost:${port}`);
});
