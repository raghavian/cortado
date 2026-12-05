// babylatte web: pure logic, ported from the Android app (app/src/main/java/app/babylatte/data).
// No DOM here, so it is unit-tested with `node --test web/test`. Keep the rules in step with the app.

// ---------------------------------------------------------------------------------------------
// Places and family features (OsmTags.kt, Place.kt)

export const Status = { YES: "YES", LIMITED: "LIMITED", NO: "NO", UNKNOWN: "UNKNOWN" };

/** In display order. `baby`: counts towards the family score. `tag`: what a report suggests. */
export const FEATURES = [
  { key: "CHANGING_TABLE", label: "Changing table", baby: true, tag: "changing_table", icon: "🚼" },
  { key: "PRAM_ACCESS", label: "Pram / step-free access", baby: false, tag: "stroller", icon: "👶" },
  { key: "HIGHCHAIR", label: "Highchairs", baby: true, tag: "highchair", icon: "🪑" },
  { key: "KIDS_AREA", label: "Play corner", baby: true, tag: "kids_area", icon: "🧸" },
  { key: "BABY_FEEDING", label: "Breastfeeding friendly", baby: true, tag: "baby_feeding", icon: "🤱" },
  { key: "ACCESSIBLE_TOILET", label: "Accessible toilet", baby: false, tag: "toilets:wheelchair", icon: "♿" },
  { key: "TOILETS", label: "Toilets", baby: false, tag: "toilets", icon: "🚻" },
  { key: "OUTDOOR_SEATING", label: "Outdoor seating", baby: false, tag: "outdoor_seating", icon: "🌳" },
];

export const PENDING_PREFIX = "local/";
export const TAG_NOTE_URL = "babylatte:note";
export const TAG_EXISTING = "babylatte:existing";
export const TAG_MY_REPORT = "babylatte:myreport";

export function yesNo(value) {
  if (value == null) return Status.UNKNOWN;
  const v = String(value).trim().toLowerCase();
  if (["yes", "designated", "permissive", "customers"].includes(v)) return Status.YES;
  if (v === "limited" || v === "partial") return Status.LIMITED;
  if (v === "no" || v === "0") return Status.NO;
  if (/^-?\d+$/.test(v) && parseInt(v, 10) > 0) return Status.YES; // counts, e.g. highchair=3
  return Status.UNKNOWN;
}

const firstKnown = (...s) => s.find((x) => x !== Status.UNKNOWN) ?? Status.UNKNOWN;

export function features(tags) {
  const t = tags || {};
  return {
    CHANGING_TABLE: firstKnown(yesNo(t.changing_table), yesNo(t.diaper), yesNo(t["toilets:changing_table"])),
    PRAM_ACCESS: firstKnown(
      yesNo(t.stroller),
      yesNo(t.wheelchair),
      t["entrance:step_count"] === "0" || t.step_count === "0" ? Status.YES : Status.UNKNOWN,
      (() => { const r = yesNo(t.ramp); return r === Status.NO ? Status.UNKNOWN : r; })(),
    ),
    HIGHCHAIR: yesNo(t.highchair),
    KIDS_AREA: firstKnown(yesNo(t.kids_area), yesNo(t["kids_area:indoor"]), yesNo(t.playground)),
    BABY_FEEDING: firstKnown(yesNo(t.baby_feeding), yesNo(t.breastfeeding)),
    ACCESSIBLE_TOILET: yesNo(t["toilets:wheelchair"]),
    TOILETS: firstKnown(
      yesNo(t.toilets),
      t["toilets:wheelchair"] === "yes" || t.changing_table === "yes" ? Status.YES : Status.UNKNOWN,
    ),
    OUTDOOR_SEATING: yesNo(t.outdoor_seating),
  };
}

const featureCache = new WeakMap();
export function status(place, key) {
  let f = featureCache.get(place);
  if (!f) { f = features(place.tags); featureCache.set(place, f); }
  return f[key] ?? Status.UNKNOWN;
}

export const babyScore = (p) => FEATURES.filter((f) => f.baby && status(p, f.key) === Status.YES).length;
/** Baby friendly (green) = confirmed changing table and breastfeeding friendly. Highchairs, play corner etc. are extras. */
export const isBabyFriendly = (p) => status(p, "CHANGING_TABLE") === Status.YES && status(p, "BABY_FEEDING") === Status.YES;
export const isPending = (p) => p.id.startsWith(PENDING_PREFIX);
export const myReportNoteUrl = (p) => p.tags?.[TAG_MY_REPORT] ?? null;
export const isMine = (p) => isPending(p) || myReportNoteUrl(p) != null;
export const existingNearby = (p) => new Set((p.tags?.[TAG_EXISTING] || "").split(",").filter(Boolean));
export const osmUrl = (p) => `https://www.openstreetmap.org/${p.id}`;

export function address(p) {
  const t = p.tags || {};
  const street = [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" ");
  const city = [t["addr:postcode"], t["addr:city"]].filter(Boolean).join(" ");
  return [street, city].filter((s) => s.trim()).join(", ") || null;
}

export function placeFromRegion(r) {
  return { id: r.id, name: r.tags.name || "", lat: r.lat, lon: r.lon, category: r.tags.amenity || "cafe", tags: r.tags };
}

// ---------------------------------------------------------------------------------------------
// Filters and sorting (Filters.kt)

export const BABY_FRIENDLY = "BABY_FRIENDLY";
export const FILTERS = [{ key: BABY_FRIENDLY, label: "Baby friendly", icon: "💚" }, ...FEATURES];
export const CATEGORIES = {
  CAFES: { label: "Cafés", amenities: ["cafe"] },
  CAFES_AND_FOOD: { label: "Cafés & restaurants", amenities: ["cafe", "restaurant", "ice_cream", "fast_food"] },
};

/** Pram / step-free access also accepts "limited" (e.g. one small step). */
export function matches(place, active) {
  for (const key of active) {
    if (key === BABY_FRIENDLY) { if (!isBabyFriendly(place)) return false; continue; }
    if (!FEATURES.some((f) => f.key === key)) continue;
    const s = status(place, key);
    if (!(s === Status.YES || (key === "PRAM_ACCESS" && s === Status.LIMITED))) return false;
  }
  return true;
}

export function distanceMeters(lat1, lon1, lat2, lon2) {
  const r = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export const formatDistance = (m) => (m < 1000 ? `${Math.floor(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

/** Most family-friendly first, then nearest. */
export function sortPlaces(places, refLat, refLon) {
  const score = (p) => babyScore(p) + (status(p, "PRAM_ACCESS") === Status.YES ? 1 : 0);
  const dist = (p) => (refLat != null && refLon != null ? distanceMeters(refLat, refLon, p.lat, p.lon) : 0);
  return places
    .map((p) => [p, score(p), dist(p)])
    .sort((a, b) => b[1] - a[1] || a[2] - b[2])
    .map((x) => x[0]);
}

// ---------------------------------------------------------------------------------------------
// Your own places and reports (Pending.kt)

/** Lowercase, strip accents and punctuation, fold Nordic letters (ø→o, æ→ae, å→a, ß→ss). */
export function normalize(s) {
  return String(s).toLowerCase()
    .replaceAll("ø", "o").replaceAll("æ", "ae").replaceAll("å", "a").replaceAll("ß", "ss")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Same name, allowing a prefix like "Café", but not a short generic name inside a longer one. */
export function namesMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 5 && long.includes(short) && short.length * 10 >= long.length * 6;
}

const MATCH_RADIUS_M = 80;
export const EXISTING_RADIUS_M = 150;

/** Ids of your added places that now exist in the real data (a new place with a matching name within 80 m). */
export function resolved(pending, places) {
  const out = new Set();
  for (const p of pending) {
    const name = normalize(p.name);
    const existing = existingNearby(p);
    if (places.some((real) => !isPending(real) && !existing.has(real.id) &&
        distanceMeters(p.lat, p.lon, real.lat, real.lon) <= MATCH_RADIUS_M && namesMatch(name, normalize(real.name)))) {
      out.add(p.id);
    }
  }
  return out;
}

export function existingIds(places, lat, lon) {
  return places.filter((p) => !isPending(p) && distanceMeters(lat, lon, p.lat, p.lon) <= EXISTING_RADIUS_M)
    .map((p) => p.id).join(",");
}

/** Places within 40 m, nearest first: "is it one of these?" before adding a café. */
export function nearby(places, lat, lon, radiusM = 40) {
  return places.map((p) => [p, distanceMeters(lat, lon, p.lat, p.lon)])
    .filter((x) => x[1] <= radiusM).sort((a, b) => a[1] - b[1]).slice(0, 5).map((x) => x[0]);
}

/** Your own places are always shown first (never hidden by filters or the pin limit). */
export function withPending(visibleReal, pending) {
  return [...pending, ...visibleReal.filter(isMine), ...visibleReal.filter((p) => !isMine(p))];
}

const CLOSED_GRACE_MS = 3 * 24 * 3600 * 1000;

/** "2026-11-19 21:13:41 UTC" (OSM note dates) -> epoch millis, or null. */
export function utc(osmDate) {
  if (!osmDate) return null;
  const t = Date.parse(osmDate.replace(" UTC", "Z").replace(" ", "T"));
  return Number.isNaN(t) ? null : t;
}

function reportActive(r, now) {
  if (r.status === "OPEN") return true;
  if (r.status === "CLOSED") { const c = utc(r.closedAt); return c != null && now - c < CLOSED_GRACE_MS; }
  return false;
}

/** Shows your reports on existing cafés right away, until the data has them or the note is done with. */
export function applyMyReports(places, reports, now = Date.now()) {
  const active = new Map();
  [...reports].filter((r) => !r.isNewPlace && !r.onMap && Object.keys(r.reportedTags || {}).length && reportActive(r, now))
    .sort((a, b) => a.createdAt - b.createdAt)
    .forEach((r) => { if (!active.has(r.placeId)) active.set(r.placeId, []); active.get(r.placeId).push(r); });
  if (!active.size) return places;
  return places.map((p) => {
    const mine = active.get(p.id);
    if (!mine) return p;
    const tags = mine.reduce((t, r) => ({ ...t, ...r.reportedTags }), { ...p.tags });
    tags[TAG_MY_REPORT] = mine[mine.length - 1].noteUrl;
    return { ...p, tags };
  });
}

/** A correction is on the map once the place's current tags contain everything reported. */
export function isOnMap(report, current) {
  const tags = Object.entries(report.reportedTags || {});
  return !!current && tags.length > 0 && tags.every(([k, v]) => current.tags[k] === v);
}

// ---------------------------------------------------------------------------------------------
// Offline area search (OfflineData.searchAreas)

const KIND_ORDER = ["city", "town", "suburb", "quarter", "village", "neighbourhood", "island", "street", "square", "hamlet"];
export const kindRank = (k) => { const i = KIND_ORDER.indexOf(k); return i < 0 ? KIND_ORDER.length : i; };
const kindLabel = (k) => (k === "hamlet" ? "village" : ["suburb", "quarter", "neighbourhood"].includes(k) ? "area" : k);
const zoomFor = (k) => ({ city: 13, island: 13, town: 14, suburb: 14, street: 16, square: 17 }[k] ?? 15);

export function indexSearch(entries) {
  return entries.map((e) => ({
    e, full: normalize(e.name), words: e.name.split(/[ \-/]/).map(normalize).filter(Boolean),
  }));
}

export function toGeoResult(e) {
  return {
    displayName: `${e.name} — ${kindLabel(e.kind)}${e.in ? ", " + e.in : ""}`,
    lat: e.lat, lon: e.lon,
    bbox: e.bbox?.length === 4 ? { south: e.bbox[0], west: e.bbox[1], north: e.bbox[2], east: e.bbox[3] } : null,
    zoom: zoomFor(e.kind),
  };
}

/** Whole name or start of any word; house numbers and anything after a comma are ignored. */
export function searchAreas(index, query, refLat, refLon, limit = 8) {
  const q = normalize(query.split(",")[0].split(" ").filter((w) => !/\d/.test(w)).join(" "));
  if (q.length < 2) return [];
  const hits = [];
  for (const x of index) {
    const score = x.full === q ? 0 : x.full.startsWith(q) ? 1 : x.words.some((w) => w.startsWith(q)) ? 2 : -1;
    if (score < 0) continue;
    hits.push([x.e, score, distanceMeters(refLat, refLon, x.e.lat, x.e.lon)]);
  }
  hits.sort((a, b) => a[1] - b[1] || kindRank(a[0].kind) - kindRank(b[0].kind) || a[2] - b[2]);
  const out = [], seen = new Set();
  for (const [e] of hits) {
    const r = toGeoResult(e);
    if (seen.has(r.displayName)) continue;
    seen.add(r.displayName); out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

/** Café names containing the query (accent- and case-insensitive), exact names first, then nearest. */
export function searchCafes(places, query, refLat, refLon) {
  const q = normalize(query);
  if (q.length < 2) return [];
  const seen = new Set();
  return places.filter((p) => !seen.has(p.id) && seen.add(p.id) && normalize(p.name).includes(q))
    .map((p) => [p, normalize(p.name) === q ? 0 : 1, distanceMeters(refLat, refLon, p.lat, p.lon)])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
}

// ---------------------------------------------------------------------------------------------
// OSM notes (Network.kt NotesClient, MyReports.kt)

export const tagValue = (s) => ({ YES: "yes", LIMITED: "limited", NO: "no" }[s] ?? null);

/** answers: { FEATURE_KEY: Status } -> { osmTag: value } for the answered ones. */
export function facilityTags(answers) {
  const out = {};
  for (const f of FEATURES) { const v = tagValue(answers[f.key]); if (v) out[f.tag] = v; }
  return out;
}

export function noteText(place, report) {
  const lines = [];
  const np = report.newPlace;
  if (np) {
    lines.push(`Missing place: "${np.name}" (suggested tags amenity=${np.amenity}, name=${np.name})`);
    lines.push("A visitor says this place exists at this location but isn't on the map yet.");
    if (FEATURES.some((f) => (report.answers[f.key] ?? Status.UNKNOWN) !== Status.UNKNOWN)) lines.push("Family facilities:");
  } else {
    lines.push(`Family-friendliness report for "${place.name}" (${osmUrl(place)}):`);
  }
  for (const f of FEATURES) {
    const v = tagValue(report.answers[f.key]);
    if (v) lines.push(`- ${f.label}: ${v} (suggested tag ${f.tag}=${v})`);
  }
  if (report.comment?.trim()) { lines.push(""); lines.push(`Comment: ${report.comment.trim()}`); }
  lines.push("");
  lines.push("Reported by a visitor via the babylatte website. #babylatte");
  return lines.join("\n");
}

/** GET /api/0.6/notes/{id}.json -> { status, closedAt, mapperComment } */
export function parseNote(json) {
  const p = json.properties || {};
  const status = p.status === "closed" ? "CLOSED" : p.status === "hidden" ? "HIDDEN" : "OPEN";
  const comments = (p.comments || []).filter((c) => c.action !== "opened").map((c) => (c.text || "").trim()).filter(Boolean);
  return { status, closedAt: p.closed_at ?? null, mapperComment: comments.length ? comments[comments.length - 1] : null };
}

const TAG_LINE = /\(suggested tag ([^=\s()]+)=([^\s()]+)\)/g;
const NEW_PLACE = /^Missing place: "(.*)" \(suggested tags amenity=([a-z_]+),/;
const EXISTING = /^Family-friendliness report for "(.*)" \(https?:\/\/[^\s/]+\/(node|way|relation)\/(\d+)\)/;

/** Rebuilds a report (and, for an added café in review, its pin) from a note. Null if not from babylatte. */
export function parseImport(json, noteUrl) {
  const p = json.properties; if (!p) return null;
  const id = Number(p.id); const text = p.comments?.[0]?.text;
  if (!id || !text || !text.includes("#babylatte")) return null;
  const [lon, lat] = json.geometry?.coordinates || [];
  if (lat == null || lon == null) return null;
  const tags = {}; for (const m of text.matchAll(TAG_LINE)) tags[m[1]] = m[2];
  const state = parseNote(json);
  const firstLine = text.split("\n")[0];
  const base = { noteId: id, noteUrl, createdAt: utc(p.date_created) ?? 0, reportedTags: tags,
    status: state.status, closedAt: state.closedAt, mapperComment: state.mapperComment, onMap: false, lastChecked: 0 };
  let m = NEW_PLACE.exec(firstLine);
  if (m) {
    const placeId = `${PENDING_PREFIX}note-${id}`;
    const report = { ...base, placeId, placeName: m[1], isNewPlace: true };
    const pending = state.status === "OPEN" ? { id: placeId, name: m[1], lat, lon, category: m[2],
      tags: { name: m[1], amenity: m[2], ...tags, [TAG_NOTE_URL]: noteUrl } } : null;
    return { report, pending };
  }
  m = EXISTING.exec(firstLine);
  if (m) return { report: { ...base, placeId: `${m[2]}/${m[3]}`, placeName: m[1], isNewPlace: false }, pending: null };
  return null;
}

/** Note numbers in pasted text (links or plain numbers), sorted. */
export function noteIds(input) {
  const ids = [...String(input).matchAll(/(?<![\d.])\d{3,12}(?![\d.])/g)].map((m) => Number(m[0]));
  return [...new Set(ids)].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------------------------
// Overpass, for areas outside the offline data (OverpassClient)

export function overpassQuery(b, amenities) {
  const box = `${b.south},${b.west},${b.north},${b.east}`;
  return `[out:json][timeout:60];(${amenities.map((a) => `nwr["amenity"="${a}"]["name"](${box});`).join("")});out center tags qt 600;`;
}

export function parseOverpass(json) {
  return (json.elements || []).flatMap((el) => {
    const c = el.center || el; const tags = el.tags || {};
    if (c.lat == null || c.lon == null || !tags.name) return [];
    return [{ id: `${el.type}/${el.id}`, name: tags.name, lat: c.lat, lon: c.lon, category: tags.amenity || "cafe", tags }];
  });
}

// ---------------------------------------------------------------------------------------------
// Coverage of the offline data (0.1° cells containing places)

export const cell = (lat, lon) => `${Math.floor(lat / 0.1)}:${Math.floor(lon / 0.1)}`;
