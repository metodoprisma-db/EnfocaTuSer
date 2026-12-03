import type { SyncOperation } from "./sync-protocol.ts";

export function selectOperationBatch(pending: SyncOperation[], maximumBytes = 900_000): SyncOperation[] {
  const batch: SyncOperation[] = [];
  const encoder = new TextEncoder();
  let bytes = 2;
  for (const operation of pending) {
    const barrier = operation.type === "clearContent" || operation.type === "resetProgress";
    if (barrier) return batch.length ? batch : [operation];
    const size = encoder.encode(JSON.stringify(operation)).length + 1;
    if (bytes + size > maximumBytes) {
      if (!batch.length) throw new Error("Un cambio supera el tamaño permitido. Su copia sigue conservada en este dispositivo.");
      break;
    }
    if (batch.length === 100) break;
    batch.push(operation);
    bytes += size;
  }
  return batch;
}
