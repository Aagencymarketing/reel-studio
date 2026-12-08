export const VIDEO_STATUS: Record<string, { label: string; tone: string }> = {
  caricato: { label: "Caricato", tone: "bg-zinc-100 text-zinc-700" },
  trascritto: { label: "Trascritto", tone: "bg-sky-100 text-sky-800" },
  piano_pronto: { label: "Piano pronto", tone: "bg-sky-100 text-sky-800" },
  anteprima_pronta: { label: "Anteprima pronta", tone: "bg-violet-100 text-violet-800" },
  in_revisione: { label: "In revisione", tone: "bg-amber-100 text-amber-800" },
  approvato: { label: "Approvato", tone: "bg-emerald-100 text-emerald-800" },
  master_in_render: { label: "Master in render", tone: "bg-violet-100 text-violet-800" },
  pronto: { label: "Pronto", tone: "bg-emerald-600 text-white" },
};

export const VIDEO_STEPS = [
  "caricato",
  "trascritto",
  "piano_pronto",
  "anteprima_pronta",
  "in_revisione",
  "approvato",
  "master_in_render",
  "pronto",
] as const;

export const JOB_TYPE: Record<string, string> = {
  trascrizione: "Trascrizione",
  editor: "Editor AI",
  anteprima: "Anteprima",
  revisione: "Revisione",
  scontorno: "Scontorno",
  musica: "Musica",
  master: "Master 4K",
  export: "Export social",
};

export const JOB_STATUS: Record<string, { label: string; tone: string }> = {
  in_coda: { label: "In coda", tone: "bg-zinc-100 text-zinc-700" },
  in_corso: { label: "In corso", tone: "bg-sky-100 text-sky-800" },
  completato: { label: "Completato", tone: "bg-emerald-100 text-emerald-800" },
  fallito: { label: "Fallito", tone: "bg-red-100 text-red-800" },
  annullato: { label: "Annullato", tone: "bg-zinc-100 text-zinc-500" },
};

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v.toLocaleString("it-IT", { maximumFractionDigits: i >= 3 ? 2 : 1 })} ${units[i]}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("it-IT", {
    timeZone: "Europe/Rome",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Il motore scrive il suo stato ogni 15 s: oltre 60 s di silenzio lo consideriamo spento. */
export const ENGINE_STALE_MS = 60_000;
