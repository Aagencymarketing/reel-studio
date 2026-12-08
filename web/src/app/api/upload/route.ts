import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  ListPartsCommand,
  UploadPartCommand,
  type Part,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { MAX_RAW_BYTES, partSizeFor, r2, r2Configured, RAW_KEY_RE, rawKey } from "@/lib/r2";

/**
 * Caricamento a parti dei grezzi direttamente su R2 (il file non passa da Vercel).
 * Il server firma solo le richieste: il browser carica ogni parte con un URL valido un'ora.
 * Azioni: start, sign, list (per riprendere), complete, abort.
 */

const URL_TTL_S = 3600;
const MAX_SIGN_BATCH = 50;

type Body =
  | { action: "start"; name: string; size: number; type?: string }
  | { action: "sign"; key: string; uploadId: string; partNumbers: number[] }
  | { action: "list"; key: string; uploadId: string }
  | { action: "complete"; key: string; uploadId: string; parts: { PartNumber: number; ETag: string }[] }
  | { action: "abort"; key: string; uploadId: string };

function fail(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

async function teamMember(): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const email = String(data?.claims?.email ?? "").toLowerCase();
  if (!data?.claims?.sub || !email) return false;
  const { data: rows } = await supabase.from("team_members").select("email").eq("email", email).limit(1);
  return (rows?.length ?? 0) > 0;
}

export async function POST(request: NextRequest) {
  if (!(await teamMember())) return fail(401, "Accesso riservato al team");
  if (!r2Configured()) return fail(503, "Archivio file (R2) non ancora configurato");

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return fail(400, "Richiesta non valida");
  }

  const { s3, bucket } = r2();

  if (body.action !== "start") {
    if (typeof body.key !== "string" || !RAW_KEY_RE.test(body.key)) return fail(400, "Chiave non valida");
    if (typeof body.uploadId !== "string" || body.uploadId.length < 8) return fail(400, "Caricamento non valido");
  }

  try {
    switch (body.action) {
      case "start": {
        const size = Number(body.size);
        if (!body.name || !Number.isSafeInteger(size) || size <= 0) return fail(400, "File non valido");
        if (size > MAX_RAW_BYTES) return fail(413, "File oltre 50 GB");
        const type =
          typeof body.type === "string" && body.type.startsWith("video/") ? body.type : "application/octet-stream";
        const key = rawKey(body.name);
        const out = await s3.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: type }));
        return NextResponse.json({ key, uploadId: out.UploadId, partSize: partSizeFor(size) });
      }

      case "sign": {
        const numbers = Array.isArray(body.partNumbers) ? body.partNumbers : [];
        if (numbers.length === 0 || numbers.length > MAX_SIGN_BATCH) return fail(400, "Parti non valide");
        if (!numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= 10000)) return fail(400, "Parti non valide");
        const urls: Record<number, string> = {};
        for (const n of numbers) {
          urls[n] = await getSignedUrl(
            s3,
            new UploadPartCommand({ Bucket: bucket, Key: body.key, UploadId: body.uploadId, PartNumber: n }),
            { expiresIn: URL_TTL_S },
          );
        }
        return NextResponse.json({ urls });
      }

      case "list": {
        const parts: Part[] = [];
        let marker: string | undefined;
        for (;;) {
          const out = await s3.send(
            new ListPartsCommand({ Bucket: bucket, Key: body.key, UploadId: body.uploadId, PartNumberMarker: marker }),
          );
          parts.push(...(out.Parts ?? []));
          if (!out.IsTruncated) break;
          marker = out.NextPartNumberMarker;
        }
        return NextResponse.json({
          parts: parts.map((p) => ({ PartNumber: p.PartNumber, ETag: p.ETag, Size: p.Size })),
        });
      }

      case "complete": {
        const parts = Array.isArray(body.parts) ? body.parts : [];
        if (parts.length === 0) return fail(400, "Nessuna parte");
        const sorted = [...parts]
          .map((p) => ({ PartNumber: Number(p.PartNumber), ETag: String(p.ETag) }))
          .sort((a, b) => a.PartNumber - b.PartNumber);
        await s3.send(
          new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: body.key,
            UploadId: body.uploadId,
            MultipartUpload: { Parts: sorted },
          }),
        );
        return NextResponse.json({ key: body.key });
      }

      case "abort": {
        await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: body.key, UploadId: body.uploadId }));
        return NextResponse.json({ ok: true });
      }

      default:
        return fail(400, "Azione sconosciuta");
    }
  } catch (err) {
    const name = (err as { name?: string })?.name ?? "";
    if (name === "NoSuchUpload") return fail(404, "Caricamento scaduto o annullato: si riparte da capo");
    console.error("upload", body.action, err);
    return fail(502, "Errore dell'archivio file, riprovare");
  }
}
