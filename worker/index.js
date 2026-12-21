// index.js - the Cloudflare Worker behind the map's place search. The Worker
// checks each request; one Line object (a Durable Object: one for the whole
// site) asks Nominatim in turn. The rules and their tests: places.js.

import { DurableObject } from "cloudflare:workers";
import { ORIGINS, makeLine, nominatimUrl, placeQuery, spotOf } from "./places.js";

const AGENT = "ShouldIChargeMyCar/1 (+https://shouldichargemycar.com)";

const reply = (body, status, origin) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": origin, vary: "origin" },
  });

export default {
  async fetch(request, env) {
    const origin = request.headers.get("origin");
    // Other sites' pages can't use it; a script can fake this, hence the limits below.
    if (!ORIGINS.includes(origin)) return new Response("Not allowed", { status: 403 });
    if (request.method !== "GET") return reply([], 405, origin);
    const q = placeQuery(request.url);
    if (!q) return reply([], 400, origin);
    const { success } = await env.PER_ADDRESS.limit({ key: request.headers.get("cf-connecting-ip") ?? "" });
    if (!success) return reply([], 429, origin);
    const { status, body } = await env.LINE.get(env.LINE.idFromName("nominatim")).find(q);
    return reply(body, status, origin);
  },
};

export class Line extends DurableObject {
  wait = makeLine();
  // shortcut: kept only while the object is awake, so typed places are never stored; persist it if repeats grow.
  found = new Map();

  async find(q) {
    const key = q.toLowerCase();
    if (this.found.has(key)) return { status: 200, body: this.found.get(key) };
    const ms = this.wait(Date.now());
    if (ms === null) return { status: 503, body: [] };
    await new Promise((r) => setTimeout(r, ms));
    const res = await fetch(nominatimUrl(q), {
      headers: { "user-agent": AGENT, referer: "https://shouldichargemycar.com/" },
    });
    if (!res.ok) return { status: 502, body: [] };
    const body = spotOf(await res.json());
    if (this.found.size >= 5000) this.found.clear();
    this.found.set(key, body);
    return { status: 200, body };
  }
}
