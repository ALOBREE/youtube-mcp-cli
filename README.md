# YouTube MCP + CLI

Poveži vlastiti YouTube kanal sa ChatGPT-om ili Codexom. Kroz 22 MCP alata možeš analizirati gledanost i zadržavanje publike, pregledati komentare i plejliste, pripremiti izmjene naslova, naslovnica i titlova te poslati privatni video.

**[Preuzmi ZIP](https://github.com/ALOBREE/youtube-mcp-cli/archive/refs/heads/main.zip)** · [Uputstvo u PDF-u](YouTube-MCP-Uputstvo.pdf) · [Poruka za instalaciju](POCNI-OVDJE.txt)

## Pokretanje u ChatGPT-u

1. Preuzmi ZIP i priloži ga u novom razgovoru u režimu Work ili Codex s pristupom alatu Sites.
2. Kopiraj poruku iz [POCNI-OVDJE.txt](POCNI-OVDJE.txt). Ona vodi kroz postavljanje privatnog dodatka na tvom nalogu.
3. Kada dobiješ adresu svog privatnog Site projekta, prati [uputstvo](YouTube-MCP-Uputstvo.pdf) za Google Cloud i izbor kanala. [Tehnički koraci za Sites](INSTALACIJA.md) nalaze se u istom paketu.

**Google OAuth JSON odaberi samo na vlastitoj privatnoj stranici.** Čuvaj tajne i tokene izvan repozitorijuma i razgovora. Počni s dozvolama za čitanje. Za izmjene kanala posebno uključi upravljanje.

Za prvi test izaberi svoj dodatak u novom razgovoru i napiši

> Provjeri koji je YouTube kanal povezan. Prikaži njegov ID i pet posljednjih videa sa brojem pregleda. Nemoj ništa mijenjati.

## Lokalno korištenje u Codexu ili drugom MCP klijentu

1. Instaliraj [Node.js](https://nodejs.org/en/download) 22 ili noviji, raspakuj projekat u trajni folder i otvori terminal u folderu u kojem se nalazi package.json. Node koristi samo ugrađene module. Nema dodatnih zavisnosti.
2. Napravi [Google Cloud projekat](https://console.cloud.google.com/projectcreate). U istom projektu aktiviraj [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com) i [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com).
3. Za sopstveni nalog možeš koristiti [Personal](https://console.cloud.google.com/auth/overview/personal) ako je ponuđen. Kod External u režimu Testing dodaj svoju adresu u [Test users](https://console.cloud.google.com/auth/audience). Google u tom režimu za YouTube dozvole traži novu prijavu nakon sedam dana. Dozvole za čitanje su youtube.readonly i yt-analytics.readonly. Za izmjene se dodaju youtube.force-ssl i youtube.upload.
4. Napravi **zaseban [OAuth klijent](https://console.cloud.google.com/auth/clients/create) tipa Desktop app**. Označi da se koristi za AI agenta ako je ponuđeno i koristićeš ga iz MCP klijenta. Sačuvaj JSON izvan projekta. Nemoj koristiti JSON tipa Web application sa privatne stranice. Lokalna prijava sama privremeno otvara 127.0.0.1 sa slučajno izabranim portom. Ne unosi povratnu adresu ručno.
5. Pokreni sljedeće komande. Putanju do JSON fajla zamijeni stvarnom putanjom. Na Windowsu to može biti npr. "C:\Users\Ime\Downloads\desktop.json". U prijavi izaberi Google nalog i YouTube kanal. Uporedi ime i ID sa svojim kanalom.

```sh
node --version
node --test
node src/local.mjs login "/putanja/do/desktop.json"
node src/local.mjs status
node src/local.mjs call yt_channel
node src/local.mjs call yt_videos '{"limit":5}'
node src/local.mjs call yt_analytics '{"by":"video","limit":10}'
node src/local.mjs config
```

Ako se browser ne otvori, dodaj `--manual` na kraj login komande i otvori prikazani link na istom računaru. Za naknadno uključivanje izmjena ponovi login s opcijom `--manage`. Za Windows PowerShell koji uklanja navodnike iz JSON argumenata, za prvi test koristi `node src/local.mjs call yt_videos` bez dodatnih parametara.

## Dodavanje u MCP klijent

- **Codex** – iz izlaza komande `config` prekopiraj samo odjeljak od [mcp_servers.youtube] do kraja pripadajućih postavki u ~/.codex/config.toml. Sačuvaj postojeće postavke. Ako već postoji taj odjeljak, promijeni naziv novog u [mcp_servers.moj_youtube]. Ponovo pokreni Codex i probaj upit „Prikaži moj kanal i posljednjih pet videa, bez izmjena.“ Alternativno, registruj ga jednom sa `codex mcp add moj_youtube -- node "/apsolutna/putanja/YouTube-MCP-CLI/src/local.mjs" mcp`. Provjeri sa `codex mcp list`. [Dokumentacija](https://developers.openai.com/codex/mcp/).
- **Klijent s JSON konfiguracijom** – iz istog izlaza prekopiraj odgovarajući objekat pod mcpServers u postavke klijenta. Ako u njima postoje drugi serveri, dodaj youtube uz njih. Nakon premještanja foldera ponovi config.
- **Prilozi** – kopiraj samo fajlove za uvoz u ~/.youtube-mcp-cli/inbox. Pozovi `node src/local.mjs call yt_import_file '{"file":"titlovi.srt"}'`. U odgovoru dobijaš fileId za prijedlog. Ne stavljaj OAuth podatke u inbox.
- **Prekid veze** – `node src/local.mjs logout` uklanja sačuvanu prijavu i traži opoziv dozvole. Provjeri [Google veze](https://myaccount.google.com/connections). Opoziv može uticati na druge klijente istog Google projekta. Fajlovi i istorija ostaju u lokalnom folderu. Za potpuno uklanjanje nakon odjave ukloni MCP iz postavki i obriši samo svoj namjenski folder sa podacima ako ti više ne trebaju.
- **Privatnost** – lokalna verzija koristi obične fajlove s ograničenim pristupom u ~/.youtube-mcp-cli. Zaštiti računar i ne dijeli taj folder. Promjenljiva YT_MCP_HOME bira zaseban folder. Ako je koristiš, postavi je i prilikom prijave i u MCP konfiguraciji. Ne koristi sinhronizovani ili dijeljeni folder za tajne. Site i lokalna verzija imaju odvojene prijave.

## Alati

| Funkcija | Nazivi |
| --- | --- |
| Veza i sadržaj | yt_status, yt_channel, yt_videos, yt_video |
| Analitika | yt_analytics, yt_retention, yt_compare_retention |
| Diskusija | yt_comments, yt_replies |
| Plejliste | yt_playlists, yt_playlist_videos |
| Privatni fajlovi | yt_files, yt_import_file, yt_import_chunk |
| Priprema promjena | yt_prepare_metadata, yt_prepare_thumbnail, yt_prepare_captions, yt_prepare_playlist, yt_prepare_reply, yt_prepare_upload |
| Primjena i nastavak | yt_apply_change, yt_continue_upload |

Sve parametre vraća `node src/local.mjs tools`. Za izradu prijedloga pozovi npr. yt_prepare_metadata sa videoId i title. Pokaži korisniku preview. Za izvršenje je potrebno uključeno upravljanje i izričita saglasnost vlasnika. Tek tada klijent prosljeđuje tačan objekat apply u yt_apply_change, u roku od 30 minuta. Svaki prijedlog važi jednom. Ako je ishod nejasan, provjeri YouTube Studio prije novog pokušaja. Za video sa dobijenim jobId koristi yt_continue_upload dok ne dobiješ done=true. Novi video ostaje privatan.

Ova prenosiva izvedba ima 22 MCP alata za pojedinačne radnje. Ne sadrži podatke ranijeg kanala ili njegov poseban paket grupnih izmjena. Limit uvoza je 512 MiB po videu, 8 MiB po slici i 2 MiB po fajlu sa titlovima. Za veće fajlove koristi YouTube Studio. Ako direktan prilog iz ChatGPT-a nije dostupan, koristi odjeljak Privatni fajlovi na svojoj privatnoj stranici i kopiraj fileId.

## Izvori i provjera

- [Google Auth Platform i Personal](https://support.google.com/cloud/answer/15544987), [testni korisnici](https://support.google.com/cloud/answer/15549945)
- [Google prijava za web](https://developers.google.com/identity/protocols/oauth2/web-server), [lokalna prijava](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Dozvole u YouTube Studiju](https://support.google.com/youtube/answer/9367690), [YouTube Data API](https://developers.google.com/youtube/v3), [Analytics](https://developers.google.com/youtube/analytics/reference/reports/query)
- [OpenAI alati i prilozi](https://developers.openai.com/apps-sdk/reference/)

Testovi su lokalni i koriste simulirane odgovore. Stvarna Google prijava, dozvole, dostupnost dodatka i kvote provjeravaju se u ličnoj instalaciji.
