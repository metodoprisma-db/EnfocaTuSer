import assert from "node:assert/strict";
import test from "node:test";
import { purgeLegacyCopies } from "../src/lib/local-privacy.ts";
import type { DraftStorage } from "../src/lib/draft-io.ts";

function storageOf(values: Map<string, string>): DraftStorage {
  return {get length() {return values.size;}, key: (index) => [...values.keys()][index] ?? null, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => {values.set(key, value);}, removeItem: (key) => {values.delete(key);}};
}
test("borrar invitado retira activo y borradores sin consumir reclamaciones de cuentas", () => {
  const values = new Map([
    ["enfoca-tu-ser:v2:guest", JSON.stringify({version: 1, active: {note: "invitada"}, claims: [{claimedBy: "A", data: {note: "A"}}, {claimedBy: "B", data: {note: "B"}}]})],
    ["enfoca-tu-ser:journal-draft:guest", "borrador"], ["enfoca-tu-ser:journal-draft:B", "B"],
  ]);
  purgeLegacyCopies(storageOf(values), "guest");
  const result = JSON.parse(values.get("enfoca-tu-ser:v2:guest")!);
  assert.equal(result.active, null);
  assert.equal(result.claims.length, 2);
  assert.equal(values.has("enfoca-tu-ser:journal-draft:guest"), false);
  assert.equal(values.get("enfoca-tu-ser:journal-draft:B"), "B");
});
test("borrar A conserva datos, borradores y reclamaciones de B", () => {
  const values = new Map([
    ["enfoca-tu-ser:v2:user:A", "privado A"], ["enfoca-tu-ser:v2:user:B", "privado B"],
    ["enfoca-tu-ser:v2:guest", JSON.stringify({version: 1, active: null, claims: [{claimedBy: "A", data: {}}, {claimedBy: "B", data: {}}]})],
    ["enfoca-tu-ser:journal-draft:A:conflict:1", "A"], ["enfoca-tu-ser:journal-draft:B", "B"],
  ]);
  purgeLegacyCopies(storageOf(values), "A");
  assert.equal(values.has("enfoca-tu-ser:v2:user:A"), false);
  assert.equal(values.get("enfoca-tu-ser:v2:user:B"), "privado B");
  assert.deepEqual(JSON.parse(values.get("enfoca-tu-ser:v2:guest")!).claims.map((r: {claimedBy: string}) => r.claimedBy), ["B"]);
  assert.equal(values.has("enfoca-tu-ser:journal-draft:A:conflict:1"), false);
});
test("solo retira un origen sin dueño cuando coincide con una copia de esta cuenta", () => {
  const source = {journalEntries: [{id: "anterior", content: "privado"}]};
  const values = new Map([["enfoca-tu-ser:v1", JSON.stringify(source)], ["enfoca-tu-ser:v2", JSON.stringify({journalEntries: [{id: "otra", content: "de otra persona"}]})]]);
  purgeLegacyCopies(storageOf(values), "A", [{...source, progress: [], assessments: [], practiceSessions: []}]);
  assert.equal(values.has("enfoca-tu-ser:v1"), false);
  assert.equal(values.has("enfoca-tu-ser:v2"), true);
});
