// UNIFUTBOL 3D - servidor local SIN dependencias (solo Node.js, nada de npm install)
//  - sirve juego.html, control.html, lib/ y modo3dmedia/
//  - genera modo3dmedia/_indice.json solo (escanea las carpetas)
//  - relay WebSocket en /ws entre el juego (host) y los mandos (pads)
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const PORT = parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "0.0.0.0";

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".ico": "image/x-icon"
};

// ---------- índice de ligas (modo3dmedia/_indice.json) ----------
function buildIndex() {
  const base = path.join(ROOT, "modo3dmedia");
  const dirs = (p) => {
    try {
      return fs.readdirSync(p, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith("."))
        .map((d) => d.name).sort();
    } catch (_) { return []; }
  };
  const ligas = [];
  for (const l of dirs(base)) {
    if (!fs.existsSync(path.join(base, l, "liga.txt"))) continue;
    const clubes = dirs(path.join(base, l)).filter((c) =>
      fs.existsSync(path.join(base, l, c, "club.txt")) &&
      fs.existsSync(path.join(base, l, c, "jugadores.txt")));
    if (clubes.length) ligas.push({ id: l, clubes });
  }
  return { ligas };
}

// ---------- HTTP estático ----------
const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split("?")[0]); } catch (_) { urlPath = "/"; }

  if (urlPath === "/") urlPath = "/juego.html";
  if (urlPath === "/control" || urlPath === "/c") urlPath = "/control.html";
  if (urlPath === "/api/info") {
    res.writeHead(200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ ips: lanIPs(), port: PORT }));
  }
  if (urlPath === "/modo3dmedia/_indice.json") {
    res.writeHead(200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
    return res.end(JSON.stringify(buildIndex()));
  }

  const file = path.normalize(path.join(ROOT, urlPath));
  // no salir de la carpeta del proyecto, ni servir el server
  if (!file.startsWith(ROOT + path.sep) || file.startsWith(__dirname + path.sep)) {
    res.writeHead(403); return res.end("403");
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("404"); }
    const ext = path.extname(file).toLowerCase();
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": ext === ".html" || ext === ".txt" ? "no-store" : "public, max-age=3600"
    };
    const gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "") && [".html", ".js", ".json", ".txt", ".css", ".svg"].includes(ext);
    if (gz) {
      headers["Content-Encoding"] = "gzip"; headers["Vary"] = "Accept-Encoding";
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    } else {
      headers["Content-Length"] = st.size;
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
    }
  });
});

// ---------- WebSocket mínimo (RFC 6455) ----------
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

class Sock {
  constructor(socket) {
    this.socket = socket; this.buf = Buffer.alloc(0); this.open = true;
    this.frag = []; this.onmessage = null; this.onclose = null;
    socket.on("data", (d) => { this.buf = Buffer.concat([this.buf, d]); this.parse(); });
    socket.on("close", () => this.end());
    socket.on("error", () => this.end());
    socket.setNoDelay(true);
  }
  end() { if (!this.open) return; this.open = false; try { this.socket.destroy(); } catch (_) {} if (this.onclose) this.onclose(); }
  parse() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = !!(b0 & 0x80), op = b0 & 0x0f, masked = !!(b1 & 0x80);
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      if (len > 8 * 1024 * 1024) return this.end();
      const need = off + (masked ? 4 : 0) + len;
      if (this.buf.length < need) return;
      let payload = this.buf.subarray(off + (masked ? 4 : 0), need);
      if (masked) {
        const mask = this.buf.subarray(off, off + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      } else payload = Buffer.from(payload);
      this.buf = this.buf.subarray(need);

      if (op === 0x8) { this.send(payload, 0x8); return this.end(); }
      if (op === 0x9) { this.send(payload, 0xa); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        this.frag.push(payload);
        if (fin) {
          const msg = Buffer.concat(this.frag).toString("utf8"); this.frag = [];
          if (this.onmessage) this.onmessage(msg);
        }
      }
    }
  }
  send(data, op = 0x1) {
    if (!this.open) return;
    const p = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    let h;
    if (p.length < 126) h = Buffer.from([0x80 | op, p.length]);
    else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(p.length, 2); }
    else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
    try { this.socket.write(Buffer.concat([h, p])); } catch (_) { this.end(); }
  }
  json(o) { this.send(JSON.stringify(o)); }
}

server.on("upgrade", (req, socket) => {
  const pathname = req.url.split("?")[0];
  const key = req.headers["sec-websocket-key"];
  if (pathname !== "/ws" || !key) { socket.destroy(); return; }
  const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
  const sk = new Sock(socket); allSocks.add(sk);
  const oc = () => allSocks.delete(sk); socket.on("close", oc);
  onConnection(sk);
});

// ---------- salas: cada juego (host) tiene su sala; los mandos entran con el codigo ----------
const rooms = new Map(); // codigo -> { host, pads:[], mirror }
const cleanRoom = (r) => String(r || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);

function getRoom(code) {
  if (!rooms.has(code)) rooms.set(code, { host: null, pads: [], mirror: null });
  return rooms.get(code);
}
function gcRoom(code) {
  const r = rooms.get(code);
  if (r && !r.host && !r.pads.length) rooms.delete(code);
}
function reassign(bus) {
  bus.pads = bus.pads.filter((w) => w.open);
  bus.pads.forEach((w, i) => w.json({ t: "role", role: i === 0 ? "p1" : "p2" }));
  if (bus.host) {
    bus.host.json({
      t: "pads", p1: !!bus.pads[0], p2: !!bus.pads[1],
      info: bus.pads.map((w, i) => ({ role: i === 0 ? "p1" : "p2", name: w.name, kind: w.kind }))
    });
  }
}

function onConnection(ws) {
  ws.kind = "touch"; ws.name = "Mando"; ws.who = null; ws.room = null;

  ws.onmessage = (raw) => {
    let m; try { m = JSON.parse(raw); } catch (_) { return; }

    if (m.t === "hello") {
      if (ws.who) return; // ya presentado
      const code = cleanRoom(m.room);
      if (code.length < 3) { ws.json({ t: "bad-room" }); return; }
      ws.room = code;
      const bus = getRoom(code);
      if (m.role === "host") {
        ws.who = "host";
        if (bus.host && bus.host !== ws) bus.host.end(); // un solo host por sala: el nuevo reemplaza al viejo
        bus.host = ws;
        ws.json({ t: "host-ok" });
        reassign(bus);
        bus.pads.forEach((p) => p.json({ t: "host-ok" }));
      } else {
        ws.who = "pad"; ws.name = String(m.name || "Mando").slice(0, 24); ws.kind = m.kind || "touch";
        bus.pads.push(ws);
        reassign(bus);
        if (bus.mirror) ws.json({ t: "mirror", data: bus.mirror });
        ws.json({ t: bus.host ? "host-ok" : "host-lost" });
        if (bus.pads.length > 2) ws.json({ t: "extra" }); // 3er mando: mira pero no manda
      }
      return;
    }

    const bus = ws.room && rooms.get(ws.room);
    if (!bus) return;
    if (ws.who === "host") {
      if (m.t === "mirror") {
        bus.mirror = m.data;
        const s = JSON.stringify({ t: "mirror", data: m.data });
        bus.pads.forEach((p) => p.send(s));
      } else if (m.t === "state") {
        const s = JSON.stringify(m);
        bus.pads.forEach((p) => p.send(s));
      }
    } else if (ws.who === "pad") {
      const i = bus.pads.indexOf(ws);
      if (i < 0 || i > 1) return; // solo los 2 primeros mandos mandan input
      if (m.t === "input" || m.t === "axis") {
        if (bus.host) bus.host.json(Object.assign({}, m, { role: i === 0 ? "p1" : "p2" }));
      } else if (m.t === "pad-mode") { ws.kind = m.kind; reassign(bus); }
    }
  };

  ws.onclose = () => {
    const code = ws.room, bus = code && rooms.get(code);
    if (!bus) return;
    if (ws.who === "host" && bus.host === ws) {
      bus.host = null; bus.mirror = null;
      bus.pads.forEach((p) => p.json({ t: "host-lost" }));
    } else if (ws.who === "pad") {
      bus.pads = bus.pads.filter((p) => p !== ws);
      reassign(bus);
    }
    gcRoom(code);
  };
}

// keepalive: hostings (Render, etc.) cortan conexiones ociosas
const allSocks = new Set();
setInterval(() => { for (const w of allSocks) if (w.open) w.send("", 0x9); }, 25000).unref();

// ---------- arrancar ----------
function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === "IPv4" && !i.internal) out.push(i.address);
  return out;
}

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") console.log(`\n[ERROR] El puerto ${PORT} ya esta en uso. Cerra la otra ventana del servidor o usa:  set PORT=3001`);
  else console.log("[ERROR]", e.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const ips = lanIPs();
  console.log("================================================================");
  console.log("  UNIFUTBOL 3D  -  servidor listo");
  console.log("================================================================");
  console.log(`  JUEGO (TV/PC):   http://localhost:${PORT}/juego.html`);
  console.log(`  (el .bat usa la sala LOCAL; online el juego muestra su codigo en pantalla)`);
  if (!ips.length) console.log(`  MANDO:           http://localhost:${PORT}/control.html`);
  for (const ip of ips) console.log(`  MANDO (celular): http://${ip}:${PORT}/control.html`);
  console.log("\n  (cerra esta ventana para apagar)\n");
});
