import { JOB_STATUS, VIDEO_STATUS } from "@/lib/format";

export function VideoStatusBadge({ status }: { status: string }) {
  const s = VIDEO_STATUS[status] ?? { label: status, tone: "bg-zinc-100 text-zinc-700" };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${s.tone}`}>{s.label}</span>;
}

export function JobStatusBadge({ status }: { status: string }) {
  const s = JOB_STATUS[status] ?? { label: status, tone: "bg-zinc-100 text-zinc-700" };
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${s.tone}`}>{s.label}</span>;
}
