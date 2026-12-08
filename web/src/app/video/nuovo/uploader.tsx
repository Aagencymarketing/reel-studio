"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { registerVideo } from "@/app/actions";
import { formatBytes } from "@/lib/format";
import { discardUpload, hasResumable, uploadFile } from "@/lib/upload";

type Item = {
  id: string;
  file: File;
  title: string;
  state: "pronto" | "caricamento" | "verifica" | "fatto" | "errore";
  loaded: number;
  resumable: boolean;
  resumed?: boolean;
  error?: string;
  videoId?: string;
  speed?: number;
};

function titleFrom(name: string) {
  return (
    name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || name
  );
}

export function Uploader({ clients }: { clients: { id: string; name: string }[] }) {
  const [clientId, setClientId] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const controllers = useRef(new Map<string, AbortController>());
  const busy = items.some((i) => i.state === "caricamento" || i.state === "verifica");

  // Avviso se si chiude la pagina durante un caricamento.
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const patch = (id: string, p: Partial<Item>) =>
    setItems((list) => list.map((i) => (i.id === id ? { ...i, ...p } : i)));

  function addFiles(files: FileList | File[]) {
    const added: Item[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("video/") && !/\.(mov|mp4|m4v|mkv)$/i.test(file.name)) continue;
      if (items.some((i) => i.file.name === file.name && i.file.size === file.size)) continue;
      added.push({
        id: crypto.randomUUID(),
        file,
        title: titleFrom(file.name),
        state: "pronto",
        loaded: 0,
        resumable: hasResumable(file),
      });
    }
    setItems((list) => [...list, ...added]);
  }

  async function run(item: Item) {
    const ctrl = new AbortController();
    controllers.current.set(item.id, ctrl);
    patch(item.id, { state: "caricamento", error: undefined });
    let last = { t: performance.now(), loaded: 0 };
    try {
      const { key } = await uploadFile(item.file, {
        signal: ctrl.signal,
        onProgress: ({ loaded, resumed }) => {
          const t = performance.now();
          const dt = (t - last.t) / 1000;
          if (dt >= 1) {
            const speed = Math.max(0, (loaded - last.loaded) / dt);
            last = { t, loaded };
            patch(item.id, { loaded, resumed, speed });
          } else patch(item.id, { loaded, resumed });
        },
      });
      patch(item.id, { state: "verifica" });
      const res = await registerVideo({
        clientId,
        title: item.title,
        key,
        name: item.file.name,
        size: item.file.size,
      });
      if (res.error || !res.id) throw new Error(res.error ?? "Video non salvato");
      patch(item.id, { state: "fatto", videoId: res.id, loaded: item.file.size, resumable: false });
    } catch (err) {
      const aborted = (err as Error).name === "AbortError";
      patch(item.id, {
        state: "errore",
        resumable: hasResumable(item.file),
        error: aborted ? "Interrotto: puoi riprendere da dove era arrivato." : (err as Error).message,
      });
    } finally {
      controllers.current.delete(item.id);
    }
  }

  async function startAll() {
    if (!clientId) return;
    const pending = items.filter((i) => i.state === "pronto" || i.state === "errore");
    // Uno alla volta: la banda in uscita è una sola, e così il primo video è pronto prima.
    for (const item of pending) await run(item);
  }

  async function remove(item: Item) {
    controllers.current.get(item.id)?.abort();
    if (item.state !== "fatto") await discardUpload(item.file);
    setItems((list) => list.filter((i) => i.id !== item.id));
  }

  const canStart = clientId && items.some((i) => i.state === "pronto" || i.state === "errore") && !busy;

  return (
    <div className="space-y-6">
      <label className="block max-w-sm text-sm">
        <span className="text-zinc-700">Cliente</span>
        <select
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          disabled={busy}
          className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 outline-none focus:border-zinc-900"
        >
          <option value="">Scegli…</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>

      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer.files);
        }}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 text-center text-sm transition ${
          dragging ? "border-zinc-900 bg-zinc-100" : "border-zinc-300 bg-white hover:border-zinc-400"
        }`}
      >
        <span className="font-medium text-zinc-800">Trascina qui i grezzi o clicca per sceglierli</span>
        <span className="mt-1 text-zinc-500">.mov o .mp4 dall&apos;iPhone, anche da 1-2 GB</span>
        <input
          type="file"
          accept="video/*,.mov,.mp4,.m4v"
          multiple
          className="sr-only"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </label>

      {items.length > 0 && (
        <ul className="space-y-3">
          {items.map((item) => {
            const pct = item.file.size ? Math.round((item.loaded / item.file.size) * 100) : 0;
            return (
              <li key={item.id} className="rounded-xl border border-zinc-200 bg-white p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    value={item.title}
                    onChange={(e) => patch(item.id, { title: e.target.value })}
                    disabled={item.state !== "pronto" && item.state !== "errore"}
                    aria-label="Titolo del video"
                    className="min-w-0 flex-1 rounded-md border border-zinc-300 px-2 py-1 text-sm outline-none focus:border-zinc-900 disabled:border-transparent disabled:bg-transparent"
                  />
                  <span className="text-xs text-zinc-500">
                    {item.file.name} · {formatBytes(item.file.size)}
                  </span>
                  {item.state === "fatto" && item.videoId ? (
                    <Link href={`/video/${item.videoId}`} className="text-sm font-medium text-emerald-700 underline">
                      Apri il video
                    </Link>
                  ) : (
                    <button
                      onClick={() => remove(item)}
                      className="text-sm text-zinc-500 hover:text-red-600"
                      title="Togli dalla lista e annulla il caricamento"
                    >
                      Togli
                    </button>
                  )}
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-100">
                  <div
                    className={`h-full transition-all ${item.state === "errore" ? "bg-red-400" : item.state === "fatto" ? "bg-emerald-500" : "bg-zinc-900"}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <p className="mt-2 text-xs text-zinc-500">
                  {item.state === "pronto" &&
                    (item.resumable ? "Caricamento interrotto trovato: riprenderà da dove era arrivato." : "Pronto.")}
                  {item.state === "caricamento" &&
                    `${pct}% · ${formatBytes(item.loaded)} di ${formatBytes(item.file.size)}${
                      item.speed ? ` · ${formatBytes(item.speed)}/s` : ""
                    }${item.resumed ? " · ripreso" : ""}`}
                  {item.state === "verifica" && "Controllo del file e registrazione del video…"}
                  {item.state === "fatto" && "Caricato. Il video è in coda per la trascrizione."}
                  {item.state === "errore" && <span className="text-red-600">{item.error}</span>}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex items-center gap-3">
        <button
          onClick={startAll}
          disabled={!canStart}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40"
        >
          {busy ? "Caricamento in corso…" : "Carica"}
        </button>
        {!clientId && items.length > 0 && <span className="text-sm text-zinc-500">Scegli prima il cliente.</span>}
        {busy && <span className="text-sm text-zinc-500">Non chiudere la pagina. Se succede, si riprende.</span>}
      </div>
    </div>
  );
}
