"""Collegamenti del worker: database Supabase (API REST con la chiave segreta) e archivio file R2.

Le chiavi arrivano dalle variabili d'ambiente (/etc/reel-engine/secrets.env sul server), mai dal codice.
"""
import os
import time

import boto3
import requests
from boto3.s3.transfer import TransferConfig
from botocore.config import Config


class ConfigError(Exception):
    """Manca una variabile obbligatoria: il worker non parte (systemd non lo rilancia, vedi reel-worker.service)."""


def env(name, default=None, required=True):
    value = os.environ.get(name, "").strip() or default
    if required and not value:
        raise ConfigError(f"manca {name} in /etc/reel-engine/secrets.env")
    return value


class SupabaseError(Exception):
    pass


class Supabase:
    """Il minimo dell'API REST di Supabase (PostgREST) che serve al worker, con nuovi tentativi sugli errori di rete."""

    def __init__(self, url, key, timeout=30):
        self.base = url.rstrip("/") + "/rest/v1"
        self.timeout = timeout
        self.s = requests.Session()
        self.s.headers["apikey"] = key
        # Chiavi nuove (sb_secret_...): basta "apikey", il gateway di Supabase ne ricava il ruolo service_role.
        # Chiave vecchia (service_role, un JWT): va anche in Authorization.
        if not key.startswith("sb_"):
            self.s.headers["Authorization"] = f"Bearer {key}"

    def _request(self, method, path, *, params=None, json=None, prefer=None, tries=5):
        headers = {"Prefer": prefer} if prefer else {}
        last = None
        for attempt in range(tries):
            try:
                r = self.s.request(method, self.base + path, params=params, json=json, headers=headers,
                                   timeout=self.timeout)
            except requests.RequestException as e:
                last = SupabaseError(f"{method} {path}: {e}")
            else:
                if r.status_code < 400:
                    return r.json() if r.content else None
                last = SupabaseError(f"{method} {path}: {r.status_code} {r.text[:300]}")
                if r.status_code < 500 and r.status_code != 429:
                    break                                   # errore nostro (permessi, dati): riprovare non serve
            time.sleep(min(30, 2 ** attempt))
        raise last

    @staticmethod
    def _eq(filters):
        """col=valore -> col=eq.valore; col=(a, b) -> col=in.(a,b)."""
        return {k: f"in.({','.join(map(str, v))})" if isinstance(v, (tuple, list)) else f"eq.{v}"
                for k, v in filters.items()}

    def rpc(self, fn, **args):
        return self._request("POST", f"/rpc/{fn}", json=args)

    def select(self, table, columns="*", **filters):
        return self._request("GET", f"/{table}", params={"select": columns, **self._eq(filters)})

    def update(self, table, values, **filters):
        """Aggiorna le righe che corrispondono ai filtri e le restituisce (lista vuota se nessuna corrisponde)."""
        if not filters:
            raise ValueError("update senza filtri")
        return self._request("PATCH", f"/{table}", params=self._eq(filters), json=values,
                             prefer="return=representation")

    def upsert(self, table, row, on_conflict):
        self._request("POST", f"/{table}", params={"on_conflict": on_conflict}, json=row,
                      prefer="resolution=merge-duplicates,return=minimal")


class Storage:
    """Archivio R2 (compatibile S3). R2_ENDPOINT serve solo per le prove con un S3 locale."""

    def __init__(self):
        account = env("R2_ACCOUNT_ID", required=not os.environ.get("R2_ENDPOINT"))
        endpoint = os.environ.get("R2_ENDPOINT") or f"https://{account}.r2.cloudflarestorage.com"
        self.bucket = env("R2_BUCKET", "reel-studio")
        self.s3 = boto3.client(
            "s3",
            endpoint_url=endpoint,
            region_name="auto",
            aws_access_key_id=env("R2_ACCESS_KEY_ID"),
            aws_secret_access_key=env("R2_SECRET_ACCESS_KEY"),
            config=Config(
                signature_version="s3v4",
                retries={"max_attempts": 8, "mode": "adaptive"},
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",   # R2 non accetta tutti i checksum dei boto3 recenti
                response_checksum_validation="when_required",
                connect_timeout=20,
                read_timeout=120,
            ),
        )
        # grezzi da 1-2 GB: parti da 64 MiB scaricate in parallelo, ognuna con i suoi tentativi
        self.transfer = TransferConfig(multipart_threshold=64 << 20, multipart_chunksize=64 << 20, max_concurrency=8)

    def size(self, key):
        return self.s3.head_object(Bucket=self.bucket, Key=key)["ContentLength"]

    def download(self, key, dest, on_bytes=None):
        """Scarica in dest.part e rinomina solo a file completo: un download interrotto non lascia un file "buono"."""
        part = f"{dest}.part"
        self.s3.download_file(self.bucket, key, part, Config=self.transfer, Callback=on_bytes)
        os.replace(part, dest)

    def upload(self, path, key, content_type):
        self.s3.upload_file(str(path), self.bucket, key, ExtraArgs={"ContentType": content_type},
                            Config=self.transfer)

    def check(self):
        self.s3.head_bucket(Bucket=self.bucket)
