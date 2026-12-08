# M1 – Motore sul server

Obiettivo (SPEC_WEBAPP.md §5): installare il server e far girare la pipeline del kit da riga di comando su un video
di prova, con un output uguale a quello approvato.

## 1. Cosa serve
- Un server **Ubuntu 24.04 LTS x86_64** appena installato, accesso SSH come root o con sudo.
  Taglia indicata dalla specifica: 8+ core, 32 GB di RAM, disco da 500 GB in su. ARM non va bene: Chrome for Testing,
  usato da HyperFrames, non esiste per ARM Linux.
- I due zip del kit: `kit-montaggio-reel.zip` e `kit-asset-pesanti.zip`.
- La chiave API di ElevenLabs, con un piano a pagamento per il lavoro commerciale.
- Uscita verso internet su questi host: archive.ubuntu.com, nodejs.org, registry.npmjs.org, pypi.org,
  files.pythonhosted.org, github.com (modelli), storage.googleapis.com (Chrome), fonts.googleapis.com e
  fonts.gstatic.com (font Poppins e Inter), cdn.jsdelivr.net (GSAP), api.elevenlabs.io.
  Gli ultimi quattro servono **a ogni render**, non solo durante l'installazione: vedi §6.

## 2. Installazione
```bash
git clone https://github.com/Aagencymarketing/reel-studio.git
cd reel-studio
sudo bash server/install.sh --kit ~/kit-montaggio-reel.zip --kit ~/kit-asset-pesanti.zip
```
Con `--firewall` l'installazione chiude anche tutte le porte in ingresso tranne SSH: il motore non espone porte (§2 della specifica).

Poi inserire la chiave ElevenLabs in `/etc/reel-engine/secrets.env` e lanciare la verifica:
```bash
sudo bash /opt/reel-engine/tools/verify.sh
```
La verifica controlla le versioni, l'integrità del kit (checksum di `kit.json`) e la chiave. Poi fa girare tutta la
pipeline su un grezzo sintetico 4K HDR: trascrizione e seconda trascrizione sono già in cache, quindi nessuna API a
pagamento viene chiamata. Alla fine salva tre fotogrammi da guardare a occhio in `/opt/reel-engine/kit/work/_prova_motore/verifica/`.

### Cosa installa e perché
| Componente | Versione | Perché questa |
|---|---|---|
| FFmpeg | 6.1.1 di Ubuntu 24.04, bloccato con `apt-mark hold` | il kit chiede "FFmpeg 6+ con `zscale`": questa ha `zscale` e `libx265`. Bloccandola, un aggiornamento automatico non cambia l'output senza avvisare |
| Node.js | 22.23.5 (tarball ufficiale con checksum) | è la versione dell'ambiente cloud in cui ho preparato e provato il motore |
| HyperFrames | 0.9.81 + dipendenze bloccate da `package-lock.json` | `reel.py` chiama `npx -y hyperframes@0.9.81`: npx trova l'installazione nel kit e non scarica nulla |
| Chrome headless | 158.0.8127.36 | quello che HyperFrames 0.9.81 gestisce da solo (`hyperframes browser ensure`) |
| Python | 3.12 di Ubuntu, virtualenv con versioni bloccate (`server/requirements.lock.txt`) | il kit chiede 3.10+ |
| Modelli | rembg `isnet-general-use` (foto prodotto), Robust Video Matting (dal kit, con checksum) | scaricati durante l'installazione, non al primo lavoro |
| Font | Poppins e Inter in cache, DejaVu di sistema | vedi §6 |

Struttura sul server:
```
/opt/reel-engine/kit/        il kit (pipeline/, config/, assets/, esempi/) + input/ work/ output/
/opt/reel-engine/venv/       Python
/opt/reel-engine/home/       home dell'utente "reel" (cache di HyperFrames: Chrome e font)
/opt/reel-engine/tools/      verify.sh, selftest.py, compare_output.py
/opt/reel-engine/VERSIONS.txt  versioni registrate all'installazione
/etc/reel-engine/secrets.env   chiavi API (leggibili solo da root e dall'utente reel)
/usr/local/bin/reel          lancia un comando del motore con l'utente, la cartella e l'ambiente giusti
```

## 3. Usare il motore a mano (come nel README del kit)
```bash
sudo cp ~/NOME.mov /opt/reel-engine/kit/input/ && sudo chown reel: /opt/reel-engine/kit/input/NOME.mov
sudo reel python3 pipeline/reel.py input/NOME.mov --until plan
sudo reel python3 pipeline/index_transcript.py NOME
# ... editor AI -> work/NOME/edits.json ...
sudo reel python3 pipeline/reel.py input/NOME.mov --until compose
sudo reel python3 pipeline/review.py NOME
sudo reel python3 pipeline/reel.py input/NOME.mov          # master -> output/NOME_final.mp4
```

## 4. Il confronto con un video approvato (accettazione di M1)
Per confrontare in modo onesto servono **tre file dello stesso video approvato**:
1. il grezzo originale (`.mov` dell'iPhone);
2. il video finale approvato (`NOME_final.mp4`);
3. la cartella `work/NOME/` della sessione in cui è stato approvato, o almeno `words.json` ed `edits.json` finali.

Perché serve `words.json`: gli indici di `edits.json` si riferiscono alle parole di **quella** trascrizione. Una nuova
chiamata a ElevenLabs può dividere le parole in modo leggermente diverso, e allora i tagli cadrebbero nei punti
sbagliati. Con la trascrizione originale il confronto misura il motore: taglio, composizione e render. Non misura
la variabilità della trascrizione.

```bash
sudo install -o reel -g reel -m 0640 NOME.mov /opt/reel-engine/kit/input/
sudo install -d -o reel -g reel /opt/reel-engine/kit/work/NOME
sudo install -o reel -g reel -m 0640 words.json edits.json /opt/reel-engine/kit/work/NOME/
# se il video approvato aveva musica (mix.m4a) o grafiche dietro le persone (matte.mkv), rifarli:
sudo reel python3 pipeline/reel.py input/NOME.mov --until compose
sudo reel python3 pipeline/matte.py NOME          # solo se edits.json ha "graphics_behind": true
sudo reel python3 pipeline/mix_music.py NOME      # solo se edits.json ha "music"
sudo reel python3 pipeline/reel.py input/NOME.mov
sudo reel python3 /opt/reel-engine/tools/compare_output.py output/NOME_final.mp4 /percorso/NOME_final_approvato.mp4
```
Esiti di `compare_output.py`:
- **IDENTICO**: stessi byte;
- **EQUIVALENTE**: stessi parametri tecnici (risoluzione, HDR, codec, fps) e stesso numero di fotogrammi. In più,
  nessun fotogramma con differenze locali visibili, SSIM media ≥ 0,98, volume entro 0,5 LU e correlazione audio ≥ 0,99;
- **DA GUARDARE**: parametri uguali ma qualche fotogramma diverso. Il report dice in quali secondi e salva i 5
  fotogrammi più diversi affiancati (prodotto a sinistra, approvato a destra);
- **DIVERSO**: parametri o tagli diversi.

Come si decide se un fotogramma è "diverso": il criterio principale è **locale**. Ogni fotogramma viene diviso in
blocchi di 16×16 pixel; se anche un solo blocco cambia in media più di 12 livelli su 255, il fotogramma conta come
diverso. L'SSIM da solo non basta perché fa una media su tutto il fotogramma: con una sola lettera sbagliata in un
sottotitolo il fotogramma peggiore resta a SSIM 0,9938, e sarebbe passato. Con i blocchi la separazione è netta:

| Prova (video di prova pieno di dettagli) | Blocco più diverso | SSIM peggiore | Esito |
|---|---|---|---|
| stesso video ricodificato (solo rumore di compressione) | 4,8 | – | EQUIVALENTE |
| una lettera diversa in un sottotitolo ("moto"/"moro", 1 secondo) | 59,4, solo sui 31 fotogrammi giusti (1,00–2,00 s) | 0,9938 | DA GUARDARE |
| riquadro bianco grande per 1 secondo | 225,8, solo sui 31 fotogrammi giusti | 0,958 | DA GUARDARE |
| risoluzione diversa | – | – | DIVERSO |

Perché non si pretende "identico bit per bit": x265 e Chrome possono produrre byte diversi su processori diversi
anche con versioni identiche. Le soglie sono un punto di partenza: il primo confronto vero serve anche a tararle.

Uno solo dei video del kit copre quasi tutto il motore: l'esempio **05** (Ragazzi della Verdura), con grafiche,
grafiche dietro le persone, musica e schermate di enfasi. L'esempio 01 copre il formato più usato (confronto moto,
titolo, foto). L'ideale è confrontarli entrambi.

## 5. Prova senza server (container)
Prima di comprare il server si può provare tutto su qualsiasi macchina con Docker:
```bash
bash server/test/test-in-docker.sh kit-montaggio-reel.zip kit-asset-pesanti.zip
```

## 6. Cose da sapere (rischi trovati leggendo il kit)
1. **`fontfit.py` era legato a root.** Leggeva i font da `/root/.cache/hyperframes/fonts`. Sul server il motore gira
   con un utente dedicato: senza correzione, le grafiche §12 (Inter) userebbero una stima delle larghezze invece del font
   vero, **senza alcun errore**. `install.sh` corregge quella riga in modo che, lanciato come root, il percorso resti
   identico (originale salvato in `fontfit.py.orig`). La stessa correzione va fatta anche nel kit sorgente.
2. **Il primo video dopo l'installazione sarebbe stato diverso dai successivi.** Finché HyperFrames non ha scaricato
   Inter, `fontfit.py` usa la stima. `install.sh` precarica Poppins e Inter con un render di prova.
3. **Ogni render dipende da internet.** GSAP arriva da cdn.jsdelivr.net, Poppins e Inter da Google Fonts. Se uno dei due
   non risponde, il render fallisce o cambia font. Miglioramento consigliato per M2: servire GSAP e font in locale.
   È una modifica al kit, quindi da approvare.
4. **Il sandbox di Chrome**: su Ubuntu 24.04 gli utenti non root non possono creare namespace, quindi HyperFrames
   avvia Chrome senza sandbox, con un avviso. È accettabile perché Chrome apre solo pagine generate dalla pipeline;
   va rivisto se un giorno entreranno pagine esterne.
