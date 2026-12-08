#!/usr/bin/env python3
"""Reel Studio – worker del motore (tappa M2).

Prende i lavori dalla tabella `jobs` di Supabase (funzione claim_job: un lavoro alla volta, mai due server sullo
stesso lavoro), li esegue con la pipeline del kit e aggiorna avanzamento, log e risultato. Ogni 15 secondi scrive
in `engine_status` che è acceso: l'app lo mostra al team. Il server non espone porte: è lui che chiama il database.

Uso (sul server gira come servizio systemd `reel-worker`, vedi reel-worker.service):
  python3 worker.py            prende lavori finché non viene fermato
  python3 worker.py --once     esegue al massimo un lavoro ed esce (prove)
  python3 worker.py --check    controlla collegamenti e chiavi (Supabase, R2, ElevenLabs, kit) ed esce

Variabili (in /etc/reel-engine/secrets.env): SUPABASE_URL, SUPABASE_SECRET_KEY, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
R2_SECRET_ACCESS_KEY, R2_BUCKET, ELEVENLABS_API_KEY. Facoltative: REEL_WORKER_NAME (di base il nome del server),
REEL_KIT_DIR (di base /opt/reel-engine/kit).
"""
import argparse
import collections
import datetime
import os
import platform
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from backend import ConfigError, Storage, Supabase, env  # noqa: E402
from handlers import HANDLERS, PermanentError  # noqa: E402

VERSION = "m2.1"
EXIT_CONFIG = 78        # configurazione mancante: systemd non rilancia (RestartPreventExitStatus=78)
HEARTBEAT_S = 15        # segnale di vita in engine_status (l'app considera spento dopo 60 s)
POLL_S = 5              # attesa tra due richieste alla coda quando è vuota
FLUSH_S = 2             # al massimo un aggiornamento dell'avanzamento ogni 2 s
LOG_LINES, LOG_CHARS = 400, 16000   # nel database va solo la coda del log; quello intero è nel journal di systemd
# Le chiavi del worker non servono alla pipeline: non le passa ai programmi che lancia.
CHILD_ENV_DROP = ("SUPABASE_", "R2_")


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def explain_failure(lines):
    """Una riga leggibile dal team al posto del traceback: l'eccezione finale, più il messaggio stampato subito prima
    (per esempio l'errore di FFmpeg) se c'è. Il log completo resta nel lavoro e nel journal."""
    lines = [ln for ln in lines if ln.strip()]
    if not lines:
        return "nessun messaggio"
    tb = max((i for i, ln in enumerate(lines) if ln.startswith("Traceback (most recent call last)")), default=None)
    if tb is None:
        return lines[-1].strip()
    exc = next((ln for ln in reversed(lines[tb:]) if not ln.startswith(" ")), lines[-1]).strip()
    m = re.match(r"subprocess\.CalledProcessError: Command '\['([^']+)'", exc)
    if m:
        exc = f"{Path(m.group(1)).name} non è riuscito"
    else:
        exc = re.sub(r"^(?:\w+\.)+(\w+):", r"\1:", exc)   # requests.exceptions.HTTPError: -> HTTPError:
    before = lines[tb - 1].strip() if tb > 0 else ""
    noise = ("$", "During handling of the above exception", "The above exception was the direct cause")
    return f"{exc} ({before})" if before and not before.startswith(noise) else exc


class Stopping(Exception):
    """Il worker si sta fermando (systemctl stop/restart): il lavoro torna in coda senza consumare un tentativo."""


class JobContext:
    """Quello che un lavoro (handlers.py) può usare: video, archivio, kit, avanzamento, log, programmi."""

    def __init__(self, worker, job, video):
        self.worker, self.job, self.video = worker, job, video
        self.db, self.storage, self.kit = worker.db, worker.storage, worker.kit
        self._lock = threading.Lock()          # stato in memoria (avanzamento, passo, log)
        self._flush_lock = threading.Lock()    # un aggiornamento del database alla volta, nell'ordine giusto
        self._pct, self._step, self._dirty, self._last = 0.0, None, False, 0.0
        self._log = collections.deque(maxlen=LOG_LINES)
        self.proc = None

    # ---- log e avanzamento
    def log(self, line):
        line = line.rstrip()
        print(f"[{self.job['id'][:8]}] {line}", flush=True)
        with self._lock:
            self._log.append(line)
            self._dirty = True

    def log_text(self):
        with self._lock:
            return "\n".join(self._log)[-LOG_CHARS:]

    def progress(self, pct, step=None, force=False):
        if self.worker.stopping.is_set():
            raise Stopping()                   # interrompe anche un download in corso (boto3 chiama da qui)
        with self._lock:
            self._pct = max(0.0, min(99.0, float(pct)))    # 100 solo a lavoro finito
            if step is not None:
                self._step = step
            self._dirty = True
            due = force or time.monotonic() - self._last >= FLUSH_S
        if due:
            self.flush()

    def flush(self, beat=False):
        with self._flush_lock:
            with self._lock:
                if not (self._dirty or beat):
                    return
                values = {"progress": round(self._pct, 1), "step": self._step, "heartbeat_at": now()}
                if self._dirty:
                    values["log"] = "\n".join(self._log)[-LOG_CHARS:]
                self._dirty, self._last = False, time.monotonic()
            try:   # solo se il lavoro è ancora nostro e in corso: un aggiornamento in ritardo non riapre un lavoro chiuso
                self.db.update("jobs", values, id=self.job["id"], status="in_corso", worker=self.worker.name)
            except Exception as e:  # noqa: BLE001 - l'avanzamento non deve mai far fallire il lavoro
                print(f"aggiornamento dell'avanzamento non riuscito: {e}", flush=True)

    # ---- programmi della pipeline
    def run(self, cmd, on_line=None):
        cmd = [str(c) for c in cmd]
        self.log("$ " + " ".join(cmd))
        child_env = {k: v for k, v in os.environ.items() if not k.startswith(CHILD_ENV_DROP)}
        child_env["PYTHONUNBUFFERED"] = "1"            # le righe "[1/5] ..." arrivano subito, non a fine programma
        # gruppo di processi a parte: allo stop si ferma anche quello che il programma ha lanciato (FFmpeg, Chrome)
        self.proc = subprocess.Popen(cmd, cwd=self.kit, env=child_env, stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, text=True, errors="replace", bufsize=1,
                                     start_new_session=True)
        out = collections.deque(maxlen=200)            # uscita di questo programma, per spiegare un errore
        try:
            for line in self.proc.stdout:
                self.log(line)
                out.append(line.rstrip())
                if on_line:
                    on_line(line.strip())
            rc = self.proc.wait()
        finally:
            self.proc = None
        if self.worker.stopping.is_set():
            raise Stopping()
        if rc != 0:
            prog = Path(cmd[1]).name if len(cmd) > 1 else cmd[0]
            raise RuntimeError(f"{prog} si è fermato: {explain_failure(list(out))}"[:400])

    # ---- video
    def save_video_files(self, files):
        """Aggiunge chiavi a videos.files senza toccare le altre."""
        rows = self.db.select("videos", "files", id=self.video["id"])
        current = (rows[0]["files"] if rows else None) or {}
        current.update(files)
        self.db.update("videos", {"files": current}, id=self.video["id"])

    def set_video_status(self, status, only_from):
        """Cambia lo stato solo se il video è ancora in uno degli stati attesi (mai all'indietro)."""
        rows = self.db.update("videos", {"status": status}, id=self.video["id"], status=tuple(only_from))
        self.log(f"stato del video: {status}" if rows else f"stato del video lasciato com'era (non era {'/'.join(only_from)})")


class Worker:
    def __init__(self):
        self.name = env("REEL_WORKER_NAME", socket.gethostname())
        self.kit = Path(env("REEL_KIT_DIR", "/opt/reel-engine/kit"))
        key = env("SUPABASE_SECRET_KEY", os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip() or None)
        self.db = Supabase(env("SUPABASE_URL"), key)
        self.storage = Storage()
        self.stopping = threading.Event()
        self.ctx = None
        self.started = now()

    # ---- segnale di vita
    def beat(self):
        ctx = self.ctx
        try:
            self.db.upsert("engine_status", {
                "worker": self.name, "last_seen": now(), "version": f"worker {VERSION}",
                "busy_job": ctx.job["id"] if ctx else None,
                "info": {"tipi": sorted(HANDLERS), "avviato": self.started, "python": platform.python_version()},
            }, on_conflict="worker")
        except Exception as e:  # noqa: BLE001 - un segnale perso non ferma il lavoro
            print(f"segnale di vita non inviato: {e}", flush=True)
        if ctx:
            ctx.flush(beat=True)

    def _heartbeat_loop(self):
        while not self.stopping.wait(HEARTBEAT_S):
            self.beat()

    def _on_signal(self, signum, _frame):
        print(f"ricevuto {signal.Signals(signum).name}: mi fermo", flush=True)
        self.stopping.set()
        ctx = self.ctx
        if ctx and ctx.proc:
            try:
                os.killpg(ctx.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

    # ---- ciclo principale
    def run(self, once=False):
        signal.signal(signal.SIGTERM, self._on_signal)
        signal.signal(signal.SIGINT, self._on_signal)
        n = self.db.rpc("requeue_worker_jobs", p_worker=self.name)
        print(f"worker {VERSION} '{self.name}' avviato; tipi di lavoro: {', '.join(sorted(HANDLERS))}"
              + (f"; rimessi in coda {n} lavori interrotti" if n else ""), flush=True)
        self.beat()
        threading.Thread(target=self._heartbeat_loop, daemon=True).start()
        while not self.stopping.is_set():
            try:
                rows = self.db.rpc("claim_job", p_worker=self.name, p_types=sorted(HANDLERS))
            except Exception as e:  # noqa: BLE001 - database irraggiungibile: si riprova, il servizio resta su
                print(f"coda non raggiungibile: {e}", flush=True)
                self.stopping.wait(30)
                continue
            if rows:
                self.execute(rows[0])
            elif once:
                print("nessun lavoro in coda", flush=True)
            if once:
                break
            if not rows:
                self.stopping.wait(POLL_S)
        self.beat()
        print("worker fermo", flush=True)

    def execute(self, job):
        video = None
        if job.get("video_id"):
            rows = self.db.select("videos", "id,title,status,raw_key,raw_name,raw_size,files", id=job["video_id"])
            video = rows[0] if rows else None
        ctx = self.ctx = JobContext(self, job, video)
        self.beat()                                         # busy_job subito, non al prossimo battito
        ctx.log(f"lavoro {job['type']} {job['id']}, tentativo {job['attempts']} di {job['max_attempts']}, "
                f"server {self.name}")
        try:
            if job.get("video_id") and video is None:
                raise PermanentError("il video di questo lavoro non esiste più")
            result = HANDLERS[job["type"]](ctx)
        except Stopping:
            ctx.log("interrotto: il motore si sta fermando, il lavoro torna in coda e ripartirà da capo")
            self.finish(ctx, "in_coda", error="interrotto: motore fermato, ripartirà da capo",
                        attempts=job["attempts"] - 1)
        except Exception as e:  # noqa: BLE001 - qualunque errore chiude il lavoro con un messaggio leggibile
            msg = str(e) or e.__class__.__name__
            permanent = isinstance(e, PermanentError)
            ctx.log(f"ERRORE: {msg}" if permanent else traceback.format_exc())
            if not permanent and job["attempts"] < job["max_attempts"]:
                self.finish(ctx, "in_coda", error=f"tentativo {job['attempts']} non riuscito, riprovo: {msg}")
            else:
                self.finish(ctx, "fallito", error=msg)
        else:
            ctx.log("fatto")
            self.finish(ctx, "completato", result=result)
        finally:
            self.ctx = None
            self.beat()

    def finish(self, ctx, status, *, error=None, result=None, attempts=None):
        values = {"status": status, "error": error, "log": ctx.log_text(), "heartbeat_at": now()}
        if status == "completato":
            values.update(progress=100, step=None, result=result, finished_at=now())
        elif status == "fallito":
            values.update(finished_at=now())
        else:                                               # torna in coda
            values.update(progress=0, step=None)
        if attempts is not None:
            values["attempts"] = max(0, attempts)
        try:
            self.db.update("jobs", values, id=ctx.job["id"], status="in_corso", worker=self.name)
        except Exception as e:  # noqa: BLE001 - al riavvio requeue_worker_jobs sistema il lavoro rimasto in corso
            print(f"chiusura del lavoro non salvata: {e}", flush=True)


def check():
    """Controlla configurazione e collegamenti senza prendere lavori. Esce con 0 se è tutto a posto."""
    bad = 0

    def report(ok, what, detail=""):
        nonlocal bad
        bad += 0 if ok else 1
        print(f"  {'OK' if ok else 'KO'}  {what}" + (f": {detail}" if detail else ""), flush=True)

    try:
        w = Worker()
    except ConfigError as e:
        report(False, "configurazione", str(e))
        return EXIT_CONFIG
    report(True, "configurazione", f"worker '{w.name}', kit {w.kit}")
    try:
        queued = w.db.select("jobs", "id", status="in_coda")
        w.db.rpc("requeue_worker_jobs", p_worker="__controllo__")    # non tocca nulla: verifica i permessi
        report(True, "Supabase", f"{len(queued)} lavori in coda")
    except Exception as e:  # noqa: BLE001
        report(False, "Supabase", str(e)[:300])
    try:
        w.storage.check()
        report(True, "R2", f"bucket {w.storage.bucket}")
    except Exception as e:  # noqa: BLE001
        report(False, "R2", str(e)[:300])
    report(bool(os.environ.get("ELEVENLABS_API_KEY", "").strip()), "chiave ElevenLabs presente")
    report((w.kit / "pipeline/reel.py").is_file(), "kit", str(w.kit / "pipeline/reel.py"))
    try:
        probe = w.kit / "input" / ".scrivibile"
        probe.write_text("")
        probe.unlink()
        report(True, "cartella input scrivibile")
    except OSError as e:
        report(False, "cartella input scrivibile", str(e))
    return 0 if bad == 0 else 1


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true", help="controlla collegamenti e chiavi ed esce")
    ap.add_argument("--once", action="store_true", help="esegue al massimo un lavoro ed esce")
    a = ap.parse_args()
    if a.check:
        return check()
    try:
        worker = Worker()
    except ConfigError as e:
        print(f"ERRORE di configurazione: {e}", file=sys.stderr, flush=True)
        return EXIT_CONFIG
    worker.run(once=a.once)
    return 0


if __name__ == "__main__":
    sys.exit(main())
