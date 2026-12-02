// babylatte web: offline café data, browser storage and OpenStreetMap services.
import * as L from "./logic.js";

// The daily data published next to this site by .github/workflows/data.yml (…/cortado/v1/).
export const DATA_BASE = new URL("../v1/", location.href).href;

const params = new URLSearchParams(location.search);
/** ?osm=dev sends reports to OpenStreetMap's practice server (for testing), like the app's debug build. */
export const DEV = params.get("osm") === "dev";
export const OSM_API = DEV ? "https://master.apis.dev.openstreetmap.org/api/0.6" : "https://api.openstreetmap.org/api/0.6";
export const OSM_SITE = DEV ? "https://master.apis.dev.openstreetmap.org" : "https://www.openstreetmap.org";
export const noteUrl = (id) => `${OSM_SITE}/note/${id}`;

// ---------------------------------------------------------------------------------------------
// Browser storage (the app's DataStore). Per browser: cleared if the user clears site data.

const KEY = "babylatte:";
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(KEY + k)) ?? d; } catch { return d; } };
const write = (k, v) => localStorage.setItem(KEY + k, JSON.stringify(v));

export const store = {
  favorites: () => read("favorites", {}),
  toggleFavorite(p) {
    const f = store.favorites();
    if (f[p.id]) delete f[p.id]; else f[p.id] = stripMine(p);
    write("favorites", f);
  },
  pending: () => Object.values(read("pending", {})),
  addPending(p) { const m = read("pending", {}); m[p.id] = p; write("pending", m); },
  removePending(ids) { const m = read("pending", {}); ids.forEach((id) => delete m[id]); write("pending", m); },
  reports: () => read("reports", []),
  addReport(r) { write("reports", [r, ...store.reports()]); },
  updateReport(r) { write("reports", store.reports().map((x) => (x.noteId === r.noteId ? r : x))); },
  editReports(fn) { write("reports", store.reports().map(fn)); },
  filters: () => read("filters", []),
  setFilters: (f) => write("filters", f),
  category: () => read("category", "CAFES"),
  setCategory: (c) => write("category", c),
  camera: () => read("camera", { lat: 55.6794, lon: 12.58, zoom: 15 }),
  setCamera: (c) => write("camera", c),
  lastChecked: () => read("lastChecked", 0),
  setLastChecked: (t) => write("lastChecked", t),
};

/** Saved copies shouldn't keep a temporary "your report" overlay. */
function stripMine(p) {
  const tags = { ...p.tags }; delete tags[L.TAG_MY_REPORT];
  return { ...p, tags };
}

// ---------------------------------------------------------------------------------------------
// Offline data: kept in the browser's Cache Storage, refreshed when a newer version is published.

const CACHE = "babylatte-data-v1";

async function gunzipJson(response) {
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text());
}

export class OfflineData {
  constructor() {
    this.index = null;      // published index.json as last downloaded
    this.places = null;     // all places of all regions
    this.cells = new Set(); // 0.1° cells that contain places: "is this area covered?"
    this.search = null;     // area search index, loaded on first area search
    this.syncing = false;
    this.lastError = null;
  }

  get hasData() { return !!this.index?.regions?.length; }

  /** Loads what's already in the browser (works offline). */
  async load() {
    const cache = await caches.open(CACHE);
    const idx = await cache.match(DATA_BASE + "index.json");
    if (!idx) return false;
    this.index = await idx.json();
    const lists = [];
    for (const r of this.index.regions) {
      const res = await cache.match(regionKey(r));
      if (res) lists.push((await gunzipJson(res)).places.map(L.placeFromRegion));
    }
    this.places = lists.flat();
    this.cells = new Set(this.places.map((p) => L.cell(p.lat, p.lon)));
    this.search = null;
    return this.places.length > 0;
  }

  /** Downloads anything newer than what we have. Returns true if something changed. */
  async sync() {
    this.syncing = true; this.lastError = null;
    try {
      const res = await fetch(DATA_BASE + "index.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remote = await res.clone().json();
      const cache = await caches.open(CACHE);
      const wanted = new Set();
      let changed = !this.index || JSON.stringify(this.index.regions) !== JSON.stringify(remote.regions);
      for (const r of remote.regions) {
        for (const [key, url] of [[regionKey(r), DATA_BASE + r.url], r.searchUrl ? [searchKey(r), DATA_BASE + r.searchUrl] : null].filter(Boolean)) {
          wanted.add(key);
          if (await cache.match(key)) continue;
          const file = await fetch(url, { cache: "no-cache" });
          if (!file.ok) throw new Error(`HTTP ${file.status} for ${url}`);
          await gunzipJson(file.clone()); // make sure it's intact before keeping it
          await cache.put(key, file);
          changed = true;
        }
      }
      await cache.put(DATA_BASE + "index.json", res);
      for (const req of await cache.keys()) { // drop old versions
        if (req.url !== DATA_BASE + "index.json" && !wanted.has(req.url)) await cache.delete(req);
      }
      store.setLastChecked(Date.now());
      if (changed) await this.load();
      return changed;
    } catch (e) {
      this.lastError = e.message;
      throw e;
    } finally {
      this.syncing = false;
    }
  }

  /** Places in the box, or null if the offline data doesn't cover this area. */
  query(box, amenities) {
    if (!this.places) return null;
    if (!this.cells.has(L.cell((box.south + box.north) / 2, (box.west + box.east) / 2))) return null;
    return this.places.filter((p) => p.lat >= box.south && p.lat <= box.north && p.lon >= box.west && p.lon <= box.east &&
      amenities.includes(p.category));
  }

  findById(id) { return this.places?.find((p) => p.id === id) ?? null; }

  async searchIndex() {
    if (this.search) return this.search;
    const cache = await caches.open(CACHE);
    const entries = [];
    for (const r of this.index?.regions || []) {
      if (!r.searchUrl) continue;
      const res = await cache.match(searchKey(r));
      if (res) entries.push(...(await gunzipJson(res)).search);
    }
    this.search = L.indexSearch(entries);
    return this.search;
  }

  get region() { return this.index?.regions?.[0] ?? null; }
}

const regionKey = (r) => `${DATA_BASE}${r.url}?v=${encodeURIComponent(r.generated)}`;
const searchKey = (r) => `${DATA_BASE}${r.searchUrl}?v=${encodeURIComponent(r.searchGenerated)}`;

// ---------------------------------------------------------------------------------------------
// OpenStreetMap services (all called directly from the browser; no server of ours)

async function getJson(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
  return res.json();
}

/** Anonymous OSM note. Returns { id, url }. */
export async function createNote(lat, lon, text) {
  const body = new URLSearchParams({ lat: String(lat), lon: String(lon), text });
  const json = await getJson(`${OSM_API}/notes.json`, { method: "POST", body });
  const id = json?.properties?.id;
  if (!id) throw new Error("OpenStreetMap didn't confirm the note.");
  return { id, url: noteUrl(id) };
}

export async function fetchNote(id) {
  try { return await getJson(`${OSM_API}/notes/${id}.json`); }
  catch (e) { if (e.status === 404 || e.status === 410) return null; throw e; }
}

/** Nominatim: only on submit and only when nothing offline matched (usage policy). */
export async function geocode(query) {
  const rows = await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`);
  return rows.map((o) => {
    const bb = (o.boundingbox || []).map(Number);
    return { displayName: o.display_name, lat: +o.lat, lon: +o.lon, zoom: 15,
      bbox: bb.length === 4 ? { south: bb[0], north: bb[1], west: bb[2], east: bb[3] } : null };
  });
}

const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];

/** Live cafés for areas outside the offline data (e.g. Malmö). */
export async function overpass(box, amenities) {
  let last;
  for (const url of OVERPASS) {
    try {
      return L.parseOverpass(await getJson(url, { method: "POST", body: new URLSearchParams({ data: L.overpassQuery(box, amenities) }) }));
    } catch (e) { last = e; }
  }
  throw new Error([429, 502, 503, 504].includes(last?.status)
    ? "OpenStreetMap servers are busy right now. Please try again in a minute."
    : "Could not reach OpenStreetMap. Check your connection and try again.");
}

// ---------------------------------------------------------------------------------------------
// My reports: follow notes on OSM (ReportTracker)

const YEAR_MS = 365 * 24 * 3600 * 1000;

export async function refreshReports(offline, { now = Date.now(), minIntervalMs = 10 * 60_000 } = {}) {
  let changed = false;
  for (const r of store.reports()) {
    if (r.onMap || r.status === "HIDDEN" || now - r.createdAt > YEAR_MS || now - (r.lastChecked || 0) < minIntervalMs) continue;
    const u = { ...r, lastChecked: now };
    let json = null;
    try {
      json = await fetchNote(r.noteId);
      Object.assign(u, json ? L.parseNote(json) : { status: "HIDDEN" });
    } catch { /* offline: try again later */ }
    if (!r.isNewPlace && L.isOnMap(r, offline.findById(r.placeId))) u.onMap = true;
    store.updateReport(u);
    changed = true;
    // An added café still in review whose pin went missing: rebuild it from the note.
    if (json && u.isNewPlace && u.status === "OPEN" && !u.pinRemoved && !store.pending().some((p) => p.id === u.placeId)) {
      const pin = L.parseImport(json, u.noteUrl)?.pending;
      if (pin) addPendingWithContext({ ...pin, id: u.placeId }, offline);
    }
  }
  return changed;
}

/** Stores a pending place, remembering which places were already nearby (so they never resolve it). */
export function addPendingWithContext(pin, offline, loaded = []) {
  const box = { south: pin.lat - 0.002, north: pin.lat + 0.002, west: pin.lon - 0.004, east: pin.lon + 0.004 };
  const near = offline.query(box, L.CATEGORIES.CAFES_AND_FOOD.amenities) ?? loaded;
  store.addPending({ ...pin, tags: { ...pin.tags, [L.TAG_EXISTING]: L.existingIds(near, pin.lat, pin.lon) } });
}

/** Restore: note links or numbers -> reports (and pins). Returns counts. */
export async function restoreReports(input, offline) {
  const ids = L.noteIds(input);
  const known = new Set(store.reports().map((r) => r.noteId));
  let restored = 0, skipped = 0, failed = 0;
  for (const id of ids) {
    if (known.has(id)) { skipped++; continue; }
    let imp;
    try { const json = await fetchNote(id); imp = json && L.parseImport(json, noteUrl(id)); }
    catch { failed++; continue; }
    if (!imp) { skipped++; continue; }
    store.addReport(imp.report);
    if (imp.pending) addPendingWithContext(imp.pending, offline);
    restored++;
  }
  return { found: ids.length, restored, skipped, failed };
}
