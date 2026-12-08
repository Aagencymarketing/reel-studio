import "server-only";
import { S3Client } from "@aws-sdk/client-s3";

/** Le chiavi R2 vivono solo sul server (variabili d'ambiente senza NEXT_PUBLIC_): mai nel browser. */
export function r2Configured(): boolean {
  return Boolean(
    process.env.R2_BUCKET &&
    process.env.R2_ACCESS_KEY_ID &&
    process.env.R2_SECRET_ACCESS_KEY &&
    (process.env.R2_ACCOUNT_ID || process.env.R2_ENDPOINT),
  );
}

let client: S3Client | undefined;

export function r2(): { s3: S3Client; bucket: string } {
  if (!r2Configured()) throw new Error("Archivio R2 non configurato");
  client ??= new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    forcePathStyle: Boolean(process.env.R2_ENDPOINT), // MinIO nelle prove locali
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
    // R2 non supporta i checksum CRC32 automatici sulle parti firmate: solo quando l'API li chiede.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return { s3: client, bucket: process.env.R2_BUCKET! };
}

/** Chiave dei grezzi: grezzi/AAAA/MM/<uuid>/<nome pulito>. */
export const RAW_KEY_RE = /^grezzi\/\d{4}\/\d{2}\/[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,150}$/;

export function rawKey(fileName: string): string {
  const now = new Date();
  const clean =
    fileName
      .normalize("NFKD")
      .replace(/[^\w.-]+/g, "_")
      .replace(/_+/g, "_")
      .slice(-150) || "video";
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `grezzi/${now.getUTCFullYear()}/${month}/${crypto.randomUUID()}/${clean}`;
}

/** Parti da almeno 16 MiB, e mai più di 9.000 parti (il limite di S3/R2 è 10.000). */
export function partSizeFor(size: number): number {
  const MiB = 1024 * 1024;
  return Math.max(16 * MiB, Math.ceil(size / 9000 / MiB) * MiB);
}

export const MAX_RAW_BYTES = 50 * 1024 ** 3; // 50 GB: oltre è quasi certamente un errore
