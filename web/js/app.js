// babylatte web: the user interface. Logic lives in logic.js (tested), data and OSM calls in data.js.
/* global L */
import * as B from "./logic.js";
import { OfflineData, store, DEV, createNote, geocode, overpass, refreshReports, restoreReports, addPendingWithContext } from "./data.js";

const MAX_PINS = 700;
const MAX_AREA_DEG2 = 0.016;     // largest area searched live via Overpass (outside the offline data)
const MIN_FIT_AREA_DEG2 = 0.0002;
const HOUR_MS = 3600 * 1000;
const COLORS = { mine: "#5B3A29", baby: "#3E7D5A", pram: "#C98A1A", none: "#8A8580" };
const STATUS_LOOK = { YES: ["Yes", "#3E7D5A"], LIMITED: ["Limited", "#C98A1A"], NO: ["No", "#B4483A"], UNKNOWN: ["Unknown", "#8A8580"] };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const offline = new OfflineData();
const S = {
  places: [],                 // real places in the current map area (offline data or live Overpass)
  live: [],                   // recent Overpass areas: { box, cat, places }
  filters: new Set(store.filters()),
  category: store.category(),
  selected: null,
  user: null,                 // { lat, lon }
  tab: "map",
  placing: false,
  loadingText: null,
};

// ---------------------------------------------------------------------------------------------
// Map

const cam = store.camera();
const map = L.map("map", { zoomControl: false, attributionControl: true }).setView([cam.lat, cam.lon], cam.zoom);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
L.control.zoom({ position: "topleft" }).addTo(map); // the details panel covers the right side on desktop
const pinLayer = L.layerGroup().addTo(map);
let userMarker = null;

function pinIcon(color, selected, dim) {
  const w = selected ? 42 : 28, h = selected ? 56 : 38;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 34 46" class="pin${dim ? " dim" : ""}">
    <path d="M17 45C17 45 2 27 2 16a15 15 0 1 1 30 0c0 11-15 29-15 29z" fill="${color}" stroke="white" stroke-width="2.5"/>
    <circle cx="17" cy="16" r="5.5" fill="white"/></svg>`;
  const halo = selected ? `<div class="halo" style="width:64px;height:64px;left:${w / 2 - 32}px;top:${h - 32}px"></div>` : "";
  return L.divIcon({ html: halo + svg, className: "", iconSize: [w, h], iconAnchor: [w / 2, h] });
}

function pinColor(p) {
  if (B.isMine(p)) return COLORS.mine;
  if (B.isBabyFriendly(p)) return COLORS.baby;
  const pram = B.status(p, "PRAM_ACCESS");
  return pram === "YES" || pram === "LIMITED" ? COLORS.pram : COLORS.none;
}

const box = () => { const b = map.getBounds(); return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() }; };
const area = (b) => (b.north - b.south) * (b.east - b.west);
const center = () => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; };
const ref = () => S.user ?? center();

map.on("moveend", () => {
  const c = map.getCenter();
  store.setCamera({ lat: c.lat, lon: c.lng, zoom: map.getZoom() });
  loadArea();
});
map.on("click", () => { if (S.selected && !S.placing) select(null); });

// ---------------------------------------------------------------------------------------------
// Data for the visible area

const amenities = () => B.CATEGORIES[S.category].amenities;
const contains = (outer, inner) => inner.south >= outer.south && inner.north <= outer.north && inner.west >= outer.west && inner.east <= outer.east;

function loadArea() {
  const b = box();
  const fromOffline = offline.query(b, amenities());
  $("#area-btn").hidden = true;
  if (fromOffline) {
    S.places = fromOffline;
    setStatus(null);
  } else {
    const hit = S.live.find((x) => x.cat === S.category && contains(x.box, b));
    if (hit) { S.places = hit.places.filter((p) => p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east); setStatus(null); }
    else {
      S.places = [];
      if (!offline.hasData && offline.syncing) setStatus("Downloading café data…");
      else if (area(b) > MAX_AREA_DEG2) setStatus(offline.hasData ? "No offline data here. Zoom in to search this area." : "Zoom in to search for cafés here.");
      else { setStatus(null); $("#area-btn").hidden = false; }
    }
  }
  render();
}

async function searchThisArea() {
  const b = box();
  $("#area-btn").hidden = true;
  setStatus("Searching OpenStreetMap…");
  try {
    const places = await overpass(b, amenities());
    S.live = [{ box: b, cat: S.category, places }, ...S.live].slice(0, 12);
    S.places = places;
    setStatus(places.length ? null : "No cafés found here.");
    render();
  } catch (e) { setStatus(null); $("#area-btn").hidden = false; toast(e.message, true); }
}

/** Your added cafés: drop the ones whose official version has arrived. */
function currentPending() {
  const pending = store.pending();
  const done = B.resolved(pending, S.places);
  if (done.size) {
    store.removePending([...done]);
    store.editReports((r) => (done.has(r.placeId) ? { ...r, onMap: true } : r));
  }
  return pending.filter((p) => !done.has(p.id));
}

function visiblePlaces() {
  const reports = store.reports();
  const places = B.applyMyReports(S.places, reports).filter((p) => B.matches(p, [...S.filters]));
  const r = ref();
  return B.withPending(B.sortPlaces(places, r.lat, r.lon), currentPending());
}

// ---------------------------------------------------------------------------------------------
// Rendering

function render() {
  const visible = visiblePlaces();
  renderPins(visible);
  $("#list-label").textContent = `List (${visible.length})`;
  if (S.tab === "list") renderList(visible);
  renderLegend(visible);
}

function renderPins(visible) {
  pinLayer.clearLayers();
  const shown = visible.slice(0, MAX_PINS);
  const sel = S.selected;
  for (const p of shown) {
    if (sel && p.id === sel.id) continue;
    const m = L.marker([p.lat, p.lon], { icon: pinIcon(pinColor(p), false, !!sel), keyboard: false, title: p.name });
    m.on("click", (e) => { L.DomEvent.stopPropagation(e); select(p); });
    pinLayer.addLayer(m);
  }
  if (sel) { // selected pin last, on top, bigger
    const p = visible.find((x) => x.id === sel.id) ?? sel;
    pinLayer.addLayer(L.marker([p.lat, p.lon], { icon: pinIcon(pinColor(p), true, false), zIndexOffset: 1000, title: p.name }));
  }
}

function renderLegend(visible) {
  const mine = visible.some(B.isMine);
  const hidden = S.places.length - visible.filter((p) => !B.isPending(p)).length;
  $("#legend").innerHTML =
    `<div><i style="background:${COLORS.baby}"></i>Baby friendly</div><div><i style="background:${COLORS.pram}"></i>Pram access</div>` +
    `<div><i style="background:${COLORS.none}"></i>No info yet</div>` + (mine ? `<div><i style="background:${COLORS.mine}"></i>Yours, in review</div>` : "") +
    (hidden > 0 ? `<div class="note">${hidden} hidden by filters</div>` : "");
}

function setStatus(text) { const el = $("#status"); el.hidden = !text; el.textContent = text || ""; }

function featureIcons(p) { return B.FEATURES.filter((f) => B.status(p, f.key) === "YES").map((f) => f.icon).join(""); }

function placeRow(p) {
  const r = ref();
  const d = B.formatDistance(B.distanceMeters(r.lat, r.lon, p.lat, p.lon));
  const icons = featureIcons(p);
  const el = document.createElement("div");
  el.className = "row";
  el.innerHTML = `<span class="dot" style="background:${pinColor(p)}"></span><div class="main"><div class="name">${esc(p.name)}</div>
    <div class="sub">${esc(B.address(p) || p.category.replace("_", " "))}</div>
    ${icons ? `<div class="icons">${icons}</div>` : `<div class="sub"><i>No family info yet. Tap to add</i></div>`}</div>
    <span class="dist">${d}</span>`;
  el.onclick = () => focus(p);
  return el;
}

function renderList(visible = visiblePlaces()) {
  const el = $("#list");
  el.replaceChildren();
  if (!visible.length) { el.innerHTML = `<div class="empty">No cafés in this map area${S.filters.size ? " with these filters" : ""}.</div>`; return; }
  visible.slice(0, 300).forEach((p) => el.appendChild(placeRow(p)));
}

// ---------------------------------------------------------------------------------------------
// Filters and tabs

function renderChips() {
  const el = $("#chips");
  el.replaceChildren();
  const cat = document.createElement("button");
  cat.className = "chip cat";
  cat.textContent = S.category === "CAFES" ? "☕ Cafés only" : "🍽️ Cafés & food";
  cat.onclick = () => { S.category = S.category === "CAFES" ? "CAFES_AND_FOOD" : "CAFES"; store.setCategory(S.category); renderChips(); loadArea(); };
  el.appendChild(cat);
  for (const f of B.FILTERS) {
    const b = document.createElement("button");
    b.className = "chip" + (S.filters.has(f.key) ? " on" : "");
    b.textContent = `${f.icon} ${f.label}`;
    b.onclick = () => {
      S.filters.has(f.key) ? S.filters.delete(f.key) : S.filters.add(f.key);
      store.setFilters([...S.filters]); renderChips(); render();
    };
    el.appendChild(b);
  }
}

function showTab(tab) {
  S.tab = tab;
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${tab}`));
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  if (tab === "map") setTimeout(() => map.invalidateSize(), 0);
  if (tab === "list") renderList();
  if (tab === "saved") { renderSaved(); refreshReports(offline).then((changed) => { if (changed) { renderSaved(); render(); } }); }
}

// ---------------------------------------------------------------------------------------------
// Selection and details

function select(p) {
  S.selected = p;
  const sheet = $("#sheet");
  if (!p) { sheet.hidden = true; render(); return; }
  // Show the latest version (with your reports applied) when it's in the current data.
  const current = visiblePlaces().find((x) => x.id === p.id) ?? B.applyMyReports([p], store.reports())[0];
  S.selected = current;
  sheet.replaceChildren(details(current));
  sheet.hidden = false;
  sheet.scrollTop = 0;
  render();
}

function focus(p) {
  showTab("map");
  map.setView([p.lat, p.lon], Math.max(map.getZoom(), 16));
  // Keep the pin clear of the details sheet on phones.
  if (window.innerWidth < 900) map.panBy([0, map.getSize().y * 0.3], { animate: false });
  select(p);
}

function details(p) {
  const el = document.createElement("div");
  const fav = !!store.favorites()[p.id];
  const r = ref();
  const site = p.tags.website || p.tags["contact:website"];
  const phone = p.tags.phone || p.tags["contact:phone"];
  const meta = [p.category.replace("_", " "), B.formatDistance(B.distanceMeters(r.lat, r.lon, p.lat, p.lon)) + " away"].join(" · ");
  el.innerHTML = `<div class="grab"></div><button class="close" aria-label="Close">✕</button>
    <h2>${esc(p.name)}</h2><div class="meta">${esc(meta)}</div>
    ${B.address(p) ? `<div class="meta">${esc(B.address(p))}</div>` : ""}
    ${p.tags.opening_hours ? `<div class="meta">🕒 ${esc(p.tags.opening_hours)}</div>` : ""}
    <div class="actions">
      <a class="btn-o" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}">🧭 Directions</a>
      ${site ? `<a class="btn-o" target="_blank" rel="noopener" href="${esc(/^https?:/i.test(site) ? site : "https://" + site)}">🌐 Website</a>` : ""}
      ${phone ? `<a class="btn-o" href="tel:${esc(phone.replace(/\s/g, ""))}">📞 Call</a>` : ""}
      ${B.isPending(p) ? "" : `<button class="btn-o fav">${fav ? "♥ Saved" : "♡ Save"}</button>`}
    </div>
    <h3 style="margin:10px 0 4px;font-size:16px">Family facilities</h3>
    ${B.FEATURES.map((f) => { const [label, color] = STATUS_LOOK[B.status(p, f.key)];
      return `<div class="feat"><span class="ic">${f.icon}</span><span class="lbl">${f.label}</span><span class="badge" style="background:${color}">${label}</span></div>`; }).join("")}`;
  el.querySelector(".close").onclick = () => select(null);
  el.querySelector(".fav")?.addEventListener("click", () => { store.toggleFavorite(p); select(p); if (S.tab === "saved") renderSaved(); });

  if (B.isPending(p)) {
    el.insertAdjacentHTML("beforeend", `<div class="card mine"><h3>Added by you, waiting for review</h3>
      <p>Only you can see this pin for now. Once OpenStreetMap volunteers add the place, it appears for everyone and this copy disappears automatically.</p>
      <div class="actions">${p.tags[B.TAG_NOTE_URL] ? `<a class="btn-o" target="_blank" rel="noopener" href="${esc(p.tags[B.TAG_NOTE_URL])}">View note</a>` : ""}
      <button class="btn-o remove">Remove</button></div></div>`);
    el.querySelector(".remove").onclick = () => {
      store.removePending([p.id]);
      store.editReports((r) => (r.placeId === p.id ? { ...r, pinRemoved: true } : r));
      select(null);
    };
    return el;
  }
  const mineUrl = B.myReportNoteUrl(p);
  if (mineUrl) el.insertAdjacentHTML("beforeend", `<div class="card mine"><h3>Includes your report, waiting for review</h3>
    <p>Only you see your answers here for now. Once OpenStreetMap volunteers add them, everyone sees them.</p>
    <a class="btn-o" target="_blank" rel="noopener" href="${esc(mineUrl)}">View note</a></div>`);
  el.insertAdjacentHTML("beforeend", `<div class="card cta"><h3>Been here with a little one?</h3>
    <p>Share what you found. Your report goes to OpenStreetMap so it helps every parent.</p>
    <button class="btn report">✎ Add or correct info</button></div>
    <div class="actions"><a class="btn-o" target="_blank" rel="noopener" href="${B.osmUrl(p)}">View on OpenStreetMap</a></div>`);
  el.querySelector(".report").onclick = () => reportDialog(p);
  return el;
}

// ---------------------------------------------------------------------------------------------
// Dialogs

const dialog = $("#dialog");
function openDialog(title, bodyHtml, buttons) {
  dialog.innerHTML = `<div class="d-body"><h2>${esc(title)}</h2>${bodyHtml}</div><div class="d-actions"></div>`;
  const bar = dialog.querySelector(".d-actions");
  for (const b of buttons) {
    const btn = document.createElement("button");
    btn.className = b.primary ? "btn" : "text-btn";
    btn.textContent = b.label;
    btn.onclick = () => (b.onClick ? b.onClick(btn) : dialog.close()); // actions close it themselves if needed
    bar.appendChild(btn);
  }
  if (!dialog.open) dialog.showModal();
  return dialog;
}
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });

function pickList(title, items, label, onPick, extraButtons = []) {
  const d = openDialog(title, `<div class="picks"></div>`, [...extraButtons, { label: "Cancel" }]);
  const list = d.querySelector(".picks");
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "pick"; b.innerHTML = label(it);
    b.onclick = () => { dialog.close(); onPick(it); };
    list.appendChild(b);
  }
}

/** Report on a café (place) or add a missing one (place = null, at lat/lon). */
function reportDialog(place, at) {
  const answers = {};
  const isNew = !place;
  const types = [["cafe", "Café"], ["restaurant", "Restaurant"], ["ice_cream", "Ice cream"]];
  let amenity = "cafe";
  const body = `${isNew ? `<label for="np-name">Name *</label><input id="np-name" type="text" maxlength="200" autocomplete="off">
      <label>Type</label><div class="seg" id="np-type">${types.map(([v, l]) => `<button data-v="${v}" class="${v === amenity ? "on" : ""}">${l}</button>`).join("")}</div>
      <h3 style="margin:16px 0 0;font-size:16px">Family facilities (optional)</h3>`
      : `<p class="small">Tell us what you saw at <b>${esc(place.name)}</b>. Leave anything you're unsure about as “Don't know”.</p>`}
    ${B.FEATURES.map((f) => `<label>${f.icon} ${f.label}</label>
      ${f.key === "PRAM_ACCESS" ? `<div class="small">Can you get in with a pram without help? “Limited” = one small step.</div>` : ""}
      <div class="seg" data-f="${f.key}">${["YES", ...(f.key === "PRAM_ACCESS" ? ["LIMITED"] : []), "NO", "UNKNOWN"].map((s) =>
        `<button data-s="${s}" class="${s === "UNKNOWN" ? "on" : ""}">${s === "UNKNOWN" ? "Don't know" : STATUS_LOOK[s][0]}</button>`).join("")}</div>`).join("")}
    <label for="np-comment">Anything else? (optional)</label><textarea id="np-comment" rows="3" maxlength="1000"></textarea>
    <p class="small">Your report is posted anonymously and publicly as an OpenStreetMap note. Please only report what you saw yourself, and no personal details.</p>`;
  const d = openDialog(isNew ? "Add a missing café" : "Add or correct info", body, [
    { label: "Cancel" },
    { label: "Send", primary: true, onClick: (btn) => send(btn) },
  ]);
  d.querySelectorAll(".seg[data-f] button").forEach((b) => (b.onclick = () => {
    const seg = b.parentElement; seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    answers[seg.dataset.f] = b.dataset.s;
  }));
  d.querySelectorAll("#np-type button").forEach((b) => (b.onclick = () => {
    amenity = b.dataset.v; d.querySelectorAll("#np-type button").forEach((x) => x.classList.toggle("on", x === b));
  }));

  async function send(btn) {
    const comment = d.querySelector("#np-comment").value;
    const name = isNew ? d.querySelector("#np-name").value.trim() : place.name;
    if (isNew && !name) { toast("Please enter the café's name.", true); return; }
    const report = { answers, comment, newPlace: isNew ? { name, amenity } : null };
    if (!isNew && Object.values(answers).every((s) => s === "UNKNOWN") && !comment.trim()) { toast("Add at least one answer or a comment.", true); return; }
    const target = isNew
      ? { id: `${B.PENDING_PREFIX}${crypto.randomUUID()}`, name, lat: at.lat, lon: at.lon, category: amenity, tags: { name, amenity, ...B.facilityTags(answers) } }
      : place;
    btn.disabled = true; btn.textContent = "Sending…";
    try {
      const n = await createNote(target.lat, target.lon, B.noteText(target, report));
      store.addReport({ noteId: n.id, noteUrl: n.url, placeId: target.id, placeName: target.name, isNewPlace: isNew,
        createdAt: Date.now(), reportedTags: B.facilityTags(answers), status: "OPEN", closedAt: null, mapperComment: null, onMap: false, lastChecked: Date.now() });
      if (isNew) addPendingWithContext({ ...target, tags: { ...target.tags, [B.TAG_NOTE_URL]: n.url } }, offline, S.places);
      openDialog("Thank you!", `<p>Your report is on OpenStreetMap as a public note. Volunteers review notes and update the map, usually within days to weeks.</p>
        <p class="small">You see your answers ${isNew ? "as a dark pin" : "on this café"} right away. Follow it under Saved → My reports.</p>`,
        [{ label: "View your note", onClick: () => window.open(n.url, "_blank", "noopener") }, { label: "Done", primary: true }]);
      render();
      if (!isNew) select(place);
    } catch (e) {
      btn.disabled = false; btn.textContent = "Send";
      toast(`Couldn't send: ${e.message}. Are you online?`, true);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Add a café

function startAdd() {
  select(null); showTab("map");
  S.placing = true;
  $("#placing").hidden = false; $("#add-btn").hidden = true; $("#locate-btn").hidden = true;
  if (map.getZoom() < 17) map.setZoom(17);
}
function endAdd() { S.placing = false; $("#placing").hidden = true; $("#add-btn").hidden = false; $("#locate-btn").hidden = false; }

function confirmSpot() {
  const at = center();
  endAdd();
  const close = B.nearby([...S.places, ...currentPending()], at.lat, at.lon);
  if (!close.length) { reportDialog(null, at); return; }
  pickList("Is it one of these?", close, (p) => `<b>${esc(p.name)}</b><br><span class="small">${esc(B.address(p) || p.category)}</span>`,
    (p) => select(p), [{ label: "No, it's a new place", onClick: () => reportDialog(null, at) }]);
}

// ---------------------------------------------------------------------------------------------
// Search

async function search(query) {
  const q = query.trim();
  if (!q) return;
  const r = ref();
  const pool = [...(offline.places || []), ...S.places, ...currentPending()];
  const cafes = B.searchCafes(pool, q, r.lat, r.lon);
  if (cafes.length === 1) { focus(cafes[0]); return; }
  if (cafes.length) {
    pickList(`Cafés named “${q}”`, cafes.slice(0, 10), (p) => `<b>${esc(p.name)}</b><br><span class="small">${esc(B.address(p) || p.category)} · ${B.formatDistance(B.distanceMeters(r.lat, r.lon, p.lat, p.lon))}</span>`,
      focus, [{ label: "Search areas instead", onClick: () => { dialog.close(); searchLocation(q); } }]);
    return;
  }
  searchLocation(q);
}

async function searchLocation(q) {
  const r = ref();
  const results = offline.hasData ? B.searchAreas(await offline.searchIndex(), q, r.lat, r.lon) : [];
  if (results.length === 1 && !/\d/.test(q)) { goTo(results[0]); return; }
  if (results.length) {
    pickList("Which one?", results, (x) => esc(x.displayName), goTo,
      [{ label: "Search worldwide", onClick: () => { dialog.close(); searchOnline(q); } }]);
    return;
  }
  searchOnline(q);
}

async function searchOnline(q) {
  try {
    const results = await geocode(q);
    if (!results.length) toast(`No place found for “${q}”.`);
    else if (results.length === 1) goTo(results[0]);
    else pickList("Which one?", results, (x) => esc(x.displayName), goTo);
  } catch (e) { toast(`Search failed: ${e.message}`, true); }
}

function goTo(r) {
  select(null); showTab("map");
  const bb = r.bbox;
  if (bb && area(bb) >= MIN_FIT_AREA_DEG2 && area(bb) <= MAX_AREA_DEG2) map.fitBounds([[bb.south, bb.west], [bb.north, bb.east]]);
  else map.setView([r.lat, r.lon], r.zoom || 15);
}

// ---------------------------------------------------------------------------------------------
// Saved tab: favourites and My reports

const REPORT_LOOK = (r) => r.onMap ? ["✅ On the map", "#3E7D5A"]
  : r.status === "CLOSED" ? ["✔ Resolved by a mapper", "#3E7D5A"]
  : r.status === "HIDDEN" ? ["Removed by moderators", "#8A8580"]
  : ["⏳ Waiting for a mapper", "#C98A1A"];

function renderSaved() {
  const el = $("#saved");
  el.replaceChildren();
  const r = ref();
  el.insertAdjacentHTML("beforeend", `<div class="section">Saved cafés</div>`);
  const favs = B.sortPlaces(Object.values(store.favorites()), r.lat, r.lon);
  if (!favs.length) el.insertAdjacentHTML("beforeend", `<div class="hint">Tap “♡ Save” on a café to keep it here.</div>`);
  favs.forEach((p) => el.appendChild(placeRow(p)));

  el.insertAdjacentHTML("beforeend", `<div class="section">My reports</div>`);
  const reports = store.reports();
  el.insertAdjacentHTML("beforeend", `<div class="hint">${reports.length
    ? "Reports go to OpenStreetMap volunteers. When they've updated the map, it reaches everyone with the next daily data update."
    : "Info you add or correct shows up here, so you can follow it until it's on the map."}</div>`);
  for (const rep of reports) {
    const [label, color] = REPORT_LOOK(rep);
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `<span class="dot" style="background:${color}"></span><div class="main">
      <div class="name">${rep.isNewPlace ? "New café: " : ""}${esc(rep.placeName)}</div>
      <div class="sub">${label} · ${new Date(rep.createdAt).toLocaleDateString()}</div>
      ${rep.mapperComment ? `<div class="sub">“${esc(rep.mapperComment)}”</div>` : ""}</div><span class="dist">Note ↗</span>`;
    row.onclick = () => window.open(rep.noteUrl, "_blank", "noopener");
    el.appendChild(row);
  }
  const restore = document.createElement("button");
  restore.className = "text-btn"; restore.style.margin = "8px";
  restore.textContent = "Missing reports? Restore them from OpenStreetMap";
  restore.onclick = restoreDialog;
  el.appendChild(restore);
}

function restoreDialog() {
  const d = openDialog("Restore reports", `<p class="small">Reports are kept in this browser, so other devices (or the Android app) don't see them.
    Paste the links or numbers of your notes (one or many), e.g. openstreetmap.org/note/5640650.</p>
    <textarea id="restore-input" rows="4" placeholder="5640650, 5640428, …"></textarea>`, [
    { label: "Cancel" },
    { label: "Restore", primary: true, onClick: async (btn) => {
      const input = d.querySelector("#restore-input").value;
      if (!B.noteIds(input).length) { toast("No note numbers found.", true); return; }
      btn.disabled = true; btn.textContent = "Restoring…";
      const r = await restoreReports(input, offline);
      dialog.close();
      toast([`Restored ${r.restored} report${r.restored === 1 ? "" : "s"}`, r.skipped && `${r.skipped} skipped (already here or not from babylatte)`,
        r.failed && `${r.failed} couldn't be loaded`].filter(Boolean).join(". ") + ".", r.failed > 0 && !r.restored);
      renderSaved(); render();
    } },
  ]);
}

// ---------------------------------------------------------------------------------------------
// About, updates, location, toasts

function shortTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(+d) ? iso : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function aboutDialog() {
  const r = offline.region;
  const data = !r ? "Offline data: not downloaded yet."
    : `Offline data: ${r.placeCount.toLocaleString()} places in ${r.name}, downloaded ${shortTime(r.generated)}.` +
      (r.osmDataUntil ? ` Includes OpenStreetMap edits up to ${shortTime(r.osmDataUntil)}.` : "") + " New edits usually appear within a day.";
  openDialog("babylatte", `<p>Find pram- and baby-friendly cafés. Filters for changing tables, step-free access, highchairs and more.</p>
    <p class="small">Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, ODbL.</p>
    <p class="small">Privacy: no account, no tracking, no ads. Your location stays on your device; it only centres the map. Café data comes from GitHub;
    map images, searches outside the offline data, and reports go to OpenStreetMap services. Saved cafés and reports stay in this browser.
    Reports are posted anonymously and publicly to OpenStreetMap.</p>
    <p class="small">${esc(data)}${offline.lastError ? ` (Last check failed: ${esc(offline.lastError)})` : ""}</p>
    <p class="small">Missing info? Open a café and tap “Add or correct info”.</p>`, [
    { label: offline.syncing ? "Checking…" : "Check for updates", onClick: async (btn) => {
      btn.disabled = true; btn.textContent = "Checking…";
      await checkForUpdates(true); dialog.close();
    } },
    { label: "Close", primary: true },
  ]);
}

async function checkForUpdates(force = false) {
  const due = !offline.hasData || Date.now() - store.lastChecked() > HOUR_MS;
  if ((!force && !due) || offline.syncing) return;
  if (!offline.hasData) setStatus("Downloading café data…");
  try {
    const changed = await offline.sync();
    if (changed) loadArea(); else setStatus(null);
    if (force) toast(changed ? "Downloaded the latest café data." : "Café data is up to date.");
  } catch (e) {
    setStatus(null);
    if (force || !offline.hasData) toast("Couldn't download café data. Are you online?", true);
  }
}

function locate() {
  if (!navigator.geolocation) { toast("Location isn't available in this browser.", true); return; }
  navigator.geolocation.getCurrentPosition((pos) => {
    S.user = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    if (userMarker) userMarker.remove();
    userMarker = L.marker([S.user.lat, S.user.lon], { icon: L.divIcon({ className: "", html: '<div class="you"></div>', iconSize: [16, 16] }), interactive: false }).addTo(map);
    map.setView([S.user.lat, S.user.lon], Math.max(map.getZoom(), 16));
  }, () => toast("Couldn't get your location. Check the browser's permission.", true), { enableHighAccuracy: true, timeout: 15000 });
}

let toastTimer;
function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4500);
}

// ---------------------------------------------------------------------------------------------
// Start

$("#search").addEventListener("submit", (e) => { e.preventDefault(); $("#q").blur(); search($("#q").value); });
$("#about-btn").onclick = aboutDialog;
$("#area-btn").onclick = searchThisArea;
$("#locate-btn").onclick = locate;
$("#add-btn").onclick = startAdd;
$("#place-cancel").onclick = endAdd;
$("#place-ok").onclick = confirmSpot;
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkForUpdates(); });
if (DEV) $("#dev-banner").hidden = false;
renderChips();

(async () => {
  try { await offline.load(); } catch { /* nothing stored yet */ }
  loadArea();
  checkForUpdates();
  refreshReports(offline).then((changed) => changed && render()).catch(() => {});
})();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
