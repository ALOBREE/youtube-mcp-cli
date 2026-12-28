# Uputstvo za postavljanje na ChatGPT Sites

Ovo uputstvo se odnosi na osobu koja pokreće vlastiti, privatni projekat ili njenog agenta. Jedan vlasnik, jedan kanal. Namijenjeno je novoj instalaciji. U arhivi nema identiteta ranijeg Site projekta.

## Redoslijed

1. Raspakuj paket i pregledaj kod. Koristi Node.js 22 ili noviji. Iz korijena pokreni `node --test`. Ne treba instalirati pakete. Testovi koriste simulirane odgovore. Prekini objavu ako testovi ne prođu.
2. Kroz Sites registruj **novi privatni Site** sa pristupom samo za vlasnika. Potreban je Cloudflare Worker ES module s R2 i MCP podrškom. Zadrži pravi novi project_id i podatke o novom repozitorijumu. Ako nalog nema Sites ili ovaj tip hostinga, reci korisniku šta nedostaje. Lokalni MCP je opisan u README-u.
3. U prazni radni direktorijum novog Site projekta prenesi package.json, .gitignore, src/, site/ i test/. Zadrži strukturu. Ako okruženje koristi standardni Sites helper, postavi novi project_id pomoću set-project-id.mjs bez static opcije. Paket ima svoj build. Nemoj pokretati build koji generiše prazan starter preko ovog Workera.
4. Generiši 32 slučajna bajta sigurnim generatorom i pretvori ih u 64 heksadecimalna znaka. Vrijednost proslijedi direktno, bez prikaza u poruci ili dnevniku, kroz Sites update_environment_variables za taj novi projekat kao YT_STORE_KEY uz is_secret=true. Uradi to prije prvog deploya. **Zadrži isti ključ za naredne verzije** jer se njime štite sačuvani podaci. Ne upisuj ključ u kod, manifest, Git, terminalsku naredbu ili uputstvo. Ako tajnu nije moguće postaviti sigurno, stani prije objave.
5. U korijenu novog projekta izvrši `node site/build.mjs NOVI_PROJECT_ID` sa stvarnim ID-jem iz koraka 2. Ako je identitet već upisan u .openai/hosting.json, dovoljna je komanda `node site/build.mjs`. Ona napravi .openai/hosting.json i dist/.openai/hosting.json sa capabilities ["mcp"], r2 "BUCKET", d1 null i bez polja static. Samostalni modul je dist/server/index.js. Njegov podrazumijevani izvoz ima fetch(request, env). Ne treba D1, npm install, API ključ za OpenAI ni javni domen.
6. Ponovi `node --test` i `node --check dist/server/index.js`. Kroz standardni Sites postupak sinhronizuj novi repozitorijum, spakuj taj build i objavi ga samo za vlasnika. Za Sites workflow koristi komande ["node","site/build.mjs"] i ["node","--check","dist/server/index.js"] ako još nisu izvršene. Kad je okruženje već pokrenulo privatnu objavu na push, provjeri status tog deploya bez dvostruke objave.
7. Sačekaj uspješnu objavu i pozovi get_site uz include_mcp_connection=true. Provjeri da je pristup samo za vlasnika, da postoji current_live_url i da je dostupan MCP dodatak. Ako nedostaje korisniku, ponudi povezivanje generisanog dodatka iz mcp_connection.plugin_id. Dodatak treba da bude dostupan u Plugins → Personal → Created by you. Ne kreiraj drugi konektor preko iste adrese.
8. Predaj vlasniku current_live_url i tačnu adresu oblika **isti HTTPS origin + /google/return**. Prvi test je yt_status. Očekivano je connected=false dok korisnik na toj privatnoj stranici ne izabere vlastiti Web application JSON i odobri pristup Googleu. Ako se dodatak još ne vidi, otvori novi razgovor. Ne traži JSON, Client secret, token ili Google lozinku u chatu. Provjeri status, kanal i pet videa kad vlasnik potvrdi prijavu.

## Provjera funkcionalnosti

- POST /mcp podržava server/discover, initialize, tools/list i tools/call. Otkrivanje alata ne čita korisničke podatke. Pozivi alata traže identitet koji izdaje Sites.
- GET /api/status i korisnički interfejs traže zaglavlje oai-authenticated-user-id koje dodaje platforma. Ne prihvataj taj identitet sa nezaštićenog javnog izvora. Ovaj Worker je namijenjen isključivo privatnom Sites hostingu.
- Ako se koristi druga putanja ili promijeni domen, ažuriraj Authorized redirect URIs, preuzmi ispravnu konfiguraciju i ponovo poveži kanal.
- Podaci i mediji u R2 su šifrovani. Isključenje briše lokalnu vezu i traži opoziv Google dozvole. Ranije dodati fajlovi se čuvaju posebno. Ukloni ih kroz Privatni fajlovi prije isključivanja ako više nisu potrebni.
- Svaka primjena se odnosi na jedan prijedlog. Klijent mora tražiti saglasnost za prikazani sadržaj. Alat provjerava rok, kanal i podatke prijedloga. Sam server ne može pročitati razgovor i provjeriti šta je korisnik napisao.
- Privatni Site korisnika i lokalni MCP čuvaju potpuno odvojene podatke. Nemoj prenositi tokene između instalacija.
