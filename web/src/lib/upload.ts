/**
 * Caricamento riprendibile di un file grande su R2, a parti, dal browser.
 *
 * - Ogni parte (16 MiB o più) va direttamente su R2 con un URL firmato dal server.
 * - 4 parti alla volta; ogni parte riprova da sola fino a 6 volte (e aspetta se la rete cade).
 * - Riprendere: lo stato (chiave, id del caricamento) resta nel browser. Se la pagina si chiude, riaprendo e
 *   riselezionando lo stesso file si chiede a R2 quali parti ci sono già e si caricano solo le altre.
 */

export type UploadProgress = { loaded: number; total: number; resumed: boolean };

type Saved = { key: string; uploadId: string; partSize: number; savedAt: number };
type DonePart = { PartNumber: number; ETag: string };

const CONCURRENCY = 4;
const MAX_TRIES = 6;
const SIGN_BATCH = 20;
const SAVE_PREFIX = "reel-upload:";
const SAVE_MAX_AGE_MS = 6 * 24 * 3600 * 1000; // R2 butta i caricamenti incompleti dopo 7 giorni

export class UploadError extends Error {}

async function api<T>(body: object, signal?: AbortSignal): Promise<T> {
  const res = await fetch("/api/upload", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new UploadError(data?.error ?? `Errore ${res.status}`);
    (err as UploadError & { status?: number }).status = res.status;
    throw err;
  }
  return data as T;
}

function fingerprint(file: File): string {
  return `${SAVE_PREFIX}${file.name}|${file.size}|${file.lastModified}`;
}

function loadSaved(file: File): Saved | null {
  try {
    const raw = localStorage.getItem(fingerprint(file));
    if (!raw) return null;
    const saved = JSON.parse(raw) as Saved;
    if (Date.now() - saved.savedAt > SAVE_MAX_AGE_MS) return null;
    return saved;
  } catch {
    return null;
  }
}

/** C'è un caricamento interrotto di questo file da riprendere? */
export function hasResumable(file: File): boolean {
  return loadSaved(file) !== null;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Annullato", "AbortError"));
    });
  });
}

function waitOnline(signal?: AbortSignal) {
  if (typeof navigator === "undefined" || navigator.onLine) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const on = () => {
      window.removeEventListener("online", on);
      resolve();
    };
    window.addEventListener("online", on);
    signal?.addEventListener("abort", () => {
      window.removeEventListener("online", on);
      reject(new DOMException("Annullato", "AbortError"));
    });
  });
}

/** PUT di una parte con avanzamento (fetch non dà l'avanzamento dell'invio, XMLHttpRequest sì). */
function putPart(url: string, blob: Blob, onLoaded: (n: number) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => onLoaded(e.loaded);
    xhr.onload = () => {
      const etag = xhr.getResponseHeader("ETag");
      if (xhr.status >= 200 && xhr.status < 300 && etag) resolve(etag);
      else if (xhr.status >= 200 && xhr.status < 300)
        reject(
          new UploadError("R2 non restituisce l'ETag: controllare la regola CORS del bucket (ExposeHeaders: ETag)"),
        );
      else reject(Object.assign(new UploadError(`R2 ha risposto ${xhr.status}`), { status: xhr.status }));
    };
    xhr.onerror = () => reject(new UploadError("Rete non raggiungibile"));
    xhr.ontimeout = () => reject(new UploadError("Tempo scaduto"));
    signal?.addEventListener("abort", () => {
      xhr.abort();
      reject(new DOMException("Annullato", "AbortError"));
    });
    xhr.send(blob);
  });
}

export async function uploadFile(
  file: File,
  opts: { onProgress?: (p: UploadProgress) => void; signal?: AbortSignal } = {},
): Promise<{ key: string }> {
  const { onProgress, signal } = opts;
  const saveKey = fingerprint(file);

  // 1. Riprendere o iniziare
  let state = loadSaved(file);
  const done = new Map<number, DonePart>();
  let resumed = false;
  if (state) {
    try {
      const { parts } = await api<{ parts: { PartNumber: number; ETag: string; Size: number }[] }>(
        { action: "list", key: state.key, uploadId: state.uploadId },
        signal,
      );
      for (const p of parts) {
        const expected = Math.min(state.partSize, file.size - (p.PartNumber - 1) * state.partSize);
        if (p.Size === expected) done.set(p.PartNumber, { PartNumber: p.PartNumber, ETag: p.ETag });
      }
      resumed = true;
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err;
      state = null; // caricamento scaduto su R2: si riparte
    }
  }
  if (!state) {
    const out = await api<{ key: string; uploadId: string; partSize: number }>(
      { action: "start", name: file.name, size: file.size, type: file.type },
      signal,
    );
    state = { ...out, savedAt: Date.now() };
    localStorage.setItem(saveKey, JSON.stringify(state));
  }
  const { key, uploadId, partSize } = state;

  // 2. Parti da caricare
  const totalParts = Math.max(1, Math.ceil(file.size / partSize));
  const todo: number[] = [];
  for (let n = 1; n <= totalParts; n++) if (!done.has(n)) todo.push(n);

  const sizeOf = (n: number) => Math.min(partSize, file.size - (n - 1) * partSize);
  let doneBytes = [...done.keys()].reduce((s, n) => s + sizeOf(n), 0);
  const inflight = new Map<number, number>();
  const report = () => {
    let loaded = doneBytes;
    inflight.forEach((v) => (loaded += v));
    onProgress?.({ loaded: Math.min(loaded, file.size), total: file.size, resumed });
  };
  report();

  // URL firmati a gruppi, rifirmati se scadono
  const urls = new Map<number, { url: string; at: number }>();
  async function urlFor(n: number): Promise<string> {
    const cached = urls.get(n);
    if (cached && Date.now() - cached.at < 45 * 60 * 1000) return cached.url;
    const batch = todo.filter((m) => m >= n && !done.has(m)).slice(0, SIGN_BATCH);
    const { urls: signed } = await api<{ urls: Record<string, string> }>(
      { action: "sign", key, uploadId, partNumbers: batch.length ? batch : [n] },
      signal,
    );
    const at = Date.now();
    Object.entries(signed).forEach(([k, url]) => urls.set(Number(k), { url, at }));
    return urls.get(n)!.url;
  }

  async function sendPart(n: number) {
    const blob = file.slice((n - 1) * partSize, (n - 1) * partSize + sizeOf(n));
    for (let attempt = 1; ; attempt++) {
      try {
        await waitOnline(signal);
        const etag = await putPart(
          await urlFor(n),
          blob,
          (l) => {
            inflight.set(n, l);
            report();
          },
          signal,
        );
        inflight.delete(n);
        done.set(n, { PartNumber: n, ETag: etag });
        doneBytes += sizeOf(n);
        report();
        return;
      } catch (err) {
        inflight.delete(n);
        report();
        if ((err as Error).name === "AbortError" || attempt >= MAX_TRIES) throw err;
        if ((err as { status?: number }).status === 403) urls.delete(n); // URL scaduto: rifirmare
        await sleep(Math.min(30_000, 1000 * 2 ** (attempt - 1)), signal);
      }
    }
  }

  // 3. Caricamento con 4 parti in parallelo
  const queue = [...todo];
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) await sendPart(n);
    }),
  );

  // 4. Chiusura
  const parts = [...done.values()].sort((a, b) => a.PartNumber - b.PartNumber);
  await api({ action: "complete", key, uploadId, parts }, signal);
  localStorage.removeItem(saveKey);
  return { key };
}

/** Annulla un caricamento in sospeso di questo file (libera lo spazio su R2). */
export async function discardUpload(file: File): Promise<void> {
  const saved = loadSaved(file);
  localStorage.removeItem(fingerprint(file));
  if (saved) await api({ action: "abort", key: saved.key, uploadId: saved.uploadId }).catch(() => {});
}
