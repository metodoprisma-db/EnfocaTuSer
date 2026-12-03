export interface DraftStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function browserDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readDeviceDraft(storage: DraftStorage | null, key: string) {
  try {
    if (!storage) return { ok: false as const, raw: null };
    return { ok: true as const, raw: storage.getItem(key) };
  } catch {
    return { ok: false as const, raw: null };
  }
}

function conflictKey(key: string) {
  return `${key}:conflict:${crypto.randomUUID()}`;
}

/** A stale tab writes its own copy instead of replacing the other tab's draft. */
export function writeDeviceDraft(
  storage: DraftStorage | null,
  key: string,
  raw: string | null,
  expected: string | null,
) {
  try {
    if (!storage) return { ok: false as const, key, conflict: false };
    const current = storage.getItem(key);
    if (current !== expected && current !== raw) {
      if (raw === null) return { ok: true as const, key, conflict: true };
      const destination = conflictKey(key);
      storage.setItem(destination, raw);
      return { ok: true as const, key: destination, conflict: true };
    }
    if (raw === null) storage.removeItem(key);
    else storage.setItem(key, raw);
    return { ok: true as const, key, conflict: false };
  } catch {
    return { ok: false as const, key, conflict: false };
  }
}

export function listScopedDrafts(storage: DraftStorage, identity: string) {
  const drafts: Record<string, string> = {};
  // Identity is a complete segment: account A cannot match account AB.
  const segments = ["journal-draft", "lesson-draft", "practice-draft", "assessment-draft"];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key || !segments.some((segment) => {
      const prefix = `enfoca-tu-ser:${segment}:${identity}`;
      return key === prefix || key.startsWith(`${prefix}:`);
    })) continue;
    const raw = storage.getItem(key);
    if (raw !== null) drafts[key] = raw;
  }
  return drafts;
}

function copyDraft(storage: DraftStorage, destination: string, raw: string) {
  const current = storage.getItem(destination);
  if (current === raw) return;
  if (current === null) storage.setItem(destination, raw);
  else {
    // Stable source-derived key makes a retry resume the same copy.
    const imported = `${destination}:guest-import`;
    if (storage.getItem(imported) !== raw) {
      if (storage.getItem(imported) !== null) {
        throw new Error("Hay una versión importada distinta; conserva ambas antes de continuar.");
      }
      storage.setItem(imported, raw);
    }
  }
}

/** Pure adapter for migration/testing; browser callers use the locked variant. */
export function copyGuestDraftsToAccount(storage: DraftStorage, userId: string) {
  const drafts = listScopedDrafts(storage, "guest");
  for (const [key, raw] of Object.entries(drafts)) copyDraft(storage, key.replace(":guest", `:${userId}`), raw);
  return Object.keys(drafts).length;
}

export type DraftLock = (name: string, task: () => void | Promise<void>) => Promise<void>;
const browserDraftLock: DraftLock = async (name, task) => {
  if (!navigator.locks) throw new Error("Este navegador no permite coordinar la importación de borradores entre pestañas.");
  await navigator.locks.request(name, task);
};

function draftBaseKey(key: string) {
  const segments = key.split(":");
  const count = segments[1] === "lesson-draft" ? 5 : segments[1] === "assessment-draft" ? 4 : 3;
  return segments.slice(0, count).join(":");
}

function identityDraftSlots(identity: string) {
  const prefix = "enfoca-tu-ser:";
  return [
    `${prefix}journal-draft:${identity}`,
    `${prefix}practice-draft:${identity}`,
    ...["initial", "final"].map((stage) => `${prefix}assessment-draft:${identity}:${stage}`),
    ...Array.from({ length: 15 }, (_, index) => `${prefix}lesson-draft:${identity}:discovery:${index}`),
    ...Array.from({ length: 12 }, (_, index) => `${prefix}lesson-draft:${identity}:extra:${index}`),
  ];
}

async function withImportDraftLocks<T>(storage: DraftStorage, userId: string, task: () => T, withLock: DraftLock): Promise<T> {
  const observed = Object.keys(listScopedDrafts(storage, "guest"));
  const names = Array.from(new Set([
    ...identityDraftSlots("guest"), ...identityDraftSlots(userId),
    ...observed.flatMap((key) => [draftBaseKey(key), draftBaseKey(key.replace(":guest", `:${userId}`))]),
  ].map((key) => `enfoca-draft:${key}`))).sort();
  let result: T;
  const acquire = async (index: number): Promise<void> => {
    if (index === names.length) { result = task(); return; }
    await withLock(names[index], () => acquire(index + 1));
  };
  await acquire(0);
  return result!;
}

/** Re-reads inside sorted source/destination locks; partial copies can safely retry. */
export async function copyGuestDraftsLocked(storage: DraftStorage, userId: string, withLock: DraftLock = browserDraftLock) {
  return withImportDraftLocks(storage, userId, () => copyGuestDraftsToAccount(storage, userId), withLock);
}

/** Called only after import verification: changed or unmatched sources stay intact. */
export async function retireGuestDraftsLocked(storage: DraftStorage, userId: string, withLock: DraftLock = browserDraftLock) {
  return withImportDraftLocks(storage, userId, () => {
    let removed = 0;
    for (const [key, raw] of Object.entries(listScopedDrafts(storage, "guest"))) {
      const destination = key.replace(":guest", `:${userId}`);
      if (storage.getItem(destination) !== raw && storage.getItem(`${destination}:guest-import`) !== raw) continue;
      storage.removeItem(key);
      removed += 1;
    }
    return { removed, remaining: Object.keys(listScopedDrafts(storage, "guest")).length };
  }, withLock);
}

export const copyGuestDraftsToAccountLocked = copyGuestDraftsLocked;

export async function conserveDraft(
  save: () => Promise<boolean>,
  clear: () => boolean | Promise<boolean>,
) {
  try {
    if (!(await save())) return { saved: false, draftRemoved: false };
  } catch {
    return { saved: false, draftRemoved: false };
  }
  try {
    return { saved: true, draftRemoved: await clear() };
  } catch {
    return { saved: true, draftRemoved: false };
  }
}

export function downloadDraft(raw: string, filename = "mi-borrador-enfoca-tu-ser.txt") {
  const url = URL.createObjectURL(new Blob([raw], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
