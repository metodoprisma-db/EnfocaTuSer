import assert from "node:assert/strict";
import test from "node:test";

import {
  conserveDraft,
  copyGuestDraftsToAccount,
  copyGuestDraftsToAccountLocked,
  listScopedDrafts,
  readDeviceDraft,
  retireGuestDraftsLocked,
  writeDeviceDraft,
  type DraftLock,
  type DraftStorage,
} from "../src/lib/draft-io.ts";

function memoryStorage(): DraftStorage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index) => Array.from(values.keys())[index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

test("el almacenamiento bloqueado no rompe la lectura ni confirma el guardado", () => {
  const storage = memoryStorage();
  storage.getItem = () => { throw new Error("SecurityError"); };
  assert.deepEqual(readDeviceDraft(storage, "draft"), { ok: false, raw: null });
  assert.equal(writeDeviceDraft(storage, "draft", "nota", null).ok, false);
  assert.equal(readDeviceDraft(null, "draft").ok, false);
});

test("un borrador previo se conserva cuando la cuota se agota", () => {
  const storage = memoryStorage();
  storage.setItem("draft", "versión previa");
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  assert.equal(writeDeviceDraft(storage, "draft", "texto nuevo", "versión previa").ok, false);
  assert.equal(storage.getItem("draft"), "versión previa");
});

test("dos pestañas conservan ambas versiones sin sustituir la que ya cambió", () => {
  const storage = memoryStorage();
  const key = "enfoca-tu-ser:lesson-draft:guest:discovery:0";
  storage.setItem(key, "original");
  const first = writeDeviceDraft(storage, key, "pestaña A", "original");
  const second = writeDeviceDraft(storage, key, "pestaña B", "original");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.conflict, true);
  assert.notEqual(second.key, key);
  assert.equal(storage.getItem(key), "pestaña A");
  assert.equal(storage.getItem(second.key), "pestaña B");
  assert.equal(Object.keys(listScopedDrafts(storage, "guest")).length, 2);
});

test("guardar una versión no retira un borrador cambiado por otra pestaña", () => {
  const storage = memoryStorage();
  storage.setItem("draft", "otra pestaña");
  const result = writeDeviceDraft(storage, "draft", null, "versión guardada");
  assert.equal(result.conflict, true);
  assert.equal(storage.getItem("draft"), "otra pestaña");
});

test("un guardado fallido o rechazado nunca ejecuta el retiro del borrador", async () => {
  let removals = 0;
  const clear = () => { removals += 1; return true; };
  assert.deepEqual(await conserveDraft(async () => false, clear), { saved: false, draftRemoved: false });
  assert.deepEqual(await conserveDraft(async () => { throw new Error("sin conexión"); }, clear), { saved: false, draftRemoved: false });
  assert.equal(removals, 0);
});

test("solo un guardado durable permite retirar el borrador y distingue un fallo de retiro", async () => {
  assert.deepEqual(await conserveDraft(async () => true, () => true), { saved: true, draftRemoved: true });
  assert.deepEqual(await conserveDraft(async () => true, () => false), { saved: true, draftRemoved: false });
  assert.deepEqual(await conserveDraft(async () => true, () => { throw new Error("storage bloqueado"); }), { saved: true, draftRemoved: false });
});

test("la exportación distingue identidades completas e incluye todos los tipos y conflictos", () => {
  const storage = memoryStorage();
  for (const key of ["journal-draft:a", "lesson-draft:a:discovery:0", "practice-draft:a", "assessment-draft:a:initial", "journal-draft:a:conflict:uuid", "journal-draft:ab", "journal-draft:guest"]) {
    storage.setItem(`enfoca-tu-ser:${key}`, key);
  }
  const drafts = listScopedDrafts(storage, "a");
  assert.equal(Object.keys(drafts).length, 5);
  assert.equal("enfoca-tu-ser:journal-draft:ab" in drafts, false);
});

test("la importación de borradores es reanudable y conserva invitada y cuenta", () => {
  const storage = memoryStorage();
  const guest = "enfoca-tu-ser:journal-draft:guest";
  const account = "enfoca-tu-ser:journal-draft:account-a";
  storage.setItem(guest, "borrador invitada");
  storage.setItem(account, "borrador de la cuenta");
  assert.equal(copyGuestDraftsToAccount(storage, "account-a"), 1);
  assert.equal(copyGuestDraftsToAccount(storage, "account-a"), 1);
  assert.equal(storage.getItem(guest), "borrador invitada");
  assert.equal(storage.getItem(account), "borrador de la cuenta");
  assert.equal(storage.getItem(`${account}:guest-import`), "borrador invitada");
  assert.equal(Object.keys(listScopedDrafts(storage, "account-a")).length, 2);
});

test("la copia del invitado espera el bloqueo del editor y conserva su cambio concurrente", async () => {
  const storage = memoryStorage();
  storage.setItem("enfoca-tu-ser:journal-draft:guest", "invitada");
  const account = "enfoca-tu-ser:journal-draft:account-a";
  const locks: string[] = [];
  await copyGuestDraftsToAccountLocked(storage, "account-a", async (name, task) => {
    locks.push(name);
    // The active account editor finishes its change before releasing the lock.
    storage.setItem(account, "texto de la cuenta mientras esperaba");
    await task();
  });
  assert.ok(locks.includes(`enfoca-draft:${account}`));
  assert.ok(locks.includes("enfoca-draft:enfoca-tu-ser:journal-draft:guest"));
  assert.deepEqual(locks, [...locks].sort());
  assert.equal(storage.getItem(account), "texto de la cuenta mientras esperaba");
  assert.equal(storage.getItem(`${account}:guest-import`), "invitada");
  assert.equal(storage.getItem("enfoca-tu-ser:journal-draft:guest"), "invitada");
});

test("retira solo el origen cuya copia se verificó y conserva cambios posteriores", async () => {
  const storage = memoryStorage();
  const withLock: DraftLock = async (_name, task) => { await task(); };
  const journal = "enfoca-tu-ser:journal-draft:guest";
  const lesson = "enfoca-tu-ser:lesson-draft:guest:discovery:0:conflict:uuid";
  storage.setItem(journal, "original");
  storage.setItem(lesson, "otra versión");
  await copyGuestDraftsToAccountLocked(storage, "account-a", withLock);
  storage.setItem(journal, "nuevo después de copiar");
  assert.deepEqual(await retireGuestDraftsLocked(storage, "account-a", withLock), { removed: 1, remaining: 1 });
  assert.equal(storage.getItem(journal), "nuevo después de copiar");
  assert.equal(storage.getItem(lesson), null);
  assert.equal(storage.getItem("enfoca-tu-ser:journal-draft:account-a"), "original");
  assert.equal(storage.getItem("enfoca-tu-ser:lesson-draft:account-a:discovery:0:conflict:uuid"), "otra versión");
});

test("un fallo a mitad de la copia conserva todos los orígenes y reanuda sin duplicarlos", async () => {
  const storage = memoryStorage();
  const withLock: DraftLock = async (_name, task) => { await task(); };
  const journal = "enfoca-tu-ser:journal-draft:guest";
  const lesson = "enfoca-tu-ser:lesson-draft:guest:discovery:0";
  storage.setItem(journal, "nota invitada");
  storage.setItem(lesson, "reflexión invitada");
  const setItem = storage.setItem;
  storage.setItem = (key, value) => {
    if (key.includes("lesson-draft:account-a")) throw new Error("Cuota sintética");
    setItem(key, value);
  };
  await assert.rejects(copyGuestDraftsToAccountLocked(storage, "account-a", withLock), /Cuota sintética/);
  assert.equal(storage.getItem(journal), "nota invitada");
  assert.equal(storage.getItem(lesson), "reflexión invitada");
  storage.setItem = setItem;
  assert.equal(await copyGuestDraftsToAccountLocked(storage, "account-a", withLock), 2);
  assert.equal(Object.keys(listScopedDrafts(storage, "account-a")).length, 2);
});

test("editor e importaciones concurrentes comparten los mismos bloqueos sin perder versiones", async () => {
  const storage = memoryStorage();
  const queues = new Map<string, Promise<void>>();
  const withLock: DraftLock = async (name, task) => {
    const prior = queues.get(name) ?? Promise.resolve();
    let release!: () => void;
    queues.set(name, new Promise<void>((resolve) => { release = resolve; }));
    await prior;
    try { await task(); } finally { release(); }
  };
  const journal = "enfoca-tu-ser:journal-draft:guest";
  const destination = "enfoca-tu-ser:journal-draft:account-a";
  storage.setItem(journal, "borrador invitado");
  let editorEntered!: () => void;
  const entered = new Promise<void>((resolve) => { editorEntered = resolve; });
  let finishEditor!: () => void;
  const finish = new Promise<void>((resolve) => { finishEditor = resolve; });
  const editor = withLock(`enfoca-draft:${destination}`, async () => {
    editorEntered();
    await finish;
    storage.setItem(destination, "edición concurrente de cuenta");
  });
  await entered;
  const firstImport = copyGuestDraftsToAccountLocked(storage, "account-a", withLock);
  const secondImport = copyGuestDraftsToAccountLocked(storage, "account-a", withLock);
  finishEditor();
  await Promise.all([editor, firstImport, secondImport]);
  assert.equal(storage.getItem(destination), "edición concurrente de cuenta");
  assert.equal(storage.getItem(`${destination}:guest-import`), "borrador invitado");
  assert.equal(Object.keys(listScopedDrafts(storage, "account-a")).length, 2);
  assert.equal(storage.getItem(journal), "borrador invitado");
});
