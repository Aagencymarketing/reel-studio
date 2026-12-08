#!/usr/bin/env python3
"""Prova completa del motore su un grezzo SINTETICO, senza chiamate a pagamento (ElevenLabs, Claude).

Crea un video come quelli dell'iPhone (2160x3840, HEVC 10 bit, HDR HLG, 30 fps) con un'immagine di prova in
movimento e un tono al posto della voce, più una trascrizione finta e un edits.json che usano quasi tutto:
taglio, titolo hook, foto prodotto, grafica §12 con numero, grafiche dietro le persone, musica con stop.
Poi fa girare la pipeline vera del kit, passo per passo come nel README:

  reel.py --until compose -> review.py -> matte.py -> mix_music.py -> reel.py (master 4K HDR) -> cutout.py

La trascrizione e la seconda trascrizione di review.py sono messe in cache prima (la pipeline le riusa), quindi
nessuna API viene chiamata. Non controlla il GUSTO del montaggio: controlla che il motore giri e produca file
tecnicamente giusti. Il confronto con un video approvato vero è compare_output.py.

Uso (dalla cartella del kit, come utente del motore):  reel python3 /opt/reel-engine/tools/selftest.py
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

KIT = Path.cwd()
NAME = "_prova_motore"
WORK = KIT / "work" / NAME
SRC = KIT / "input" / f"{NAME}.mov"
OUT = KIT / "output" / f"{NAME}_final.mp4"
results = []


def check(label, ok, detail=""):
    results.append((label, bool(ok), detail))
    print(f"  [{'OK' if ok else 'ERRORE'}] {label}" + (f" - {detail}" if detail else ""), flush=True)
    return ok


def run(label, cmd, timeout=1800):
    t = time.time()
    r = subprocess.run([str(c) for c in cmd], cwd=KIT, capture_output=True, text=True, timeout=timeout)
    dt = time.time() - t
    log = WORK / "selftest.log"
    with log.open("a") as f:
        f.write(f"\n$ {' '.join(str(c) for c in cmd)}\n--- exit {r.returncode} in {dt:.0f}s\n{r.stdout}\n{r.stderr}\n")
    check(f"{label} ({dt:.0f} s)", r.returncode == 0, "" if r.returncode == 0 else (r.stderr or r.stdout).strip()[-600:])
    return r


def probe(path, entries, stream="v:0"):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", stream, "-show_entries", entries,
                          "-of", "json", str(path)], capture_output=True, text=True, check=True).stdout
    return json.loads(out)["streams"][0]


def make_source(seconds=10.5):
    """Grezzo sintetico tipo iPhone 4K HDR. Il tono cambia volume nel tempo come una voce. Il numero del fotogramma,
    grande al centro, rende ogni fotogramma riconoscibile: serve al controllo di sincronia di reel.py, che confronta
    la zona centrale del master con cut.mp4 (su un'immagine quasi ferma darebbe falsi scarti)."""
    SRC.parent.mkdir(exist_ok=True)
    subprocess.run([
        "ffmpeg", "-y", "-v", "error",
        "-f", "lavfi", "-i", f"testsrc2=s=2160x3840:r=30:d={seconds}",
        "-f", "lavfi", "-i", f"sine=f=220:d={seconds}:sample_rate=48000",
        "-filter_complex", "[0:v]drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='%{n}':"
                           "fontsize=520:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=40:"
                           "x=(w-tw)/2:y=h*0.36-th/2,format=yuv420p10le[v];"
                           "[1:a]volume='0.35+0.3*sin(2*PI*1.7*t)':eval=frame,"
                           "aformat=channel_layouts=stereo[a]",
        "-map", "[v]", "-map", "[a]", "-c:v", "libx265", "-preset", "ultrafast", "-crf", "26",
        "-x265-params", "colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:log-level=error",
        "-tag:v", "hvc1", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc",
        "-c:a", "aac", "-b:a", "192k", str(SRC)], check=True, capture_output=True)


TEXT = ("ciao a tutti oggi parliamo di sportive e vi mostro la Ducati Panigale V4 la sportiva più bella che c'è ehm "
        "anzi rifaccio la sportiva più bella e quanti follower abbiamo cinquemila follower grazie a tutti ciao").split()


def make_words():
    """Trascrizione finta nel formato di ElevenLabs Scribe (parole, spazi, tempi, chi parla)."""
    words, t = [], 0.15
    for i, w in enumerate(TEXT):
        if i:
            words.append({"text": " ", "start": t - 0.04, "end": t, "type": "spacing", "speaker_id": "speaker_0"})
        words.append({"text": w, "start": round(t, 3), "end": round(t + 0.22, 3), "type": "word",
                      "speaker_id": "speaker_0", "logprob": -0.05})
        t += 0.27
    return {"language_code": "ita", "language_probability": 1.0, "text": " ".join(TEXT), "words": words}


def idx(word, start=0):
    return TEXT.index(word, start)


def make_edits():
    # prima versione "la sportiva più bella che c'è ehm anzi rifaccio" = rifacimento: si tiene la seconda
    i_take1, i_rif = idx("la", idx("V4")), idx("rifaccio")
    i_ducati, i_bella2 = idx("Ducati"), idx("bella", i_rif)
    i_quanti, i_follower2 = idx("quanti"), idx("follower", idx("cinquemila"))
    return {
        "remove": [[i_take1, i_rif]],
        "fix": {str(idx("cinquemila")): "5.000"},
        "hook": {"mode": "title", "title": "prova del motore: tutto a posto?", "duration": 2.5},
        # la foto entra dopo l'hook (MEMORIA §7: mai foto durante l'hook)
        "overlays": [{"img": "ducati_panigale_v4", "from": i_ducati, "to": i_bella2}],
        "graphics": [{"type": "number", "from": i_quanti, "to": i_follower2, "count_at": i_quanti,
                      "count_dur": 0.8, "value": 5000, "label": "follower", "top": 300}],
        "graphics_behind": True,
        "music": {"file": "assets/music/mixkit_need-for-speed.mp3", "start_s": 20, "gain_db": -6,
                  "stops": [[i_quanti, i_follower2]]},
    }


def loudness(path):
    err = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128=peak=true",
                          "-f", "null", "-"], capture_output=True, text=True).stderr
    summary = err[err.rfind("Summary:"):]
    lufs = float(summary.split("I:")[1].split("LUFS")[0])
    return lufs


def main():
    t0 = time.time()
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True)
    print(f"Prova del motore in {WORK}")

    # 0. grezzo sintetico + trascrizione e scelte di montaggio finte
    make_source()
    s = probe(SRC, "stream=width,height,color_transfer,pix_fmt")
    check("grezzo sintetico 2160x3840 HLG 10 bit", (s["width"], s["height"], s["color_transfer"]) == (2160, 3840, "arib-std-b67"))
    (WORK / "words.json").write_text(json.dumps(make_words(), ensure_ascii=False, indent=1))
    (WORK / "edits.json").write_text(json.dumps(make_edits(), ensure_ascii=False, indent=1))

    # 1. piano + taglio + composizione
    if not run("reel.py --until compose (piano, taglio con tone mapping, composizione)",
               [sys.executable, "pipeline/reel.py", SRC, "--until", "compose"]).returncode == 0:
        return finish(t0)
    edl = json.loads((WORK / "edl.json").read_text())
    check("taglio applicato (rifacimento tolto)", len(edl["segments"]) >= 2,
          f"{edl['source_duration']} s -> {edl['output_duration']} s in {len(edl['segments'])} segmenti")
    c = probe(WORK / "cut.mp4", "stream=width,height,color_transfer")
    check("cut.mp4 1080x1920 SDR", (c["width"], c["height"], c.get("color_transfer")) == (1080, 1920, "bt709"))
    run("indice della trascrizione (index_transcript.py)", [sys.executable, "pipeline/index_transcript.py", NAME])

    # 2. revisione automatica (seconda trascrizione in cache = audio montato "perfetto")
    rv = WORK / "review"
    rv.mkdir(exist_ok=True)
    (rv / "audio2.json").write_text(json.dumps({"words": [
        {"text": w["text"], "start": w["start"], "end": w["end"], "type": "word", "speaker_id": "speaker_0"}
        for w in edl["words"]]}, ensure_ascii=False))
    shutil.copy(WORK / "cut.key", rv / "audio2.key")
    if run("review.py (controlli, fotogrammi, provini, fascicolo)", [sys.executable, "pipeline/review.py", NAME]).returncode == 0:
        sheets = sorted(rv.glob("sheet_*.jpg"))
        check("fascicolo di revisione completo", (rv / "pack.md").exists() and (rv / "hook.jpg").exists() and sheets,
              f"pack.md, hook.jpg, {len(sheets)} provini")

    # 3. scontorno delle persone (Robust Video Matting, onnxruntime) e musica
    if run("matte.py (Robust Video Matting su CPU)", [sys.executable, "pipeline/matte.py", NAME]).returncode == 0:
        m = probe(WORK / "matte.mkv", "stream=width,height,nb_frames")
        check("matte.mkv 1080x1920", (m["width"], m["height"]) == (1080, 1920))
    run("mix_music.py (musica con stop, -14 LUFS)", [sys.executable, "pipeline/mix_music.py", NAME])

    # 4. master alla qualità dell'originale
    r = run("reel.py master (livelli trasparenti 4K + HLG + libx265)", [sys.executable, "pipeline/reel.py", SRC])
    if r.returncode == 0:
        log = r.stdout
        check("sincronia immagine/audio (controllo di reel.py)", "OK in tutti i punti" in log,
              next((ln.strip() for ln in log.splitlines() if "sincronia" in ln), "riga di controllo assente"))
        check("grafiche dietro le persone attive", "ATTENZIONE" not in log, "nessun avviso" if "ATTENZIONE" not in log else
              next(ln.strip() for ln in log.splitlines() if "ATTENZIONE" in ln))
        v = probe(OUT, "stream=codec_name,profile,width,height,pix_fmt,color_transfer,color_primaries,color_space,r_frame_rate")
        want = {"codec_name": "hevc", "profile": "Main 10", "width": 2160, "height": 3840, "pix_fmt": "yuv420p10le",
                "color_transfer": "arib-std-b67", "color_primaries": "bt2020", "color_space": "bt2020nc", "r_frame_rate": "30/1"}
        diff = {k: v.get(k) for k in want if v.get(k) != want[k]}
        check("master: HEVC Main 10, 2160x3840, HLG BT.2020, 30 fps", not diff, "come l'originale" if not diff else f"diverso: {diff}")
        a = probe(OUT, "stream=codec_name,sample_rate,channels", "a:0")
        check("master: audio AAC 48 kHz", (a["codec_name"], a["sample_rate"]) == ("aac", "48000"))
        lufs = loudness(OUT)
        check("master: volume -14 LUFS (±1)", abs(lufs + 14) <= 1.0, f"{lufs:.1f} LUFS")
        # tre fotogrammi convertiti in SDR da guardare a occhio: hook, foto prodotto, grafica
        ver = WORK / "verifica"
        ver.mkdir(exist_ok=True)
        words = {w["idx"]: w for w in edl["words"]}
        e = make_edits()
        for tag, tt in (("1_hook", 1.0), ("2_foto", words[e["overlays"][0]["from"]]["start"] + 0.6),
                        ("3_grafica", words[e["graphics"][0]["from"]]["start"] + 0.9)):
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{tt:.2f}", "-i", str(OUT), "-frames:v", "1", "-vf",
                            "zscale=t=linear:npl=500,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,"
                            "zscale=t=bt709:m=bt709:r=tv,format=yuv420p,scale=540:960", str(ver / f"{tag}.jpg")], check=True)
        check("fotogrammi da guardare a occhio", len(list(ver.glob("*.jpg"))) == 3, str(ver))

    # 5. font misurati davvero (non stimati) da pipeline/fontfit.py
    sys.path.insert(0, str(KIT / "pipeline"))
    import fontfit  # noqa: E402
    have = {f"{fam} {w}": fontfit._font(fam, w) is not None for fam, w in (("Inter", 900), ("Inter", 800))}
    check("fontfit legge i font veri dalla cache di HyperFrames", all(have.values()), f"{fontfit.CACHE}: {have}")

    # 6. scontorno foto prodotto (rembg isnet-general-use), su una foto del kit messa su fondo bianco
    from PIL import Image
    bike = Image.open(KIT / "assets/bikes/ducati_panigale_v4.png").convert("RGBA")
    photo = Image.new("RGB", (bike.width + 200, bike.height + 200), "white")
    photo.paste(bike, (100, 100), bike)
    photo.save(WORK / "foto_stampa_prova.jpg", quality=92)
    if run("cutout.py (rembg isnet-general-use)", [sys.executable, "pipeline/cutout.py",
                                                    WORK / "foto_stampa_prova.jpg", "-o", WORK / "cutout"]).returncode == 0:
        cut = Image.open(WORK / "cutout/foto_stampa_prova.png")
        transparent = cut.getchannel("A").histogram()[0] / (cut.width * cut.height)
        check("scontorno con trasparenza e ritaglio sul soggetto", cut.mode == "RGBA" and transparent > 0.2
              and cut.width < photo.width, f"{cut.size}, {transparent:.0%} trasparente")
    return finish(t0)


def finish(t0):
    bad = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(bad)}/{len(results)} controlli superati in {time.time() - t0:.0f} s"
          f" (log completo: {WORK / 'selftest.log'})")
    if os.environ.get("REEL_SELFTEST_KEEP") != "1" and not bad:
        SRC.unlink(missing_ok=True)
        OUT.unlink(missing_ok=True)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
