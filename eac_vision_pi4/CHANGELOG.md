# Novità

## 0.5.23

- Nella schermata Registrazioni di HA/web compare l'elenco dei singoli movimenti ONVIF: toccandone uno si apre il filmato circa 5 secondi prima del rilevamento.

## 0.5.22

- I marker colorati della timeline registrazioni nella dashboard HA/web sono cliccabili e aprono direttamente l'orario del movimento.
- La riproduzione web precarica il clip successivo per ridurre il nero durante il passaggio tra segmenti.

## 0.5.21

- Aggiunta dashboard web EAC Vision diretta nella rete locale su porta 8099, protetta dal codice delle app e senza passare dall'interfaccia di Home Assistant.
- Nelle registrazioni è possibile inserire l'orario preciso fino ai secondi.

## 0.5.20

- Riparazione audio più prudente: le EZVIZ azzerano l'audio quando c'è silenzio, quindi la
  telecamera viene riavviata solo se non arriva nessun suono per 8 ore di fila (max 1 volta al giorno).

## 0.5.19

- **Audio riparato da solo.** Ogni 10 minuti il registratore ascolta ogni telecamera: se una manda
  solo silenzio digitale per mezz'ora (capita con le EZVIZ H8c appena accese), accende il microfono
  EZVIZ se era spento e riavvia la telecamera, al massimo una volta ogni 12 ore. Un posto
  silenzioso di notte non conta come guasto.

## 0.5.18

- Impostazioni telecamera più pulite: nascosti tergicristallo, autofocus e data/ora che ONVIF crea anche
  per le telecamere che non li hanno; "Riavvia la telecamera" sempre disponibile (utile se una
  telecamera nuova manda audio muto: dopo il riavvio l'audio torna).

## 0.5.17

- **PTZ senza ritardo.** Con l'account EZVIZ di Home Assistant la telecamera parte quando premi
  e si ferma appena lasci (prima faceva un passo alla volta e continuava dopo il rilascio).
- Diagnostica per l'assistenza (flussi audio delle telecamere).

## 0.5.16

- **Comandi della telecamera anche nel pannello web.** Aprendo una telecamera dal pannello
  EAC Vision di Home Assistant ci sono i tasti PTZ (frecce da tenere premute), Faretto, Sirena
  e Impostazioni (tutte le opzioni EZVIZ/ONVIF: segui il movimento, luce di stato...).

## 0.5.15

- **Comandi delle telecamere nelle app (EZVIZ e ONVIF tramite Home Assistant).** Se in
  Home Assistant c'è l'integrazione EZVIZ, le app mostrano i tasti Sirena, Faretto e PTZ
  della telecamera. Ogni telecamera ha anche la pagina Impostazioni con tutti gli interruttori,
  selettori e numeri di Home Assistant (segui il movimento, luce di stato, infrarossi, privacy,
  modalità allarme...). Il dispositivo EZVIZ viene abbinato da solo (dispositivo, MAC, numero
  di serie o nome); se serve si sceglie a mano nella scheda della telecamera.
- **Parla.** Se la telecamera accetta l'audio di ritorno (ONVIF backchannel), le app
  inviano il messaggio vocale registrato tenendo premuto il tasto.

## 0.5.14

- Pannello con lo stile EAC: stessi colori, caratteri (Sora e Inter, inclusi
  nell'app, nessun collegamento esterno) e pulsanti del sito eactechnologies.it.
- Se il servizio non risponde, l'avviso mostra un messaggio breve invece del
  codice della pagina di errore.

## 0.5.13

- Il proxy HLS riprova un segmento se go2rtc restituisce un errore temporaneo,
  per ridurre video neri e blocchi nelle app mobili.

## 0.5.12

- Le nuove clip MP4 hanno l'indice all'inizio e non generano una lista di modifica audio errata.
  Le registrazioni vecchie con audio non riproducibile vengono riparate a richiesta, senza
  ricodificare il video. La conversione video a richiesta usa meno thread sul Raspberry Pi.

## 0.5.11

- La conversione H.264 delle registrazioni vecchie ora riprova con un metodo di scorta e,
  se fallisce, scrive nel registro dell'add-on l'errore esatto di ffmpeg.

## 0.5.10

- Le registrazioni si possono vedere anche sui dispositivi che non decodificano il codec
  della telecamera: le app chiedono la versione convertita in H.264 con il parametro conv.

## 0.5.9

- Corretta l'etichetta della versione mostrata alle app e alla pagina web (riportava 0.5.7).

## 0.5.8

- Nuova opzione «Latenza camere» nella configurazione dell'add-on (0–30 secondi): le app mostrano nelle registrazioni l'orario vero dei fotogrammi, allineato all'orologio a schermo delle telecamere, e gli eventi si aprono nel punto giusto.
- Le registrazioni hanno l'indice MP4 all'inizio del file (faststart): la riproduzione su Android parte subito.
- Nella pagina web un avviso in basso a destra segnala il movimento di una telecamera con la sua foto; lo tocchi e si apre il live. Si attiva e disattiva nelle Impostazioni di riproduzione.

## 0.5.7

- La vista Telecamere permette di riordinare le camere con trascinamento su PC oppure toccando camera e posizione. L'ordine resta salvato e viene restituito anche alle app collegate.

## 0.5.6

- I file H.265 marcati `hev1` vengono preparati come `hvc1` quando si aprono le registrazioni su iPhone. Il video non viene ricodificato: una sola preparazione per file, con cache limitata a 96 MB per contenere il lavoro sul Raspberry Pi 4.

## 0.5.5

- Movimento ONVIF attivabile per ogni camera nelle impostazioni; le nuove camere partono con il rilevamento disattivato, mentre la registrazione H24 resta indipendente.
- Le notifiche Companion contengono il collegamento al live della camera per EAC Vision iPhone 1.2.3.
- Le nuove registrazioni si chiudono circa ogni minuto. Le impostazioni indicano la presenza della traccia audio nell'ultimo file completato. Ridotte le scansioni del NAS per spazio usato e pulizia.

## 0.5.2

- La barra delle registrazioni indica in grigio i movimenti segnalati dal sensore ONVIF di Home Assistant. I dati sono disponibili anche alle app tramite `/eacnvr/events?cam=...&day=...`.
- Il registro dei movimenti viene pulito secondo i giorni di conservazione configurati. Questa edizione non classifica persone, animali o veicoli: i colori per categoria sono disponibili nell'edizione AI per mini PC.

## 0.5.1

- Aggiunto il flusso HLS/TS come alternativa al formato fMP4 per i client iPhone con camere H.264.

## 0.5.0

- Conservazione iniziale di 3 giorni, pulizia ogni 5 minuti e cancellazione dei video più vecchi quando l'archivio raggiunge il limite o scende sotto la riserva di spazio libero.
- Impostazioni con spazio occupato dalle registrazioni, memoria e CPU usate dal servizio.
- Codice client breve generato automaticamente o personalizzabile (12-64 caratteri).
- Interruttore per nascondere il nome delle telecamere nella griglia live.
- Anteprima video con orario durante il trascinamento della timeline delle registrazioni; il lettore principale passa alla nuova ora quando rilasci.
- Live HLS/fMP4 protetto dal codice client per il lettore iPhone.

## 0.4.0

- Griglia live senza ritaglio o deformazioni: il fotogramma completo conserva le proporzioni originali. Le righe incomplete restano centrate e i riquadri hanno dimensioni uniformi.
- Clic su una telecamera per aprire la vista singola con audio, passaggio tra camere, schermo intero, ricollegamento e accesso alle registrazioni della camera scelta.
- Indicazioni nelle impostazioni per collegarsi fuori casa tramite Tailscale o tramite un proxy HTTPS dedicato quando si usa DuckDNS.

## 0.3.0

- Nuova navigazione con menu laterale su PC e barra inferiore sugli schermi stretti. La vista telecamere resta a schermo pieno e mostra i comandi al passaggio del mouse.
- Schermata Registrazioni con barra delle 24 ore, ore disponibili, ricerca nell'orario scelto e passaggio automatico al video successivo.
- Stato del sistema e impostazioni della vista Principale più chiari.
- Nome **EAC Vision Home Assistant** e icona dell'app. Compatibile con Raspberry Pi 4 a 64 bit e mini PC x64.
- Corretto l'archivio quando una registrazione attraversa la mezzanotte: viene escluso solo il file ancora in scrittura.
