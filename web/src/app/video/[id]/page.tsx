import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EngineStatus } from "@/components/engine-status";
import { Loading, Page } from "@/components/header";
import { requireTeam } from "@/lib/auth";
import { formatBytes, formatDate, VIDEO_STATUS, VIDEO_STEPS } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { LiveJobs, type Job } from "./live-jobs";

type Video = {
  id: string;
  title: string;
  status: string;
  raw_name: string;
  raw_size: number;
  created_at: string;
  clients: { name: string } | null;
};

async function VideoDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireTeam();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const supabase = await createClient();
  const [{ data: video }, { data: jobs }] = await Promise.all([
    supabase
      .from("videos")
      .select("id,title,status,raw_name,raw_size,created_at,clients(name)")
      .eq("id", id)
      .maybeSingle()
      .overrideTypes<Video, { merge: false }>(),
    supabase
      .from("jobs")
      .select("id,type,status,progress,step,error,attempts,created_at,started_at,finished_at")
      .eq("video_id", id)
      .order("created_at", { ascending: false }),
  ]);
  if (!video) notFound();
  const current = VIDEO_STEPS.indexOf(video.status as (typeof VIDEO_STEPS)[number]);

  return (
    <>
      <div className="mb-1 text-sm text-zinc-500">
        <Link href="/" className="hover:underline">
          Video
        </Link>{" "}
        / {video.clients?.name ?? "—"}
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{video.title}</h1>
      <p className="mt-1 text-sm text-zinc-500">
        {video.raw_name} · {formatBytes(video.raw_size)} · caricato {formatDate(video.created_at)}
      </p>

      <ol className="mt-6 flex flex-wrap gap-2 text-xs">
        {VIDEO_STEPS.map((s, i) => (
          <li
            key={s}
            className={`rounded-full px-3 py-1 ${
              i < current
                ? "bg-emerald-100 text-emerald-800"
                : i === current
                  ? "bg-zinc-900 text-white"
                  : "bg-zinc-100 text-zinc-400"
            }`}
          >
            {VIDEO_STATUS[s].label}
          </li>
        ))}
      </ol>

      <section className="mt-8">
        <div className="mb-3 flex items-center gap-4">
          <h2 className="text-lg font-semibold tracking-tight">Lavori del motore</h2>
          <EngineStatus />
        </div>
        <LiveJobs videoId={video.id} initial={(jobs ?? []) as Job[]} />
      </section>

      <section className="mt-8 rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-sm text-zinc-500">
        Caselle, chat delle istruzioni, piano di montaggio e anteprima arrivano con la tappa M3.
      </section>
    </>
  );
}

export default function VideoPage({ params }: PageProps<"/video/[id]">) {
  return (
    <Page>
      <Suspense fallback={<Loading />}>
        <VideoDetail params={params} />
      </Suspense>
    </Page>
  );
}
