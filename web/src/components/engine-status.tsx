"use client";

import { useEffect, useState } from "react";
import { createClient, realtimeReady } from "@/lib/supabase/client";
import { ENGINE_STALE_MS, formatDate } from "@/lib/format";

type Engine = {
  worker: string;
  last_seen: string;
  version: string | null;
  busy_job: string | null;
};

/** Dice se il server del motore è acceso (scrive in engine_status ogni 15 s). */
export function EngineStatus() {
  const [engines, setEngines] = useState<Engine[] | null>(null);
  const [now, setNow] = useState(0); // impostato nell'effetto: Date.now() non va letto durante il prerender

  useEffect(() => {
    const supabase = createClient();
    let alive = true;
    const load = async () => {
      const { data } = await supabase.from("engine_status").select("worker,last_seen,version,busy_job");
      if (!alive) return;
      setNow(Date.now());
      setEngines((data as Engine[]) ?? []);
    };
    load();
    let channel: ReturnType<typeof supabase.channel> | undefined;
    realtimeReady().then(() => {
      if (!alive) return;
      channel = supabase
        .channel("engine_status")
        .on("postgres_changes", { event: "*", schema: "public", table: "engine_status" }, load)
        .subscribe();
    });
    const tick = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(tick);
      if (channel) supabase.removeChannel(channel);
    };
  }, []);

  if (engines === null) return null;
  const online = engines.filter((e) => now - new Date(e.last_seen).getTime() < ENGINE_STALE_MS);
  if (online.length > 0) {
    const busy = online.some((e) => e.busy_job);
    return (
      <span className="inline-flex items-center gap-2 text-sm text-zinc-600">
        <span className="h-2 w-2 rounded-full bg-emerald-500" />
        Motore acceso{busy ? ", sta lavorando" : ", in attesa di lavori"}
      </span>
    );
  }
  const last = engines
    .map((e) => e.last_seen)
    .sort()
    .at(-1);
  return (
    <span
      className="inline-flex items-center gap-2 text-sm text-zinc-600"
      title="I lavori restano in coda finché il server non si accende"
    >
      <span className="h-2 w-2 rounded-full bg-zinc-400" />
      {last ? `Motore spento (ultimo segnale ${formatDate(last)})` : "Motore non ancora collegato"}
    </span>
  );
}
