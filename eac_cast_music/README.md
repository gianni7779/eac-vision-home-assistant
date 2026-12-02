# EAC Cast Musica per Home Assistant

Lettore personale per i brani salvati su Home Assistant. L'audio suona nel browser che apre l'app. La pagina mantiene i colori e la schermata di riproduzione di EAC Cast, con copertina, lista selezionabile, ricerca e riproduzione casuale.

I brani si caricano dalla pagina **Aggiungi musica** oppure si copiano nella cartella Media `eac_cast_music` di Home Assistant. L'app non trasmette audio dal telefono e non usa la Fire Stick.

## Installazione da link

In Home Assistant OS apri **Impostazioni → App → Installa app → Repository** e aggiungi `https://github.com/gianni7779/eac-vision-home-assistant`. Se usi già EAC Vision, il repository è già aggiunto: aggiorna l'elenco delle app. Installa **EAC Cast Musica**, avviala e attiva **Mostra nella barra laterale**.

I 128 MP3 iniziali non vengono pubblicati su GitHub. Dal computer apri la pagina **Aggiungi musica → Seleziona cartella** e scegli `C:\Musica\playlist`, oppure copia i brani nella cartella Media `eac_cast_music` di Home Assistant.

## Installazione locale alternativa

Questa cartella `eac_cast_music` è una **app locale di Home Assistant OS**. Copiala nella cartella `local_apps` di Home Assistant usando Samba share o Terminal & SSH. Poi apri **Impostazioni → App → Installa app → Controlla aggiornamenti**, installa **EAC Cast Musica** e avviala. Attiva **Mostra nella barra laterale** per aprirla facilmente dal browser.

Per avere subito la playlist iniziale, estrai i 128 MP3 nella cartella `media/eac_cast_music` di Home Assistant, mantenendo le sottocartelle degli artisti. Se questa cartella non esiste, creala. Usa **Aggiorna elenco** nella pagina quando finisce la copia.

## Accesso

La pagina usa Ingress: l'accesso richiede l'account Home Assistant. Nessuna porta del lettore è pubblicata sulla rete. Per l'uso solo in rete locale, apri Home Assistant dal suo indirizzo locale e mantieni l'accesso remoto di Home Assistant disattivato.

I file musicali restano in `/media/eac_cast_music` sul server. L'app accetta MP3, M4A, AAC, OGG, WAV e FLAC; i formati effettivamente riproducibili dipendono dal browser. Supporta Raspberry Pi 4 a 64 bit e sistemi x64 con Home Assistant OS.

Consulta [DOCS.md](DOCS.md) per i dettagli e la risoluzione dei problemi.
