// Run with: node --test web/test
// Mirrors the Android unit tests (app/src/test), so the website and the app follow the same rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as L from "../js/logic.js";

const real = (id, name, lat, lon, tags = {}) => ({ id: `node/${id}`, name, lat, lon, category: "cafe", tags: { name, ...tags } });
const pending = (name, lat, lon, tags = {}) => ({ id: L.PENDING_PREFIX + name, name, lat, lon, category: "cafe", tags: { name, ...tags } });
const note = (id) => JSON.parse(readFileSync(new URL(`../../app/src/test/resources/note-${id}.json`, import.meta.url)));

test("tags become family features", () => {
  const p = real(1, "Kaf", 55.68, 12.57, { changing_table: "yes", wheelchair: "limited", highchair: "3", ramp: "no" });
  assert.equal(L.status(p, "CHANGING_TABLE"), L.Status.YES);
  assert.equal(L.status(p, "PRAM_ACCESS"), L.Status.LIMITED);
  assert.equal(L.status(p, "HIGHCHAIR"), L.Status.YES); // a count
  assert.equal(L.status(p, "TOILETS"), L.Status.YES); // implied by the changing table
  assert.equal(L.status(real(2, "x", 0, 0, { ramp: "no" }), "PRAM_ACCESS"), L.Status.UNKNOWN); // no ramp ≠ no access
  assert.equal(L.status(real(3, "x", 0, 0, { "entrance:step_count": "0" }), "PRAM_ACCESS"), L.Status.YES);
  assert.equal(L.babyScore(p), 2);
  assert.ok(!L.isBabyFriendly(p)); // changing table + highchair, but no breastfeeding info
  assert.ok(!L.isBabyFriendly(real(4, "x", 0, 0, { stroller: "yes", highchair: "yes", kids_area: "yes" })));
  assert.ok(L.isBabyFriendly(real(5, "x", 0, 0, { changing_table: "yes", baby_feeding: "yes" })));
});

test("filters; pram access accepts limited", () => {
  const p = real(1, "Kaf", 55.68, 12.57, { stroller: "limited" });
  assert.ok(L.matches(p, ["PRAM_ACCESS"]));
  assert.ok(!L.matches(p, ["CHANGING_TABLE"]));
  assert.ok(!L.matches(p, [L.BABY_FRIENDLY]));
  assert.ok(L.matches(p, []));
});

test("sorting: family score first, then distance", () => {
  const near = real(1, "Near", 55.6801, 12.57);
  const far = real(2, "Far", 55.70, 12.57);
  const family = real(3, "Family", 55.75, 12.57, { changing_table: "yes" });
  assert.deepEqual(L.sortPlaces([far, near, family], 55.68, 12.57).map((p) => p.name), ["Family", "Near", "Far"]);
  assert.equal(L.formatDistance(1234), "1.2 km");
  assert.equal(L.formatDistance(87), "80 m");
});

test("normalize folds Danish letters and accents", () => {
  assert.equal(L.normalize("Café Børne-Hjørnet!"), "cafebornehjornet");
  assert.equal(L.normalize("København"), L.normalize("kobenhavn"));
  assert.equal(L.normalize("Æblehaven"), "aeblehaven");
});

test("pending pin resolves when the official place appears nearby", () => {
  const mine = pending("Café Børnehjørnet", 55.68, 12.57);
  assert.deepEqual([...L.resolved([mine], [real(9, "Cafe Bornehjornet", 55.68027, 12.57)])], [mine.id]);
  assert.equal(L.resolved([mine], [real(1, "Café Børnehjørnet", 55.69, 12.57), real(2, "Pizza Napoli", 55.68001, 12.57001)]).size, 0);
});

test("generic or pre-existing names don't remove the pin", () => {
  assert.equal(L.resolved([pending("Cafe Lune", 55.68, 12.57)], [real(1, "Café", 55.6801, 12.57)]).size, 0);
  const kop = pending("Lille Kop", 55.68, 12.57);
  const nextDoor = real(2, "Café Lille Kop", 55.6802, 12.57);
  const mine = { ...kop, tags: { ...kop.tags, [L.TAG_EXISTING]: L.existingIds([nextDoor], kop.lat, kop.lon) } };
  assert.equal(L.resolved([mine], [nextDoor]).size, 0);
  assert.equal(L.resolved([mine], [nextDoor, real(3, "Café Lille Kop", 55.68005, 12.57)]).size, 1);
  assert.ok(L.namesMatch(L.normalize("Lille Kop"), L.normalize("Café Lille Kop")));
  assert.ok(!L.namesMatch(L.normalize("Bageri"), L.normalize("Lagkagehuset Bageri og Café")));
});

test("your places come first", () => {
  const mine = pending("Lille Kop", 55.68, 12.57);
  assert.ok(!L.matches(mine, [L.BABY_FRIENDLY]));
  assert.deepEqual(L.withPending([real(1, "A", 55.68, 12.57)], [mine]).map((p) => p.id), [mine.id, "node/1"]);
});

test("your reports show right away until the map has them", () => {
  const eh = real(8269993820, "Espresso House", 55.6957, 12.566);
  const now = Date.parse("2026-11-21T20:00:00Z");
  const r = { noteId: 1, noteUrl: "https://www.openstreetmap.org/note/1", placeId: eh.id, isNewPlace: false, createdAt: 1,
    reportedTags: { changing_table: "yes" }, status: "OPEN", onMap: false };
  const shown = L.applyMyReports([eh], [r], now)[0];
  assert.equal(L.status(shown, "CHANGING_TABLE"), L.Status.YES);
  assert.ok(L.isMine(shown));
  assert.ok(!L.isMine(L.applyMyReports([eh], [{ ...r, onMap: true }], now)[0]));
  assert.ok(L.isMine(L.applyMyReports([eh], [{ ...r, status: "CLOSED", closedAt: "2026-11-20 08:00:00 UTC" }], now)[0]));
  assert.ok(!L.isMine(L.applyMyReports([eh], [{ ...r, status: "CLOSED", closedAt: "2026-11-15 08:00:00 UTC" }], now)[0]));
  const later = { ...r, createdAt: 2, reportedTags: { changing_table: "no" } };
  assert.equal(L.status(L.applyMyReports([eh], [later, r], now)[0], "CHANGING_TABLE"), L.Status.NO);
  assert.ok(L.isOnMap(r, { ...eh, tags: { ...eh.tags, changing_table: "yes" } }));
});

test("offline area search ranks like the app", () => {
  const index = L.indexSearch([
    { name: "Nørrebro", kind: "suburb", lat: 55.694, lon: 12.549, in: "København", bbox: [55.68, 12.53, 55.71, 12.57] },
    { name: "Nørrebrogade", kind: "street", lat: 55.69, lon: 12.553, in: "Nørrebro" },
    { name: "Jægersborggade", kind: "street", lat: 55.6915, lon: 12.5455, in: "Nørrebro" },
    { name: "Nørrebrogade", kind: "street", lat: 56.1, lon: 10.2, in: "Aarhus" },
    { name: "Store Kongensgade", kind: "street", lat: 55.684, lon: 12.588, in: "Indre By" },
  ]);
  assert.deepEqual(L.searchAreas(index, "norrebro", 55.68, 12.57).map((r) => r.displayName),
    ["Nørrebro — area, København", "Nørrebrogade — street, Nørrebro", "Nørrebrogade — street, Aarhus"]);
  assert.equal(L.searchAreas(index, "Jaegersborggade 10, 2200 København N", 55.68, 12.57)[0].displayName, "Jægersborggade — street, Nørrebro");
  assert.equal(L.searchAreas(index, "kongens", 55.68, 12.57).length, 1);
  assert.equal(L.searchAreas(index, "gade", 55.68, 12.57).length, 0);
  const area = L.searchAreas(index, "Nørrebro", 55.68, 12.57)[0];
  assert.deepEqual(area.bbox, { south: 55.68, west: 12.53, north: 55.71, east: 12.57 });
});

test("note text matches the app's format (so Restore works for both)", () => {
  const answers = { CHANGING_TABLE: "YES", PRAM_ACCESS: "LIMITED", HIGHCHAIR: "UNKNOWN" };
  const text = L.noteText(pending("Lille Kop", 55.68, 12.57), { answers, comment: "Entrance on the corner", newPlace: { name: "Lille Kop", amenity: "cafe" } });
  assert.ok(text.startsWith('Missing place: "Lille Kop" (suggested tags amenity=cafe, name=Lille Kop)'));
  assert.ok(text.includes("changing_table=yes") && text.includes("stroller=limited") && !text.includes("highchair"));
  assert.ok(text.endsWith("#babylatte"));
  assert.deepEqual(L.facilityTags(answers), { changing_table: "yes", stroller: "limited" });
  // Round trip through Restore
  const json = { type: "Feature", geometry: { coordinates: [12.57, 55.68] },
    properties: { id: 7, status: "open", date_created: "2026-12-02 10:00:00 UTC", comments: [{ action: "opened", text }] } };
  const imp = L.parseImport(json, "u");
  assert.equal(imp.pending.name, "Lille Kop");
  assert.equal(imp.pending.tags.stroller, "limited");
});

test("restores from the real Espresso House notes", () => {
  const added = L.parseImport(note(5640650), "https://www.openstreetmap.org/note/5640650");
  assert.ok(added.report.isNewPlace);
  assert.equal(added.report.placeName, "Espresso House");
  assert.equal(added.pending.lat, 55.7260462);
  assert.equal(added.pending.tags.stroller, "yes");
  assert.equal(added.report.createdAt, L.utc("2026-11-19 21:13:41 UTC"));
  const rep = L.parseImport(note(5640428), "https://www.openstreetmap.org/note/5640428");
  assert.equal(rep.report.placeId, "node/8269993820");
  assert.equal(rep.report.reportedTags.kids_area, "yes");
  assert.equal(rep.pending, null);
  const other = note(5640428); other.properties.comments[0].text = other.properties.comments[0].text.replace("#babylatte", "");
  assert.equal(L.parseImport(other, "x"), null);
});

test("note numbers from pasted links", () => {
  assert.deepEqual(L.noteIds("https://www.openstreetmap.org/note/5640650 and 5640428, #map=19/55.72604/12.58031"), [5640428, 5640650]);
});

test("overpass query and parsing", () => {
  const q = L.overpassQuery({ south: 55.6, west: 12.9, north: 55.61, east: 13 }, ["cafe"]);
  assert.equal(q, '[out:json][timeout:60];(nwr["amenity"="cafe"]["name"](55.6,12.9,55.61,13););out center tags qt 600;');
  const parsed = L.parseOverpass({ elements: [{ type: "way", id: 5, center: { lat: 55.6, lon: 13 }, tags: { name: "Malmö Kaffe", amenity: "cafe" } }, { type: "node", id: 6, lat: 1, lon: 2, tags: {} }] });
  assert.deepEqual(parsed.map((p) => p.id), ["way/5"]);
});
