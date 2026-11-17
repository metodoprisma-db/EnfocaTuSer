import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { IDBObjectStore } from "fake-indexeddb";
import { readSpace, transactSpace, saveChange, importGuest, finalizeGuestImport } from "../src/lib/local-repository.ts";
import { freshRecord, operationsBetween, reconcileRecord, replayOperations } from "../src/lib/sync-protocol.ts";
import type { AppData, JournalEntry } from "../src/types/app.ts";

function empty(): AppData {
  return { version: 2, progress: [], practiceSessions: [], journalEntries: [], assessments: [], profile: {email: null, billingEmail: null, displayName: null, role: "user", timezone: null, timezoneManual: false, presenceDaysCount: 1, currentRhythmCount: 1, lastActiveDate: null, planType: "free_beta", subscriptionStatus: "active", accessUntil: null, reminderEnabled: false}, lastCompassEmotion: "Temor", giftUnlockedAt: null, syncedUserIds: [], sync: {pendingJournalDeletes: [], pendingProgressDeletes: [], clearAll: false, profilePatch: {}} };
}
const id = () => crypto.randomUUID();
const note = (title: string): JournalEntry => ({id: id(), title, content: title, entryType: "free", itemIndex: null, practiceSessionId: null, createdAt: new Date().toISOString()});

test("dos pestañas conservan ambas notas y la outbox en una sola transacción", async () => {
  const seed = empty();
  const identity = id();
  const a = note("A"), b = note("B");
  await Promise.all([
    saveChange(identity, seed, {...seed, journalEntries: [a]}, id),
    saveChange(identity, seed, {...seed, journalEntries: [b]}, id),
  ]);
  const record = await readSpace(identity, seed);
  assert.deepEqual(new Set(record.data.journalEntries.map((e) => e.id)), new Set([a.id, b.id]));
  assert.equal(record.pending.length, 2);
  assert.equal((await readSpace(id(), seed)).data.journalEntries.length, 0);
});

test("una copia atribuida a B no puede inicializar el espacio de A", async () => {
  const a = id(), b = id(), seed = empty();
  const other = {...seed, syncedUserIds: [b], journalEntries: [note("privada B")]};
  await assert.rejects(transactSpace(a, other, (record) => record), /otra identidad/);
  assert.equal((await readSpace(a, seed)).data.journalEntries.length, 0);
});

test("un fallo de storage aborta contenido y operaciones sin confirmar guardado", async () => {
  const seed = empty(), identity = id();
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function() { throw new DOMException("Quota", "QuotaExceededError"); };
  try { await assert.rejects(saveChange(identity, seed, {...seed, journalEntries: [note("retener borrador")]}, id)); }
  finally { IDBObjectStore.prototype.put = original; }
  const record = await readSpace(identity, seed);
  assert.equal(record.pending.length, 0);
  assert.equal(record.data.journalEntries.length, 0);
});

test("la invitada se reserva atómicamente, retiene origen y no duplica al reanudar", async () => {
  const seed = empty(), a = id(), b = id();
  await transactSpace("guest", seed, (record) => ({...record, data: {...seed, journalEntries: [note("invitada")]}}));
  // Opening/cancelling login does not invoke import or consume anything.
  assert.equal((await readSpace("guest", seed)).claimedBy, undefined);
  const results = await Promise.allSettled([importGuest(a, seed, id), importGuest(b, seed, id)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const winner = results[0].status === "fulfilled" ? a : b;
  const before = await readSpace(winner, seed);
  const resumed = await importGuest(winner, seed, id);
  assert.equal(resumed.pending.length, before.pending.length);
  assert.equal((await readSpace("guest", seed)).data.journalEntries.length, 1);
});

test("una respuesta antigua no restaura caché ni elimina escrituras posteriores", () => {
  const seed = empty(), first = note("confirmada"), second = note("escrita durante petición");
  const pending = operationsBetween(seed, {...seed, journalEntries: [second]}, 5, id);
  const current = {...freshRecord("A", {...seed, journalEntries: [first, second]}), epoch: 0, revision: 5, pending};
  const stale = reconcileRecord(current, seed, {epoch: 0, revision: 4}, []);
  assert.equal(stale.data.journalEntries.length, 2);
  const fresh = reconcileRecord(current, {...seed, journalEntries: [first]}, {epoch: 0, revision: 5}, []);
  assert.equal(fresh.data.journalEntries.length, 2);
});

test("borrado remoto vence al cache de otro dispositivo desconectado", () => {
  const seed = empty(), deleted = note("borrada"), added = note("nueva sin conexión");
  const cached = {...seed, journalEntries: [deleted]};
  const operations = operationsBetween(cached, {...cached, journalEntries: [deleted, added]}, 0, id);
  assert.equal(operations.length, 1);
  assert.equal(operations[0].record.id, added.id);
  const result = reconcileRecord({...freshRecord("B", cached), epoch: 0, pending: operations}, seed, {epoch: 0, revision: 2}, []);
  assert.deepEqual(result.data.journalEntries.map((e) => e.id), [added.id]);
});

test("reset desde otro dispositivo conserva cambios antiguos como conflicto exportable", () => {
  const seed = empty();
  const pending = operationsBetween(seed, {...seed, journalEntries: [note("pendiente antigua")]}, 0, id);
  const result = reconcileRecord({...freshRecord("B", seed), epoch: 0, pending}, seed, {epoch: 1, revision: 4}, []);
  assert.equal(result.data.journalEntries.length, 0);
  assert.equal(result.pending.length, 0);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].reason, "epoch_mismatch");
});

test("eliminar nota de pausa elimina su contenido duplicado y preserva otras notas", () => {
  const seed = empty(), practiceId = id();
  const linked = {...note("pausa"), practiceSessionId: practiceId};
  const other = note("otra");
  const result = replayOperations({...seed, journalEntries: [linked, other]}, [{id: id(), type: "deleteJournal", record: {id: linked.id}}]);
  assert.deepEqual(result.journalEntries.map((e) => e.id), [other.id]);
});

test("retira origen invitado solo tras verificar resultado y conserva archivo en su cuenta", async () => {
  const seed = empty(), identity = id(), source = note("Origen para importar");
  await transactSpace("guest", seed, () => freshRecord("guest", {...seed, journalEntries: [source]}));
  await importGuest(identity, seed, id);
  await transactSpace("guest", seed, (record) => ({...record, draftsCopied: true}));
  assert.equal(await finalizeGuestImport(identity, seed),false);
  assert.equal((await readSpace("guest", seed)).data.journalEntries.length,1);
  await transactSpace(identity, seed, (record) => ({...record,pending: [],legacy: false,epoch: 0,
    data: {...record.data, journalEntries: record.data.journalEntries.map((entry) => ({...entry,createdAt: entry.createdAt.replace("Z","+00:00")}))}}));
  assert.equal(await finalizeGuestImport(identity, seed),true);
  const guest = await readSpace("guest", seed), account = await readSpace(identity, seed);
  assert.equal(guest.data.journalEntries.length,0);
  assert.equal(guest.claimedBy,undefined);
  assert.equal(account.guestImportSource?.[0].journalEntries[0].content,source.content);
  assert.equal(await finalizeGuestImport(identity, seed),false);
  assert.equal((await readSpace(identity, seed)).guestImportSource?.length,1);
});

test("no retira origen si servidor suprime una fila, cambia su contenido o quedan conflictos", async () => {
  const seed = empty(), identity = id(), source = note("No perder");
  await transactSpace("guest", seed, () => freshRecord("guest", {...seed,journalEntries: [source]}));
  await importGuest(identity, seed, id);
  await transactSpace("guest", seed, (record) => ({...record,draftsCopied: true}));
  await transactSpace(identity, seed, (record) => ({...record,pending: [],legacy: false,epoch: 0,data: seed}));
  assert.equal(await finalizeGuestImport(identity, seed),false);
  await transactSpace(identity, seed, (record) => ({...record,data: {...seed,journalEntries: [{...source,content: "Otra versión"}]}}));
  assert.equal(await finalizeGuestImport(identity, seed),false);
  await transactSpace(identity, seed, (record) => ({...record,data: {...seed,journalEntries: [source]},conflicts: [{operation: {id:id(),type:"putJournal",record: {...source}},reason:"record_conflict"}]}));
  assert.equal(await finalizeGuestImport(identity, seed),false);
  assert.equal((await readSpace("guest", seed)).data.journalEntries[0].content,source.content);
});

test("fallo al archivar invitada revierte también retiro de origen y permite reanudar", async () => {
  const seed = empty(), identity = id(), source = note("Importación interrumpida");
  await transactSpace("guest", seed, () => freshRecord("guest", {...seed,journalEntries: [source]}));
  await importGuest(identity, seed, id);
  await transactSpace(identity, seed, (record) => ({...record,pending: [],legacy: false,epoch: 0}));
  assert.equal(await finalizeGuestImport(identity, seed),false);
  await transactSpace("guest", seed, (record) => ({...record,draftsCopied: true}));
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function(value) {
    if (value.identity === identity && value.guestImportSource?.length) throw new DOMException("Quota", "QuotaExceededError");
    return original.call(this,value);
  };
  try { await assert.rejects(finalizeGuestImport(identity, seed)); }
  finally { IDBObjectStore.prototype.put = original; }
  assert.equal((await readSpace("guest", seed)).claimedBy,identity);
  assert.equal((await readSpace(identity, seed)).guestImportSource,undefined);
  assert.equal(await finalizeGuestImport(identity, seed),true);
});

test("pestaña invitada anterior conserva borrador en pantalla y no cambia origen reservado", async () => {
  const seed = empty(), identity = id(), source = note("Reserva");
  const original = {...seed,journalEntries: [source]};
  await transactSpace("guest", seed, () => freshRecord("guest",original));
  await importGuest(identity, seed, id);
  await assert.rejects(saveChange("guest",original,{...original,journalEntries: [source,note("Escrito mientras importa")]},id),/Conserva tu borrador/);
  assert.deepEqual((await readSpace("guest", seed)).data.journalEntries.map((entry) => entry.id),[source.id]);
});

test("importaciones posteriores agregan archivo sin reemplazar orígenes anteriores", async () => {
  const seed = empty(), identity = id();
  for (const title of ["Primer origen","Segundo origen"]) {
    await transactSpace("guest", seed, () => freshRecord("guest", {...seed,journalEntries: [note(title)]}));
    await importGuest(identity, seed, id);
    await transactSpace("guest", seed, (record) => ({...record,draftsCopied:true}));
    await transactSpace(identity, seed, (record) => ({...record,pending: [],legacy:false,epoch:0}));
    assert.equal(await finalizeGuestImport(identity, seed),true);
  }
  const account = await readSpace(identity, seed);
  assert.deepEqual(account.guestImportSource?.map((source) => source.journalEntries[0].title),["Primer origen","Segundo origen"]);
  assert.equal(account.data.journalEntries.length,2);
});

test("validación del resultado impide sobrescribir copia durable con datos inválidos", async () => {
  const seed = empty(), identity = id(), source = note("Copia válida");
  await transactSpace(identity, seed, () => freshRecord(identity,{...seed,journalEntries:[source]}));
  await assert.rejects(transactSpace(identity, seed,(record) => ({...record,data:{...record.data,journalEntries:[{...source,id:"ID inválido"}]}})), /necesita revisión/);
  assert.equal((await readSpace(identity, seed)).data.journalEntries[0].id,source.id);
});

test("importación conserva la versión de cuenta si una nota invitada tiene igual ID y otro contenido", async () => {
  const seed = empty(), identity = id(), source = note("Versión invitada");
  await transactSpace("guest", seed, () => freshRecord("guest",{...seed,journalEntries:[source]}));
  await transactSpace(identity, seed, () => freshRecord(identity,{...seed,journalEntries:[{...source,content:"Versión de cuenta"}]}));
  const imported = await importGuest(identity, seed, id);
  assert.equal(imported.data.journalEntries[0].content,"Versión de cuenta");
  assert.equal(imported.conflicts[0].reason,"record_conflict");
  assert.equal(imported.conflicts[0].operation.record.content,source.content);
  assert.equal((await readSpace("guest", seed)).data.journalEntries[0].content,source.content);
});

test("verificación admite progreso semántico previo y fotografía invitada conservada en diario", async () => {
  const seed = empty(), identity = id();
  const assessment = {id:id(),stage:"initial" as const,calmScore:4,selfKindnessScore:5,clarityScore:6,peaceScore:7,reflectionNote:"Reflexión invitada",createdAt:new Date().toISOString()};
  const progress = {id:id(),kind:"discovery" as const,itemIndex:0,completedAt:new Date().toISOString()};
  await transactSpace("guest", seed, () => freshRecord("guest",{...seed,assessments:[assessment],progress:[progress]}));
  await transactSpace(identity, seed, () => freshRecord(identity,{...seed,assessments:[{...assessment,id:id(),calmScore:8}],progress:[{...progress,id:id()}]}));
  const imported = await importGuest(identity, seed, id);
  assert.equal(imported.data.assessments[0].calmScore,8);
  assert.equal(imported.data.journalEntries[0].content,JSON.stringify(assessment));
  await transactSpace(identity, seed,(record) => ({...record,pending:[],legacy:false,epoch:0}));
  await transactSpace("guest", seed,(record) => ({...record,draftsCopied:true}));
  assert.equal(await finalizeGuestImport(identity, seed),true);
  assert.equal((await readSpace(identity, seed)).guestImportSource?.[0].assessments[0].reflectionNote,assessment.reflectionNote);
});
