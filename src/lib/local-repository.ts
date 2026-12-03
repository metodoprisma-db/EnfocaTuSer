import { freshRecord, operationsBetween, replayOperations, type LocalRecord, type SyncOperation } from "./sync-protocol.ts";
import type { AppData, JournalEntry, PracticeSession, UserAssessment } from "../types/app.ts";
import { isUuid, validateAppData } from "./data-validation.ts";
import { assessmentArchiveParts } from "./assessment-archive.ts";

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const operationTypes = new Set(["putJournal", "putPractice", "putProgress", "putAssessment", "deleteJournal", "deleteProgress", "clearContent", "resetProgress", "profile"]);
function isOperation(value: unknown): value is SyncOperation {
  return object(value) && isUuid(value.id) && typeof value.type === "string" && operationTypes.has(value.type)
    && object(value.record) && (value.expectedRevision === undefined || Number.isSafeInteger(value.expectedRevision) && Number(value.expectedRevision) >= 0);
}
function checked(record: unknown, seed: AppData, identity?: string): LocalRecord {
  if (!object(record) || typeof record.identity !== "string" || identity !== undefined && record.identity !== identity
    || !Number.isSafeInteger(record.revision) || Number(record.revision) < 0
    || record.epoch !== null && (!Number.isSafeInteger(record.epoch) || Number(record.epoch) < 0)
    || !Array.isArray(record.pending) || !record.pending.every(isOperation)
    || !Array.isArray(record.conflicts) || !record.conflicts.every((item) => object(item) && isOperation(item.operation) && typeof item.reason === "string")
    || typeof record.legacy !== "boolean" || record.claimedBy !== undefined && typeof record.claimedBy !== "string"
    || record.draftsCopied !== undefined && typeof record.draftsCopied !== "boolean"
    || record.guestImportSource !== undefined && !Array.isArray(record.guestImportSource)
    || record.legacyClaims !== undefined && !Array.isArray(record.legacyClaims)) {
    throw new Error("La copia local necesita revisión. No se ha reemplazado ni eliminado.");
  }
  const validation = validateAppData(record.data, seed, {source: "stored"});
  if (!validation.ok) throw new Error("La copia local necesita revisión. No se ha reemplazado ni eliminado.");
  if (record.identity !== "guest" && validation.data.syncedUserIds.some((owner) => owner !== record.identity)) {
    throw new Error("La copia contiene otra identidad. Conservamos el original sin mezclar cuentas.");
  }
  if (record.recovery !== null && !validateAppData(record.recovery, seed, {source: "stored"}).ok) {
    throw new Error("La copia de recuperación necesita revisión. Se conserva el original.");
  }
  if (Array.isArray(record.guestImportSource) && record.guestImportSource.some((source) => !validateAppData(source, seed, {source: "stored"}).ok)) {
    throw new Error("El origen de una importación necesita revisión. Se conserva el original.");
  }
  if (Array.isArray(record.legacyClaims) && record.legacyClaims.some((source) => !validateAppData(source, seed, {source: "stored"}).ok)) {
    throw new Error("La importación anterior necesita revisión. Se conserva el original.");
  }
  return {...record as unknown as LocalRecord, data: validation.data};
}

const DB_NAME = "enfoca-tu-ser:beta-v1";
let connection: Promise<IDBDatabase> | null = null;
function database() {
  if (!connection) connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("spaces", {keyPath: "identity"});
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); connection = null; };
      resolve(request.result);
    };
    request.onerror = () => { connection = null; reject(request.error); };
    request.onblocked = () => { connection = null; reject(new Error("Cierra otras pestañas para actualizar el almacenamiento.")); };
  });
  return connection;
}

export async function transactSpace(identity: string, seed: AppData, update: (record: LocalRecord) => LocalRecord): Promise<LocalRecord> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("spaces", "readwrite", {durability: "strict"});
    const store = tx.objectStore("spaces");
    let result: LocalRecord;
    const get = store.get(identity);
    get.onsuccess = () => {
      try {
        result = checked(update(checked(get.result ?? freshRecord(identity, seed), seed, identity)), seed, identity);
        store.put(result);
      } catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => { broadcast(identity); resolve(result); };
    tx.onerror = () => reject(tx.error ?? new Error("No pudimos guardar en este navegador."));
    tx.onabort = () => reject(tx.error ?? new Error("El guardado se interrumpió."));
  });
}

export async function readSpace(identity: string, seed: AppData): Promise<LocalRecord> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("spaces", "readonly");
    const get = tx.objectStore("spaces").get(identity);
    get.onsuccess = () => {
      try { resolve(checked(get.result ?? freshRecord(identity, seed), seed, identity)); }
      catch (error) { reject(error); }
    };
    get.onerror = () => reject(get.error);
  });
}

export async function removeSpace(identity: string) {
  const db = await database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction("spaces", "readwrite", {durability: "strict"});
    const store = tx.objectStore("spaces");
    store.delete(identity);
    if (identity !== "guest") {
      const guest = store.get("guest");
      guest.onsuccess = () => { if ((guest.result as LocalRecord | undefined)?.claimedBy === identity) store.delete("guest"); };
    }
    tx.oncomplete = () => { broadcast(identity); resolve(); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function saveChange(identity: string, before: AppData, after: AppData, id: () => string, special?: SyncOperation["type"]) {
  return transactSpace(identity, before, (current) => {
    if (identity === "guest" && current.claimedBy) {
      throw new Error("Este recorrido se está incorporando a una cuenta. Conserva tu borrador y vuelve a intentarlo cuando termine la importación.");
    }
    const operations = special
      ? [{id: id(), type: special, record: {}} satisfies SyncOperation]
      : operationsBetween(before, after, current.revision, id);
    const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const conflicts = [...current.conflicts];
    const accepted = operations.filter((operation) => {
      let conflict = false;
      if (operation.type === "putAssessment") {
        const previous = before.assessments.find((item) => item.stage === operation.record.stage);
        const latest = current.data.assessments.find((item) => item.stage === operation.record.stage);
        conflict = !equal(previous, latest) && !equal(latest, operation.record);
      } else if (operation.type === "profile") {
        conflict = Object.entries(operation.record).some(([key, proposed]) => {
          const previous = key === "lastCompassEmotion" || key === "giftUnlockedAt" ? before[key] : before.profile[key as keyof AppData["profile"]];
          const latest = key === "lastCompassEmotion" || key === "giftUnlockedAt" ? current.data[key] : current.data.profile[key as keyof AppData["profile"]];
          return !equal(previous, latest) && !equal(latest, proposed);
        });
      }
      if (conflict) conflicts.push({operation, reason: "revision_conflict"});
      return !conflict;
    });
    const data = replayOperations(current.data, accepted);
    // Local display state is kept separate from the server operation protocol.
    if (special !== "clearContent") data.sync = after.sync;
    return { ...current, data, conflicts, pending: identity === "guest" ? [] : [...current.pending, ...accepted] };
  });
}

export async function importGuest(identity: string, empty: AppData, id: () => string): Promise<LocalRecord> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("spaces", "readwrite", {durability: "strict"});
    const store = tx.objectStore("spaces");
    const guestRequest = store.get("guest");
    const accountRequest = store.get(identity);
    let result: LocalRecord;
    accountRequest.onsuccess = () => {
      try {
        const guest = guestRequest.result === undefined ? undefined : checked(guestRequest.result, empty, "guest");
        if (!guest || (guest.claimedBy && guest.claimedBy !== identity)) throw new Error("Este recorrido ya fue reservado por otra cuenta.");
        const account = checked(accountRequest.result ?? freshRecord(identity, empty), empty, identity);
        if (guest.claimedBy === identity) { result = account; return; }
        const candidate = { ...guest.data, sync: { ...guest.data.sync, profilePatch: {} } };
        const operations = operationsBetween(empty, candidate, account.revision, id);
        // Keep account evaluations, preserve any guest evaluation as a journal note.
        const safeOperations = operations.filter((op) => {
          // Account preferences and access remain those of the account.
          if (op.type === "profile") return false;
          if (op.type !== "putAssessment") return true;
          return !account.data.assessments.some((a) => a.stage === op.record.stage);
        });
        for (const assessment of guest.data.assessments) {
          if (!account.data.assessments.some((a) => a.stage === assessment.stage)) continue;
          for (const part of assessmentArchiveParts(assessment, "Fotografía del recorrido invitado")) safeOperations.push({id: id(), type: "putJournal", record: {id: id(), entryType: "free", itemIndex: null, practiceSessionId: null, ...part, createdAt: new Date().toISOString()}});
        }
        const conflicts = [...account.conflicts];
        const conflictingPractices = new Set<string>();
        const accepted = safeOperations.filter((operation) => {
          if (operation.type !== "putJournal" && operation.type !== "putPractice") return true;
          if (operation.type === "putJournal" && typeof operation.record.practiceSessionId === "string" && conflictingPractices.has(operation.record.practiceSessionId)) {
            conflicts.push({operation, reason: "record_conflict"});
            return false;
          }
          const existing = operation.type === "putJournal"
            ? account.data.journalEntries.find((entry) => entry.id === operation.record.id)
            : account.data.practiceSessions.find((entry) => entry.id === operation.record.id);
          if (!existing) return true;
          const preserved = operation.type === "putJournal"
            ? sameJournal(existing as JournalEntry, operation.record as unknown as JournalEntry)
            : samePractice(existing as PracticeSession, operation.record as unknown as PracticeSession);
          if (!preserved) {
            conflicts.push({operation, reason: "record_conflict"});
            if (operation.type === "putPractice") conflictingPractices.add(String(operation.record.id));
          }
          return false;
        });
        result = checked({ ...account, data: replayOperations(account.data, accepted), pending: [...account.pending, ...accepted], conflicts }, empty, identity);
        store.put(result);
        // The source is retained, including after successful upload. Reservation is atomic.
        store.put({...guest, claimedBy: identity});
      } catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => { broadcast(identity); resolve(result); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("No se pudo incorporar el recorrido."));
  });
}

const sameTimestamp = (left: string, right: string) => Date.parse(left) === Date.parse(right);
function sameJournal(left: JournalEntry, right: JournalEntry) {
  return left.id === right.id && left.entryType === right.entryType && left.itemIndex === right.itemIndex
    && left.title === right.title && left.content === right.content && left.practiceSessionId === right.practiceSessionId
    && sameTimestamp(left.createdAt, right.createdAt);
}
function samePractice(left: PracticeSession, right: PracticeSession) {
  return left.id === right.id && left.feeling === right.feeling && left.situation === right.situation
    && left.bodyPlace === right.bodyPlace && JSON.stringify(left.thoughtsReleased) === JSON.stringify(right.thoughtsReleased)
    && left.intensityBefore === right.intensityBefore && left.intensityAfter === right.intensityAfter
    && left.releaseNote === right.releaseNote && sameTimestamp(left.createdAt, right.createdAt);
}
function sameAssessment(left: UserAssessment, right: UserAssessment) {
  return left.stage === right.stage && left.calmScore === right.calmScore && left.selfKindnessScore === right.selfKindnessScore
    && left.clarityScore === right.clarityScore && left.peaceScore === right.peaceScore
    && left.reflectionNote === right.reflectionNote && sameTimestamp(left.createdAt, right.createdAt);
}

/** Retire the guest namespace only after the server result and draft copies are durable. */
export async function finalizeGuestImport(identity: string, empty: AppData): Promise<boolean> {
  if (identity === "guest") return false;
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("spaces", "readwrite", {durability: "strict"});
    const store = tx.objectStore("spaces");
    const guestRequest = store.get("guest");
    const accountRequest = store.get(identity);
    let retired = false;
    accountRequest.onsuccess = () => {
      try {
        if (guestRequest.result === undefined || accountRequest.result === undefined) return;
        const guest = checked(guestRequest.result, empty, "guest");
        const account = checked(accountRequest.result, empty, identity);
        if (guest.claimedBy !== identity || guest.draftsCopied !== true || account.pending.length || account.conflicts.length
          || account.legacy || account.epoch === null) return;
        const source = guest.data;
        const preserved = source.journalEntries.every((entry) => account.data.journalEntries.some((saved) => sameJournal(entry, saved)))
          && source.practiceSessions.every((entry) => account.data.practiceSessions.some((saved) => samePractice(entry, saved)))
          && source.progress.every((entry) => account.data.progress.some((saved) => entry.kind === saved.kind && entry.itemIndex === saved.itemIndex))
          && source.assessments.every((entry) => account.data.assessments.some((saved) => sameAssessment(saved, entry))
            || assessmentArchiveParts(entry, "Fotografía del recorrido invitado").every((part) => account.data.journalEntries.some((saved) => saved.title === part.title && saved.content === part.content)));
        if (!preserved) return;
        store.put(checked({...account, guestImportSource: [...(account.guestImportSource ?? []), structuredClone(source)]}, empty, identity));
        store.put(freshRecord("guest", empty));
        retired = true;
      } catch (error) { tx.abort(); reject(error); }
    };
    tx.oncomplete = () => { if (retired) { broadcast(identity); broadcast("guest"); } resolve(retired); };
    tx.onerror = () => reject(tx.error ?? new Error("No pudimos completar la importación."));
    tx.onabort = () => reject(tx.error ?? new Error("La importación se interrumpió. Se conserva el origen."));
  });
}

function broadcast(identity: string) {
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(DB_NAME);
    channel.postMessage(identity);
    channel.close();
  }
}
export function watchSpaces(callback: (identity: string) => void) {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(DB_NAME);
  channel.onmessage = (event: MessageEvent<unknown>) => { if (typeof event.data === "string") callback(event.data); };
  return () => channel.close();
}

// Network writers are serialized across tabs. Without Web Locks, fail closed.
export async function withSyncLock<T>(identity: string, task: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error("Este navegador no permite coordinar la sincronización entre pestañas.");
  return navigator.locks.request(`enfoca-sync:${identity}`, task);
}
