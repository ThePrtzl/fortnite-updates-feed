// Builds feed.xml: official Fortnite update posts only.
// Sources:
//   1. fortnite.com/news/tag/battle-royale  (Epic's official BR posts: seasons, live events)
//   2. fortnite.gg/news                     (archive of Epic's in-game news messages, with dates)
//   3. fortnite-api.com/v2/news/br          (backup for #2 if it can't be reached)
//   4. Epic's game content service      (in-game news + server/hotfix notices)
// Shop, cosmetic, collab and promo posts are filtered out.
// Every kept post is remembered in data/seen.json (with the date it was first seen),
// so the feed keeps its history even when a source only shows what's live right now.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";

const SITE = "https://theprtzl.github.io/fortnite-updates-feed";
const MAX_ITEMS = 30;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// Anything that is about buying or wearing things, not playing.
const COSMETIC = /\b(outfits?|skins?|emotes?|back ?blings?|backblings?|pickaxes?|harvesting tools?|gliders?|wraps?|bundles?|item shop|shop|v-?bucks|music pass|battle pass|crew|gift(?:ing)?|styles?|kicks|jam tracks?|loading screens?|sprays?|sale|discount|subscribe|subscription|quest pack|starter pack|recap|vote|cosmetics?|lego style|icon series|merch|twitch drops?|refer a friend|uefn|creators?|fab)\b/i;

// What counts as a real game update.
const UPDATE = /\b(season|chapter|live event|event|finale|update|patch|hotfix|fix(?:es|ed)?|v\d+\.\d+|new map|map|continent|island|mode|ranked|reload|zero build|unvault(?:ed)?|vaulted|launch(?:es|ing)?|now live|live now|begins|weapons?|loot|items?|mythic|boss|medallion|play now|first-person|community day|tournament|cup)\b/i;

// Tips, how-tos and login promos.
const TIPS = /\b(discover|two ways|how to|tips?|guide|tutorial|log ?in for|login rewards?|did you know|reminder|creator code|support-a-creator)\b/i;

const decode = (s) => s
  .replace(/<[^>]+>/g, "")
  .replace(/&amp;/g, "&").replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
  .replace(/\s+/g, " ").trim();
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" } });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.text();
}

// ---------- 1. fortnite.com official posts ----------
export function parseFortniteCom(html) {
  const out = [];
  const re = /<span>([A-Z][a-z]{2} \d{1,2}, \d{4})<\/span><\/span><a data-fnui-part="card-overlay"[^>]*href="(\/news\/[^"]+)"[^>]*><h3[^>]*>([\s\S]*?)<\/h3>/g;
  let m;
  while ((m = re.exec(html))) out.push({ date: new Date(m[1] + " 12:00 UTC"), path: m[2], title: decode(m[3]) });
  return out;
}
export function parseMeta(html) {
  const meta = (p) => (html.match(new RegExp(`<meta (?:property|name)="${p}" content="([^"]*)"`)) || [])[1];
  return { desc: decode(meta("og:description") || meta("description") || ""), image: meta("og:image") || "" };
}
async function fromFortniteCom() {
  const html = await get("https://www.fortnite.com/news/tag/battle-royale?lang=en-US");
  const cards = parseFortniteCom(html);
  if (!cards.length) throw new Error("fortnite.com: no posts parsed (page layout changed?)");
  const items = [];
  for (const c of cards) {
    const link = "https://www.fortnite.com" + c.path;
    let meta = { desc: "", image: "" };
    try { meta = parseMeta(await get(link)); } catch (e) { console.warn("  meta failed:", e.message); }
    items.push({ source: "Fortnite.com", id: link, link, title: c.title, desc: meta.desc, image: meta.image, date: c.date });
  }
  return items;
}
// Epic's website posts: only season/chapter/act launches, new maps and live events.
const MAJOR = /\b(seasons?|chapter|act (?:i{1,3}|iv|v|\d)|live event|finale|new era|era is here|new map|new island|update|patch|hotfix|v\d+\.\d+|fortnitemares|winterfest|summer ?fest)\b/i;
const PROMO = /\b(design a|contest|submit|fan art|primer|championship|fncs|tournament|cup)\b/i;
export function keepFortniteCom(it) {
  if (COSMETIC.test(it.title) || PROMO.test(it.title)) return false;
  return MAJOR.test(it.title) || MAJOR.test(it.desc);
}

// ---------- 2. in-game news (fortnite.gg archive) ----------
export function parseInGame(html) {
  const out = [];
  const blocks = html.split("<div class='news'>").slice(1);
  for (const b of blocks) {
    const date = (b.match(/<div class='date'>([^<]+)<\/div>/) || [])[1];
    const title = (b.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1];
    if (!date || !title) continue;
    const id = (b.match(/data-id='(\d+)'/) || [])[1] || title;
    const img = ((b.match(/<img src='([^']+)'/) || [])[1] || "").replace(/&amp;/g, "&");
    const btn = b.match(/<a href='([^']+)' class='button'>([^<]+)<\/a>/);
    out.push({
      source: "In-game news", id: "fngg-" + id, link: "https://fortnite.gg/news",
      title: decode(title), desc: decode((b.match(/<div class='desc'>([\s\S]*?)<\/div>/) || [])[1] || ""),
      image: img, date: new Date(date + " 12:00 UTC"),
      buttonHref: btn ? btn[1] : "", buttonText: btn ? decode(btn[2]) : "",
    });
  }
  return out;
}
export function keepInGame(it) {
  const text = it.title + " " + it.desc;
  if (TIPS.test(it.title)) return false;
  if (it.buttonHref) {
    if (!it.buttonHref.startsWith("/island/")) return false;           // shop / cosmetic pages
    if (/\d{4}-\d{4}-\d{4}/.test(it.buttonHref)) return false;         // player-made islands
    return !COSMETIC.test(it.title);                                    // "Play Now" into an Epic mode
  }
  return !COSMETIC.test(text) && UPDATE.test(text);
}
async function fromInGame() {
  const items = parseInGame(await get("https://fortnite.gg/news"));
  if (!items.length) throw new Error("fortnite.gg: no news parsed (page layout changed?)");
  return items;
}
async function fromFnApi() {
  const j = JSON.parse(await get("https://fortnite-api.com/v2/news/br"));
  return (j.data.motds || []).filter((m) => !m.hidden).map((m) => ({
    source: "In-game news", id: "motd-" + m.id, link: "https://www.fortnite.com/news",
    title: m.title, desc: m.body || "", image: m.image || "", date: null, buttonHref: "",
  }));
}
// Epic's own content service that the game client reads (news + server/hotfix notices).
async function fromEpicContent() {
  const j = JSON.parse(await get("https://fortnitecontent-website-prod07.ol.epicgames.com/content/api/pages/fortnite-game"));
  const out = [];
  const motds = j?.battleroyalenewsv2?.news?.motds || [];
  for (const m of motds) {
    if (m.hidden) continue;
    const shop = /item|offer|store|shop/i.test(m.entryType || "") || !!m.offerId || !!m.offerAction;
    out.push({ source: "In-game news", id: "motd-" + (m.id || m.title), link: "https://www.fortnite.com/news",
      title: m.title || m.tabTitleOverride || "", desc: m.body || "", image: m.image || m.tileImage || "",
      date: null, buttonHref: shop ? "/shop" : "" });
  }
  const notices = j?.emergencynoticev2?.emergencynotices?.emergencynotices || j?.emergencynotice?.news?.messages || [];
  for (const n of notices) {
    if (n.hidden || !n.title) continue;
    out.push({ source: "Epic server notice", id: "notice-" + (n.id || n.title + "|" + (n.body || "").slice(0, 40)),
      link: "https://status.epicgames.com", title: n.title, desc: n.body || "", image: "", date: null, buttonHref: "", notice: true });
  }
  return out;
}
// Items with no button info (APIs): keep unless it's clearly a shop/cosmetic message.
export function keepMessage(it) {
  if (it.notice) return true;
  if (it.buttonHref) return keepInGame(it);
  if (COSMETIC.test(it.title) || TIPS.test(it.title)) return false;
  if (COSMETIC.test(it.desc) && !UPDATE.test(it.title + " " + it.desc)) return false;
  return true;
}

// ---------- build ----------
function rss(items) {
  const now = new Date().toUTCString();
  const entries = items.map((it) => {
    const html = (it.image ? `<p><img src="${esc(it.image)}" alt=""/></p>` : "") + `<p>${esc(it.desc)}</p><p><i>${esc(it.source)}</i></p>`;
    return `    <item>
      <title>${esc(it.title)}</title>
      <link>${esc(it.link)}</link>
      <guid isPermaLink="false">${esc(it.id)}</guid>
      <pubDate>${it.date.toUTCString()}</pubDate>
      <description><![CDATA[${html}]]></description>${it.image ? `\n      <enclosure url="${esc(it.image)}" type="image/jpeg" length="0"/>` : ""}
    </item>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Fortnite Updates (Official)</title>
    <link>https://www.fortnite.com/news</link>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Official Fortnite update posts only: seasons, live events and gameplay changes. No shop or cosmetic posts.</description>
    <language>en-us</language>
    <lastBuildDate>${now}</lastBuildDate>
    <ttl>180</ttl>
${entries}
  </channel>
</rss>
`;
}

const STATE = "data/seen.json";
async function main() {
  const fresh = [];
  const tryIt = async (name, fn, keep) => {
    try {
      const items = await fn();
      for (const i of items) { const k = keep(i); console.log(`[${name}] ${k ? "KEEP" : "skip"}  ${i.title}`); if (k) fresh.push(i); }
      return items.length;
    } catch (e) { console.warn(`${name} failed: ${e.message}`); return 0; }
  };
  await tryIt("fortnite.com", fromFortniteCom, keepFortniteCom);
  const gg = await tryIt("fortnite.gg", fromInGame, keepInGame);
  await tryIt("epic-content", fromEpicContent, keepMessage);
  if (!gg) await tryIt("fortnite-api", fromFnApi, keepMessage);

  // Merge into saved history.
  const seen = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  const byTitle = new Map(Object.values(seen).map((v) => [v.title.toLowerCase(), v]));
  const now = new Date().toISOString();
  let added = 0;
  for (const i of fresh) {
    const key = i.title.toLowerCase();
    const prev = seen[i.id] || byTitle.get(key);
    if (prev) { if (!prev.image && i.image) prev.image = i.image; if (i.date && i.source !== "Epic server notice") prev.date = i.date.toISOString(); continue; }
    const rec = { id: i.id, title: i.title, desc: i.desc, image: i.image, link: i.link, source: i.source, date: (i.date || new Date()).toISOString(), firstSeen: now };
    seen[i.id] = rec; byTitle.set(key, rec); added++;
  }
  mkdirSync("data", { recursive: true });
  writeFileSync(STATE, JSON.stringify(seen, null, 1));
  console.log(`History: ${Object.keys(seen).length} posts (${added} new this run).`);

  const all = Object.values(seen).map((v) => ({ ...v, date: new Date(v.date) }))
    .sort((a, b) => b.date - a.date).slice(0, MAX_ITEMS);
  if (!all.length) throw new Error("No items from any source.");
  mkdirSync("public", { recursive: true });
  writeFileSync("public/feed.xml", rss(all));
  writeFileSync("public/index.html", `<!doctype html><meta charset="utf-8"><title>Fortnite Updates Feed</title><p>RSS feed: <a href="feed.xml">${SITE}/feed.xml</a></p>`);
  console.log(`Wrote ${all.length} items.`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
// Builds feed.xml: official Fortnite update posts only.
// Sources:
//   1. fortnite.com/news/tag/battle-royale  (Epic's official BR posts: seasons, live events)
//   2. fortnite.gg/news                     (archive of Epic's in-game news messages, with dates)
//   3. fortnite-api.com/v2/news/br          (backup for #2 if it can't be reached)
// Shop, cosmetic, collab and promo posts are filtered out.
import { writeFileSync, mkdirSync } from "node:fs";

const SITE = "https://theprtzl.github.io/fortnite-updates-feed";
const MAX_ITEMS = 30;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// Anything that is about buying or wearing things, not playing.
const COSMETIC = /\b(outfits?|skins?|emotes?|back ?blings?|backblings?|pickaxes?|harvesting tools?|gliders?|wraps?|bundles?|item shop|shop|v-?bucks|music pass|battle pass|crew|gift(?:ing)?|styles?|kicks|jam tracks?|loading screens?|sprays?|sale|discount|subscribe|subscription|quest pack|starter pack|recap|vote|cosmetics?|lego style|icon series|merch|twitch drops?|refer a friend|uefn|creators?|fab)\b/i;

// What counts as a real game update.
const UPDATE = /\b(season|chapter|live event|event|finale|update|patch|hotfix|fix(?:es|ed)?|v\d+\.\d+|new map|map|continent|island|mode|ranked|reload|zero build|unvault(?:ed)?|vaulted|launch(?:es|ing)?|now live|live now|begins|weapons?|loot|items?|mythic|boss|medallion|play now|first-person|community day|tournament|cup)\b/i;

const decode = (s) => s
  .replace(/<[^>]+>/g, "")
  .replace(/&amp;/g, "&").replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
  .replace(/\s+/g, " ").trim();
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function get(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" } });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.text();
}

// ---------- 1. fortnite.com official posts ----------
export function parseFortniteCom(html) {
  const out = [];
  const re = /<span>([A-Z][a-z]{2} \d{1,2}, \d{4})<\/span><\/span><a data-fnui-part="card-overlay"[^>]*href="(\/news\/[^"]+)"[^>]*><h3[^>]*>([\s\S]*?)<\/h3>/g;
  let m;
  while ((m = re.exec(html))) out.push({ date: new Date(m[1] + " 12:00 UTC"), path: m[2], title: decode(m[3]) });
  return out;
}
export function parseMeta(html) {
  const meta = (p) => (html.match(new RegExp(`<meta (?:property|name)="${p}" content="([^"]*)"`)) || [])[1];
  return { desc: decode(meta("og:description") || meta("description") || ""), image: meta("og:image") || "" };
}
async function fromFortniteCom() {
  const html = await get("https://www.fortnite.com/news/tag/battle-royale?lang=en-US");
  const cards = parseFortniteCom(html);
  if (!cards.length) throw new Error("fortnite.com: no posts parsed (page layout changed?)");
  const items = [];
  for (const c of cards) {
    const link = "https://www.fortnite.com" + c.path;
    let meta = { desc: "", image: "" };
    try { meta = parseMeta(await get(link)); } catch (e) { console.warn("  meta failed:", e.message); }
    items.push({ source: "Fortnite.com", id: link, link, title: c.title, desc: meta.desc, image: meta.image, date: c.date });
  }
  return items;
}
// Epic's website posts: only season/chapter/act launches, new maps and live events.
const MAJOR = /\b(seasons?|chapter|act (?:i{1,3}|iv|v|\d)|live event|finale|new era|era is here|new map|new island|update|patch|hotfix|v\d+\.\d+|fortnitemares|winterfest|summer ?fest)\b/i;
const PROMO = /\b(design a|contest|submit|fan art|primer|championship|fncs|tournament|cup)\b/i;
export function keepFortniteCom(it) {
  if (COSMETIC.test(it.title) || PROMO.test(it.title)) return false;
  return MAJOR.test(it.title) || MAJOR.test(it.desc);
}

// ---------- 2. in-game news (fortnite.gg archive) ----------
export function parseInGame(html) {
  const out = [];
  const blocks = html.split("<div class='news'>").slice(1);
  for (const b of blocks) {
    const date = (b.match(/<div class='date'>([^<]+)<\/div>/) || [])[1];
    const title = (b.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1];
    if (!date || !title) continue;
    const id = (b.match(/data-id='(\d+)'/) || [])[1] || title;
    const img = ((b.match(/<img src='([^']+)'/) || [])[1] || "").replace(/&amp;/g, "&");
    const btn = b.match(/<a href='([^']+)' class='button'>([^<]+)<\/a>/);
    out.push({
      source: "In-game news", id: "fngg-" + id, link: "https://fortnite.gg/news",
      title: decode(title), desc: decode((b.match(/<div class='desc'>([\s\S]*?)<\/div>/) || [])[1] || ""),
      image: img, date: new Date(date + " 12:00 UTC"),
      buttonHref: btn ? btn[1] : "", buttonText: btn ? decode(btn[2]) : "",
    });
  }
  return out;
}
export function keepInGame(it) {
  const text = it.title + " " + it.desc;
  if (it.buttonHref) {
    if (!it.buttonHref.startsWith("/island/")) return false;           // shop / cosmetic pages
    if (/\d{4}-\d{4}-\d{4}/.test(it.buttonHref)) return false;         // player-made islands
    return !COSMETIC.test(it.title);                                    // "Play Now" into an Epic mode
  }
  return !COSMETIC.test(text) && UPDATE.test(text);
}
async function fromInGame() {
  const items = parseInGame(await get("https://fortnite.gg/news"));
  if (!items.length) throw new Error("fortnite.gg: no news parsed (page layout changed?)");
  return items;
}
async function fromFnApi() {
  const j = JSON.parse(await get("https://fortnite-api.com/v2/news/br"));
  const date = new Date(j.data.date);
  return (j.data.motds || []).filter((m) => !m.hidden).map((m) => ({
    source: "In-game news", id: "fnapi-" + m.id, link: "https://www.fortnite.com/news",
    title: m.title, desc: m.body || "", image: m.image || "", date, buttonHref: "",
  }));
}

// ---------- build ----------
function rss(items) {
  const now = new Date().toUTCString();
  const entries = items.map((it) => {
    const html = (it.image ? `<p><img src="${esc(it.image)}" alt=""/></p>` : "") + `<p>${esc(it.desc)}</p><p><i>${esc(it.source)}</i></p>`;
    return `    <item>
      <title>${esc(it.title)}</title>
      <link>${esc(it.link)}</link>
      <guid isPermaLink="false">${esc(it.id)}</guid>
      <pubDate>${it.date.toUTCString()}</pubDate>
      <description><![CDATA[${html}]]></description>${it.image ? `\n      <enclosure url="${esc(it.image)}" type="image/jpeg" length="0"/>` : ""}
    </item>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Fortnite Updates (Official)</title>
    <link>https://www.fortnite.com/news</link>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
    <description>Official Fortnite update posts only: seasons, live events and gameplay changes. No shop or cosmetic posts.</description>
    <language>en-us</language>
    <lastBuildDate>${now}</lastBuildDate>
    <ttl>180</ttl>
${entries}
  </channel>
</rss>
`;
}

async function main() {
  let all = [];
  try {
    const items = await fromFortniteCom();
    const kept = items.filter(keepFortniteCom);
    items.forEach((i) => console.log(`[fortnite.com] ${kept.includes(i) ? "KEEP" : "skip"}  ${i.title}`));
    all.push(...kept);
  } catch (e) { console.warn("fortnite.com failed:", e.message); }

  let ingame = [];
  try { ingame = await fromInGame(); }
  catch (e) {
    console.warn("fortnite.gg failed, using fortnite-api.com:", e.message);
    try { ingame = await fromFnApi(); } catch (e2) { console.warn("fortnite-api.com failed:", e2.message); }
  }
  const keptGame = ingame.filter(keepInGame);
  ingame.forEach((i) => console.log(`[in-game] ${keptGame.includes(i) ? "KEEP" : "skip"}  ${i.title}`));
  all.push(...keptGame);

  if (!all.length) throw new Error("No items from any source; keeping the previous feed.");
  const seen = new Set();
  all = all.filter((i) => !seen.has(i.title.toLowerCase()) && seen.add(i.title.toLowerCase()));
  all.sort((a, b) => b.date - a.date);
  all = all.slice(0, MAX_ITEMS);

  mkdirSync("public", { recursive: true });
  writeFileSync("public/feed.xml", rss(all));
  writeFileSync("public/index.html", `<!doctype html><meta charset="utf-8"><title>Fortnite Updates Feed</title><p>RSS feed: <a href="feed.xml">${SITE}/feed.xml</a></p>`);
  console.log(`Wrote ${all.length} items.`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
