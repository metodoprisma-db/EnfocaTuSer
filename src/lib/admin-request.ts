interface RequestStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AdminAccessChange {
  userId: string;
  plan: string | null;
  days: number | null;
  role: string | null;
}

export function adminRequestKey(actor: string, change: AdminAccessChange) {
  return `enfoca-admin-request:v1:${actor}:${JSON.stringify([change.userId, change.plan, change.days, change.role])}`;
}

export function pendingAdminRequest(storage: RequestStorage, key: string, makeId: () => string) {
  const existing = storage.getItem(key);
  if (existing) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) {
      throw new Error("ADMIN_REQUEST_STORAGE_INVALID");
    }
    return existing;
  }
  const id = makeId();
  storage.setItem(key, id);
  return id;
}

export function completeAdminRequest(storage: RequestStorage, key: string, id: string) {
  if (storage.getItem(key) === id) storage.removeItem(key);
}
