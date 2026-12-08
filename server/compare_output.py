#!/usr/bin/env python3
"""Confronta il video prodotto dal server con quello approvato (criterio di accettazione della tappa M1).

Uso:
  python3 compare_output.py PRODOTTO.mp4 APPROVATO.mp4 [-o cartella_report] [--blocco 12] [--ssim-media 0.98] [--lu 0.5] [--corr-audio 0.99]

Esito (codice di uscita):
  0 IDENTICO      stessi byte
  0 EQUIVALENTE   stessi parametri tecnici e stesso numero di fotogrammi, immagine e audio sopra le soglie
  1 DA GUARDARE   parametri uguali ma immagine o audio sotto soglia: guardare i fotogrammi peggiori affiancati
  2 DIVERSO       parametri tecnici diversi (risoluzione, HDR, fps, codec...) o durata diversa

Perché non si pretende "identico bit per bit": x265 e Chrome possono dare byte diversi su processori diversi anche
con le stesse versioni. Conta che il cliente veda lo stesso video: stessi tagli (numero di fotogrammi), stesso
colore/HDR (parametri), stessa immagine e stesso audio.

Immagine: il criterio principale è LOCALE. Ogni fotogramma è diviso in blocchi 16x16 (a 576x1024): se anche un solo
blocco cambia in media più di 12 livelli su 255, il fotogramma è "diverso". Misurato su un video di prova pieno di
dettagli: una ricodifica (solo rumore di compressione) arriva a 4,8; una sola lettera diversa in un sottotitolo
("moto"/"moro", testo alto 67 px su 1920) arriva a 59,4; un riquadro bianco a 225,8. L'SSIM (media su tutto il
fotogramma) è riportato ma da solo non basta: con la lettera diversa il fotogramma peggiore resta a 0,9938.
Audio: volume entro 0,5 LU, correlazione della forma d'onda almeno 0,99.
Le soglie sono un punto di partenza da tarare sul primo confronto vero.
Serve solo ffmpeg/ffprobe; numpy (presente nel motore) per il confronto dell'audio.
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

VIDEO_KEYS = ["codec_name", "profile", "width", "height", "pix_fmt", "color_range", "color_space", "color_transfer",
              "color_primaries", "r_frame_rate"]
AUDIO_KEYS = ["codec_name", "sample_rate", "channels"]
CMP_W, CMP_H = 1080, 1920       # risoluzione del confronto SSIM (stessa scala per entrambi)
LOC_W, LOC_H, BLOCK = 576, 1024, 16   # confronto locale a blocchi


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-count_packets", "-of", "json",
                          str(path)], capture_output=True, text=True, check=True).stdout
    j = json.loads(out)
    v = next(s for s in j["streams"] if s["codec_type"] == "video")
    a = next((s for s in j["streams"] if s["codec_type"] == "audio"), {})
    return v, a, float(j["format"]["duration"])


def loudness(path):
    err = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-map", "0:a:0", "-af",
                          "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True).stderr
    s = err[err.rfind("Summary:"):]
    return float(re.search(r"I:\s*(-?[\d.]+) LUFS", s).group(1)), float(re.search(r"Peak:\s*(-?[\d.]+) dBFS", s).group(1))


def video_similarity(a, b, outdir):
    """SSIM e PSNR fotogramma per fotogramma, sul segnale così com'è (HDR resta HDR: niente conversioni)."""
    ssim_log, psnr_log = outdir / "ssim.log", outdir / "psnr.log"
    pre = f"scale={CMP_W}:{CMP_H}:flags=bicubic,format=yuv420p10le,setpts=PTS-STARTPTS"
    # i file di log hanno nomi semplici e FFmpeg gira nella cartella del report: nessun percorso dentro il filtergraph
    fc = (f"[0:v]{pre},split[a1][a2];[1:v]{pre},split[b1][b2];"
          "[a1][b1]ssim=stats_file=ssim.log:shortest=1[s];[a2][b2]psnr=stats_file=psnr.log:shortest=1[p]")
    subprocess.run(["ffmpeg", "-hide_banner", "-v", "error", "-i", str(Path(a).resolve()), "-i", str(Path(b).resolve()),
                    "-filter_complex", fc, "-map", "[s]", "-map", "[p]", "-f", "null", "-"], check=True, cwd=outdir)
    ssim = [float(re.search(r"Y:([\d.]+)", ln).group(1)) for ln in ssim_log.read_text().splitlines() if "Y:" in ln]
    psnr = []
    for ln in psnr_log.read_text().splitlines():
        m = re.search(r"psnr_y:([\d.]+|inf)", ln)
        if m:
            psnr.append(100.0 if m.group(1) == "inf" else float(m.group(1)))
    return ssim, psnr


def local_difference(a, b):
    """Per ogni fotogramma: la differenza media del blocco 16x16 più diverso (livelli 0-255 della luminanza)."""
    import numpy as np

    def reader(p):
        return subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(p), "-vf",
                                 f"scale={LOC_W}:{LOC_H}:flags=area,format=gray", "-f", "rawvideo", "-"],
                                stdout=subprocess.PIPE)

    ra, rb = reader(a), reader(b)
    n, worst = LOC_W * LOC_H, []
    try:
        while True:
            x, y = ra.stdout.read(n), rb.stdout.read(n)
            if len(x) < n or len(y) < n:
                break
            d = np.abs(np.frombuffer(x, np.uint8).astype(np.int16) - np.frombuffer(y, np.uint8).astype(np.int16))
            worst.append(float(d.reshape(LOC_H // BLOCK, BLOCK, LOC_W // BLOCK, BLOCK).mean(axis=(1, 3)).max()))
    finally:
        for r in (ra, rb):
            r.kill()
            r.wait()
    return worst


def audio_similarity(a, b, rate=16000):
    try:
        import numpy as np
    except ImportError:
        return None, None

    def pcm(p):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(p), "-map", "0:a:0", "-ac", "1", "-ar", str(rate),
                              "-f", "s16le", "-"], capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.int16).astype(np.float64)

    x, y = pcm(a), pcm(b)
    n = min(len(x), len(y))
    best, best_lag = -1.0, 0
    for lag in range(-int(0.05 * rate), int(0.05 * rate) + 1, 8):     # cerca uno sfasamento fino a 50 ms
        xs, ys = (x[lag:n], y[:n - lag]) if lag >= 0 else (x[:n + lag], y[-lag:n])
        d = np.linalg.norm(xs) * np.linalg.norm(ys)
        c = float(xs @ ys / d) if d else 0.0
        if c > best:
            best, best_lag = c, lag
    return best, best_lag / rate * 1000


def side_by_side(a, b, t, dest, hdr):
    tm = ("zscale=t=linear:npl=500,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,"
          "zscale=t=bt709:m=bt709:r=tv,format=yuv420p," if hdr else "")
    fc = (f"[0:v]{tm}scale=540:960[a];[1:v]{tm}scale=540:960[b];[a][b]hstack=inputs=2[o]")
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.3f}", "-i", str(a), "-ss", f"{t:.3f}", "-i", str(b),
                    "-filter_complex", fc, "-map", "[o]", "-frames:v", "1", str(dest)], check=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("prodotto")
    ap.add_argument("approvato")
    ap.add_argument("-o", "--out", default="", help="cartella del report (default: accanto al prodotto)")
    ap.add_argument("--blocco", type=float, default=12.0, help="differenza massima di un blocco 16x16 (livelli su 255)")
    ap.add_argument("--ssim-media", type=float, default=0.98)
    ap.add_argument("--lu", type=float, default=0.5, help="differenza massima di volume integrato (LU)")
    ap.add_argument("--corr-audio", type=float, default=0.99)
    a = ap.parse_args()
    prod, appr = Path(a.prodotto), Path(a.approvato)
    out = Path(a.out) if a.out else prod.parent / f"confronto_{prod.stem}"
    out.mkdir(parents=True, exist_ok=True)
    report = {"prodotto": str(prod), "approvato": str(appr)}
    print(f"Confronto\n  prodotto:  {prod}\n  approvato: {appr}\n")

    if sha256(prod) == sha256(appr):
        print("ESITO: IDENTICO (stessi byte)")
        report["esito"] = "IDENTICO"
        (out / "report.json").write_text(json.dumps(report, indent=1, ensure_ascii=False))
        return 0

    # 1. parametri tecnici
    (vp, ap_, dp), (va, aa, da) = probe(prod), probe(appr)
    rows, tech_ok = [], True
    for k in VIDEO_KEYS:
        same = vp.get(k) == va.get(k)
        tech_ok &= same
        rows.append((f"video {k}", vp.get(k), va.get(k), same))
    for k in AUDIO_KEYS:
        same = str(ap_.get(k)) == str(aa.get(k))
        tech_ok &= same
        rows.append((f"audio {k}", ap_.get(k), aa.get(k), same))
    fp, fa = int(vp.get("nb_read_packets", 0)), int(va.get("nb_read_packets", 0))
    frames_ok = fp == fa
    rows.append(("fotogrammi", fp, fa, frames_ok))
    rows.append(("durata (s)", round(dp, 3), round(da, 3), abs(dp - da) <= 0.05))
    print(f"  {'parametro':24} {'prodotto':>22} {'approvato':>22}")
    for k, x, y, same in rows:
        print(f"  {k:24} {str(x):>22} {str(y):>22}  {'ok' if same else 'DIVERSO'}")
    report["parametri"] = [{"parametro": k, "prodotto": x, "approvato": y, "uguale": s} for k, x, y, s in rows]
    if not tech_ok or abs(fp - fa) > 1:
        print("\nESITO: DIVERSO (parametri tecnici o tagli diversi: il confronto dell'immagine non avrebbe senso)")
        report["esito"] = "DIVERSO"
        (out / "report.json").write_text(json.dumps(report, indent=1, ensure_ascii=False, default=str))
        return 2

    # 2. immagine
    print("\n  immagine: confronto locale a blocchi + SSIM/PSNR, fotogramma per fotogramma...", flush=True)
    num, den = vp["r_frame_rate"].split("/")
    fps = int(num) / int(den)
    loc = local_difference(prod, appr)
    ssim, psnr = video_similarity(prod, appr, out)
    over = [i for i, v in enumerate(loc) if v > a.blocco]
    s_mean, s_min = sum(ssim) / len(ssim), min(ssim)
    p_mean = sum(psnr) / len(psnr) if psnr else 0
    img_ok = not over and s_mean >= a.ssim_media
    print(f"  blocco più diverso: {max(loc):.1f} livelli (soglia {a.blocco:g}); fotogrammi diversi: {len(over)} su {len(loc)}"
          + (f" (da {over[0] / fps:.2f} s a {over[-1] / fps:.2f} s)" if over else ""))
    print(f"  SSIM media {s_mean:.4f} (soglia {a.ssim_media}), peggiore {s_min:.4f}, PSNR medio {p_mean:.1f} dB")
    hdr = va.get("color_transfer") in ("arib-std-b67", "smpte2084")
    worst = sorted(range(len(loc)), key=lambda i: -loc[i])[:5]
    for old in out.glob("peggiore_*.jpg"):
        old.unlink()
    for rank, i in enumerate(worst, 1):
        side_by_side(prod, appr, i / fps, out / f"peggiore_{rank}_{i / fps:06.2f}s.jpg", hdr)
    print(f"  i 5 fotogrammi più diversi (prodotto a sinistra, approvato a destra): {out}/peggiore_*.jpg")
    report["immagine"] = {"blocco_max": max(loc), "fotogrammi_diversi": len(over),
                          "secondi_diversi": [round(i / fps, 2) for i in over[:200]],
                          "ssim_media": s_mean, "ssim_min": s_min, "psnr_medio": p_mean,
                          "peggiori_s": [round(i / fps, 2) for i in worst], "ok": img_ok}

    # 3. audio
    (lp, pp), (la, pa) = loudness(prod), loudness(appr)
    corr, lag_ms = audio_similarity(prod, appr)
    aud_ok = abs(lp - la) <= a.lu and (corr is None or corr >= a.corr_audio)
    print(f"  audio: {lp:.1f} vs {la:.1f} LUFS, picco {pp:.1f} vs {pa:.1f} dBFS"
          + (f", correlazione {corr:.4f} (sfasamento {lag_ms:+.0f} ms)" if corr is not None else ""))
    report["audio"] = {"lufs": [lp, la], "picco": [pp, pa], "correlazione": corr, "sfasamento_ms": lag_ms, "ok": aud_ok}

    esito = "EQUIVALENTE" if img_ok and aud_ok and frames_ok else "DA GUARDARE"
    report["esito"] = esito
    (out / "report.json").write_text(json.dumps(report, indent=1, ensure_ascii=False, default=str))
    print(f"\nESITO: {esito}" + ("" if esito == "EQUIVALENTE" else " (guardare i fotogrammi affiancati e ascoltare)"))
    print(f"Report: {out / 'report.json'}")
    return 0 if esito == "EQUIVALENTE" else 1


if __name__ == "__main__":
    sys.exit(main())
