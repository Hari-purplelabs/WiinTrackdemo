/**
 * Offline Factory-Floor Photo Upload Queue.
 *
 * When a merchandiser is inside a Tiruppur dyeing/knitting unit with weak 4G,
 * failed checkpoint photo uploads are stored safely in localStorage and auto-retried
 * the moment connectivity returns.
 */

export interface QueuedPhotoUpload {
  id: string;
  checkpointId: number;
  styleName: string;
  stageLabel: string;
  filename: string;
  mimeType: string;
  dataUrl: string;
  photoType: string;
  caption: string;
  courierAwb: string;
  uploadedById: number;
  markStatus: string;
  queuedAt: string;
}

const KEY = "wintrack_offline_photo_queue_v1";

export function getOfflineQueue(): QueuedPhotoUpload[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
}

export function saveOfflineQueue(items: QueuedPhotoUpload[]): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(items));
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function dataUrlToFile(dataUrl: string, filename: string, mimeType: string): File {
  const parts = dataUrl.split(",");
  const bstr = atob(parts[1] || "");
  let n = bstr.length;
  const u8 = new Uint8Array(n);
  while (n--) {
    u8[n] = bstr.charCodeAt(n);
  }
  return new File([u8], filename, { type: mimeType || "image/jpeg" });
}

export async function enqueueOfflinePhoto(
  file: File,
  meta: Omit<QueuedPhotoUpload, "id" | "filename" | "mimeType" | "dataUrl" | "queuedAt">
): Promise<QueuedPhotoUpload> {
  const dataUrl = await fileToDataUrl(file);
  const item: QueuedPhotoUpload = {
    ...meta,
    id: `oq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    filename: file.name || "proof.jpg",
    mimeType: file.type || "image/jpeg",
    dataUrl,
    queuedAt: new Date().toISOString(),
  };
  const next = [...getOfflineQueue(), item];
  saveOfflineQueue(next);
  return item;
}

export function removeQueuedItem(id: string): void {
  saveOfflineQueue(getOfflineQueue().filter((x) => x.id !== id));
}
