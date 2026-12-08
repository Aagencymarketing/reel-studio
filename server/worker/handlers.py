"""I lavori che il worker sa fare. Per ora solo la trascrizione (tappa M2); gli altri tipi restano in coda
finché non c'è il codice che li esegue (il worker chiede alla coda solo i tipi elencati in HANDLERS).

Ogni lavoro riceve un JobContext (worker.py) e:
  - aggiorna l'avanzamento con ctx.progress(percentuale, "passo leggibile dal team");
  - lancia i programmi della pipeline con ctx.run(...): l'uscita finisce nel log del lavoro;
  - restituisce il risultato (dizionario) che va nella colonna jobs.result;
  - per un errore che riprovare non risolve solleva PermanentError (il lavoro fallisce subito).
"""
import json
import os
import re
import shutil
import sys
import threading
from pathlib import Path


class PermanentError(Exception):
    """Errore che un secondo tentativo non risolve (configurazione, file mancante): il lavoro fallisce subito."""


SAFE_EXT = re.compile(r"^\.[a-z0-9]{1,5}$")
FREE_MARGIN = 5 << 30           # spazio da lasciare libero sul disco oltre al grezzo (5 GB)


def raw_input_path(ctx, video):
    """input/<id del video>.<estensione>: reel.py chiama la cartella di lavoro come il file (work/<id>/)."""
    ext = Path(video["raw_key"]).suffix.lower()
    if not SAFE_EXT.match(ext):
        ext = ".mov"
    return ctx.kit / "input" / f"{video['id']}{ext}"


def fetch_raw(ctx, video, upto):
    """Scarica il grezzo da R2 (se non c'è già, intero) e porta l'avanzamento da 0 a `upto`."""
    dest = raw_input_path(ctx, video)
    size = int(video["raw_size"])
    if dest.exists() and dest.stat().st_size == size:
        ctx.log(f"grezzo già sul server: {dest.name}")
        ctx.progress(upto, "Grezzo già sul server")
        return dest
    try:
        remote = ctx.storage.size(video["raw_key"])
    except Exception as e:                                   # noqa: BLE001 - qualunque errore di R2 va spiegato
        if "404" in str(e) or "Not Found" in str(e):
            raise PermanentError(f"il grezzo non c'è su R2 ({video['raw_key']})") from e
        raise
    if remote != size:
        raise PermanentError(f"il grezzo su R2 pesa {remote} byte invece di {size}: ricaricarlo")
    free = shutil.disk_usage(dest.parent).free
    if free < size + FREE_MARGIN:
        raise PermanentError(f"spazio insufficiente sul server: liberi {free >> 30} GB, servono {(size + FREE_MARGIN) >> 30} GB")

    done = 0
    gb = size / (1 << 30)
    lock = threading.Lock()          # boto3 chiama on_bytes da più thread (parti scaricate in parallelo)

    def on_bytes(n):
        nonlocal done
        with lock:
            done += n
            got = done
        ctx.progress(upto * got / size, f"Scarico il grezzo ({got / (1 << 30):.1f} di {gb:.1f} GB)")

    ctx.log(f"scarico {video['raw_key']} ({size} byte)")
    ctx.progress(0, f"Scarico il grezzo (0 di {gb:.1f} GB)", force=True)
    ctx.storage.download(video["raw_key"], dest, on_bytes)
    if dest.stat().st_size != size:
        dest.unlink(missing_ok=True)
        raise RuntimeError("download incompleto")
    return dest


def trascrizione(ctx):
    """Grezzo -> trascrizione ElevenLabs + piano dei tagli con le sole regole (reel.py --until plan)
    -> words.json, edl.json, indexed.txt su R2; il video passa a "trascritto"."""
    if not os.environ.get("ELEVENLABS_API_KEY", "").strip():
        raise PermanentError("manca ELEVENLABS_API_KEY in /etc/reel-engine/secrets.env")
    video = ctx.video
    raw = fetch_raw(ctx, video, upto=40)
    name = raw.stem
    work = ctx.kit / "work" / name

    def on_line(line):
        if line.startswith("[1/5]"):
            ctx.progress(45, "Trascrizione con ElevenLabs" if "riuso" not in line else "Trascrizione già fatta",
                         force=True)
        elif line.startswith("[2/5]"):
            ctx.progress(85, "Piano dei tagli con le regole", force=True)

    ctx.run([sys.executable, "pipeline/reel.py", f"input/{raw.name}", "--until", "plan"], on_line=on_line)
    ctx.progress(90, "Trascrizione numerata per l'editor AI", force=True)
    ctx.run([sys.executable, "pipeline/index_transcript.py", name])

    files = {"words": "words.json", "edl": "edl.json", "indexed": "indexed.txt"}
    for f in files.values():
        if not (work / f).is_file():
            raise RuntimeError(f"la pipeline non ha prodotto {f}")
    ctx.progress(95, "Salvo i risultati", force=True)
    keys = {}
    for k, f in files.items():
        key = f"lavori/{video['id']}/trascrizione/{f}"
        ctx.storage.upload(work / f, key, "application/json" if f.endswith(".json") else "text/plain; charset=utf-8")
        keys[k] = key

    words = json.loads((work / "words.json").read_text())
    edl = json.loads((work / "edl.json").read_text())
    tokens = [w for w in words.get("words", []) if w.get("type") in ("word", "audio_event")]
    result = {
        "lingua": words.get("language_code"),
        "parole": sum(1 for w in tokens if w.get("type") == "word"),
        "durata_grezzo_s": edl.get("source_duration"),
        "durata_dopo_regole_s": edl.get("output_duration"),
        "segmenti": len(edl.get("segments", [])),
        "token_tolti": len(edl.get("removed_tokens", [])),
        "file": keys,
    }
    ctx.save_video_files({"trascrizione": keys})
    ctx.set_video_status("trascritto", only_from=("caricato",))
    return result


HANDLERS = {"trascrizione": trascrizione}
