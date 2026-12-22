import page from "./index.html";
import skins from "./skins.txt";

const MAX_PLAYERS = 8;
const COLORS = [0xe53935, 0x1e88e5, 0x43a047, 0xfdd835, 0x8e24aa, 0xfb8c00, 0x00acc1, 0xec407a];

const ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#15181c"/><g fill="none" stroke="#c0792b" stroke-width="24"><circle cx="256" cy="256" r="150"/><path d="M256 60v130M256 322v130M60 256h130M322 256h130"/></g><circle cx="256" cy="256" r="16" fill="#e53935"/></svg>`;
const MANIFEST = JSON.stringify({
  name: "قناص", short_name: "قناص", start_url: "/", display: "fullscreen", orientation: "landscape",
  background_color: "#15181c", theme_color: "#15181c",
  icons: [{ src: "/icon.svg", sizes: "192x192 512x512 any", type: "image/svg+xml", purpose: "any" }],
});

const pickSkin = (s) => (["dragon", "hanfu", "mummy", "cleo", "diva", "beach", "star", "surfer", "army", "blue", "skull"].includes(s) ? s : "army");

const INVITE = "6ef2f3efcbe2d0df44a3526e0c79070bd66cf32b88605edc1dff86427e867a81";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const code = (url.searchParams.get("room") || "").toUpperCase();
      if (!/^[A-Z0-9]{4}$/.test(code)) return new Response("bad room", { status: 400 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
    }
    if (url.pathname === "/manifest.json") return new Response(MANIFEST, { headers: { "content-type": "application/manifest+json" } });
    if (url.pathname === "/icon.svg") return new Response(ICON, { headers: { "content-type": "image/svg+xml" } });
    if (url.pathname === "/skins.js") return new Response(skins, { headers: { "content-type": "text/javascript;charset=utf-8", "cache-control": "no-cache" } });
    return new Response(page, { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-cache" } });
  },
};

export class Room {
  constructor() {
    this.players = new Map();
    this.nextId = 1;
    this.settings = null;
    this.state = "lobby";
    this.endsAt = 0;
    this.timer = null;
    this.hostId = 0;
  }

  async fetch(req) {
    if (req.headers.get("Upgrade") !== "websocket") return new Response("ws only", { status: 426 });
    const url = new URL(req.url);
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const creating = url.searchParams.get("create") === "1";
    const reject = (m) => {
      ws.send(JSON.stringify({ t: "error", m }));
      ws.close(1000);
      return new Response(null, { status: 101, webSocket: client });
    };
    if (creating && this.players.size) return reject("الكود ده مستخدم، جرب تاني");
    if (!creating && !this.players.size) return reject("مفيش روم بالكود ده");
    if (this.players.size >= MAX_PLAYERS) return reject("الروم مليانة");

    const id = this.nextId++;
    const used = [...this.players.values()].map((p) => p.color);
    const p = {
      id, ws,
      name: (url.searchParams.get("name") || "لاعب").slice(0, 14),
      color: COLORS.find((c) => !used.includes(c)) ?? COLORS[0],
      skin: pickSkin(url.searchParams.get("skin")), kills: 0, deaths: 0, hp: 100, lastShot: 0, protectedUntil: 0,
    };
    if (creating) {
      const q = url.searchParams;
      const mode = q.get("mode") === "time" ? "time" : "kills";
      const limit = Math.max(1, Math.min(100, parseInt(q.get("limit"), 10) || (mode === "time" ? 5 : 15)));
      const map = Math.max(0, Math.min(4, parseInt(q.get("map"), 10) || 0));
      const speed = [1, 1.5, 2, 2.5].includes(Number(q.get("speed"))) ? Number(q.get("speed")) : 1;
      this.settings = { mode, limit, map, speed, slide: q.get("slide") === "1", weapon: q.get("weapon") === "ar" ? "ar" : "sniper" };
      this.state = "lobby";
      this.hostId = id;
    }
    this.players.set(id, p);

    ws.addEventListener("message", (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      this.onMessage(p, m);
    });
    const bye = () => this.leave(p);
    ws.addEventListener("close", bye);
    ws.addEventListener("error", bye);

    this.send(p, { t: "welcome", id });
    this.sendRoom();
    if (this.state === "playing") this.send(p, this.startMsg());
    return new Response(null, { status: 101, webSocket: client });
  }

  send(p, m) { try { p.ws.send(JSON.stringify(m)); } catch {} }
  all(m, except) { for (const p of this.players.values()) if (p !== except) this.send(p, m); }

  sendRoom() {
    this.all({
      t: "room", settings: this.settings, host: this.hostId, state: this.state,
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, skin: p.skin, kills: p.kills, deaths: p.deaths })),
    });
  }

  startMsg() {
    return { t: "start", settings: this.settings, left: this.settings.mode === "time" ? this.endsAt - Date.now() : 0 };
  }

  onMessage(p, m) {
    if (m.t === "ping") return this.send(p, { t: "pong", at: m.at });
    if (m.t === "start" && p.id === this.hostId && this.state !== "playing") {
      this.state = "playing";
      for (const x of this.players.values()) { clearTimeout(x.regen); Object.assign(x, { kills: 0, deaths: 0, hp: 100 }); }
      clearTimeout(this.timer);
      if (this.settings.mode === "time") {
        const ms = this.settings.limit * 60000;
        this.endsAt = Date.now() + ms;
        this.timer = setTimeout(() => this.finish(), ms);
      }
      this.sendRoom();
      return this.all(this.startMsg());
    }
    if (m.t === "invite" && this.state !== "playing") {
      const bytes = new TextEncoder().encode(String(m.code).trim().toUpperCase().slice(0, 12));
      return crypto.subtle.digest("SHA-256", bytes).then((d) => {
        const hex = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
        this.send(p, { t: "invite", ok: hex === INVITE });
      });
    }
    if (m.t === "skin" && this.state !== "playing") {
      p.skin = pickSkin(m.skin);
      return this.sendRoom();
    }
    if (this.state !== "playing") return;
    if (m.t === "pos" && Array.isArray(m.p)) {
      p.pos = m.p.slice(0, 3);
      return this.all({ t: "pos", id: p.id, p: m.p.slice(0, 3), y: m.y, c: m.c }, p);
    }
    if (m.t === "shot") return this.all({ t: "shot", id: p.id, from: m.from, to: m.to }, p);
    if (m.t === "respawn" && p.hp <= 0) {
      p.hp = 100;
      p.protectedUntil = Date.now() + 1500;
      return this.all({ t: "spawned", id: p.id });
    }
    if (m.t === "hit") {
      const v = this.players.get(m.target);
      const now = Date.now();
      if (!v || v === p || p.hp <= 0 || v.hp <= 0 || now < v.protectedUntil) return;
      const knife = m.w === "knife", ar = this.settings.weapon === "ar";
      if (knife) {
        // the server checks that the two players really are close
        if (now - (p.lastStab || 0) < 700 || !p.pos || !v.pos || Math.hypot(p.pos[0] - v.pos[0], p.pos[1] - v.pos[1], p.pos[2] - v.pos[2]) > 4) return;
        p.lastStab = now;
        v.hp = 0;
      } else {
        if (now - p.lastShot < (ar ? 70 : 900)) return;
        p.lastShot = now;
        v.hp -= ar ? (m.head ? 45 : 22) : m.head ? 100 : 60;
      }
      clearTimeout(v.regen);
      if (v.hp > 0) {
        const step = () => {
          if (v.hp <= 0 || v.hp >= 100) return;
          v.hp = Math.min(100, v.hp + 20);
          this.send(v, { t: "heal", hp: v.hp });
          v.regen = setTimeout(step, 1000);
        };
        v.regen = setTimeout(step, 5000);
        return this.send(v, { t: "hurt", hp: v.hp, by: p.id });
      }
      p.kills++;
      v.deaths++;
      this.all({ t: "kill", by: p.id, victim: v.id, head: !!m.head, knife });
      this.sendRoom();
      if (this.settings.mode === "kills" && p.kills >= this.settings.limit) this.finish();
    }
  }

  finish() {
    if (this.state !== "playing") return;
    this.state = "over";
    clearTimeout(this.timer);
    this.sendRoom();
    this.all({ t: "over" });
  }

  leave(p) {
    if (!this.players.delete(p.id)) return;
    if (!this.players.size) {
      clearTimeout(this.timer);
      this.state = "lobby";
      return;
    }
    if (this.hostId === p.id) this.hostId = this.players.keys().next().value;
    this.all({ t: "left", id: p.id });
    this.sendRoom();
  }
}
