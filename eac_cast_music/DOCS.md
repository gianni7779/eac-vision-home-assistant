# EAC Cast Musica

## Uso

**Senza login:** da telefono, PC o browser di casa apri `http://IP-di-Home-Assistant:8800` (es. `http://192.168.1.10:8800`). Funziona solo dalla rete di casa: le richieste da internet vengono rifiutate. La porta si cambia in **Configurazione → Rete** dell'app.

In alternativa apri **EAC Musica** nella barra laterale di Home Assistant sul telefono o computer. Per ascoltare nel browser scegli un brano nella lista o premi **Riproduci casuale**. Dopo un brano scelto manualmente, gli altri proseguono in ordine casuale. Il cursore cambia posizione; il volume controlla il browser corrente.

Premi **Aggiungi musica** per selezionare singoli file, uno ZIP di canzoni (viene estratto sul server) o un'intera cartella. Per la playlist consegnata insieme all'app, dal computer scegli la cartella `C:\Musica\playlist`. Puoi anche caricare direttamente lo ZIP dei 128 brani. L'upload copia i file al server Home Assistant, uno alla volta; lascia aperta la pagina fino al completamento. Le sottocartelle vengono conservate. Un file nuovo con lo stesso percorso sostituisce quello precedente.

Puoi aggiungere brani anche copiandoli nella cartella `media/eac_cast_music` tramite la condivisione di rete di Home Assistant. Dopo la copia premi **Aggiorna elenco**. La musica rimane disponibile dopo il riavvio e dopo gli aggiornamenti dell'app.

## Installazione

Richiede Home Assistant OS, con supporto alle app. Aggiungi `https://github.com/gianni7779/eac-vision-home-assistant` dai **Repository** dello Store delle app, oppure aggiorna lo Store se usi già EAC Vision. Installa **EAC Cast Musica** e premi **Avvia**. I brani non sono nel repository: carica la cartella dalla pagina o copiali in `media/eac_cast_music`.

Per l'installazione locale alternativa, installa **Samba share** o **Terminal & SSH** per accedere alle cartelle. Copia la directory `eac_cast_music` in `local_apps`; deve risultare `local_apps/eac_cast_music/config.yaml`. In versioni precedenti la cartella può apparire come `addons`. Apri **Impostazioni → App → Installa app**, scegli **Controlla aggiornamenti** dal menu, apri la sezione **App locali**, installa e avvia l'app.

## Privacy e rete

Il server accetta richieste solo da indirizzi della rete locale (192.168.x.x, 10.x.x.x, 172.16-31.x.x) e dal proxy Ingress di Home Assistant. Sulla porta 8800 non c'è login: chiunque sia collegato al tuo Wi-Fi può aprirla. Non fare l'inoltro della porta 8800 sul router. Per tenerla solo nella rete di casa, configura Home Assistant senza accesso remoto o inoltro delle porte sul router. L'app compare nella barra laterale agli amministratori.

## Problemi comuni

- **Non appaiono canzoni:** verifica che gli MP3 siano dentro `media/eac_cast_music`, oppure caricali dalla pagina, poi premi **Aggiorna elenco**.
- **L'upload si interrompe:** lascia la pagina aperta, controlla spazio libero sul server e riprova i file mancanti. I file già completati restano disponibili.
- **La copertina non appare:** il file potrebbe non contenere un'immagine incorporata; il brano resta riproducibile.
- **Il brano non parte:** usa MP3 per la compatibilità più ampia. Alcuni browser non supportano tutti i formati audio.
- **La pagina non si apre:** avvia l'app e controlla i log di EAC Cast Musica. Il suo pannello si apre solo tramite Home Assistant.
