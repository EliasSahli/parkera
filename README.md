# Parkera – testversion 0.1

Skriv in vart du ska → få **Till målet**, **Närmaste parkering** och **Närmaste gratis** → tryck **Kör** så startar navigationen i Apple Kartor, Google Maps eller Waze.

Arkitektur: se [ARCHITECTURE.md](ARCHITECTURE.md).

## Lägg upp på GitHub Pages (ca 5 min, gratis)
1. Logga in på github.com → **New repository** → namn `parkera` → Public → Create.
2. Klicka **uploading an existing file** och dra in alla filer och mappar från zip-filen (inte själva zip-filen).
3. **Commit changes**.
4. **Settings → Pages → Branch: main / (root) → Save**.
5. Efter ~1 minut finns appen på `https://<ditt-användarnamn>.github.io/parkera/`.

På iPhone: öppna länken i Safari → Dela → **Lägg till på hemskärmen**. Då beter den sig som en app.

## Göteborgs Stads data (rekommenderat)
Ger kommunal gratis gatuparkering med tidsgräns, avgiftsparkering med pris och ibland antal lediga platser.

1. Gå till https://data.goteborg.se/Account/Register.aspx och skapa ett konto.
2. Logga in → fliken **Mina applikationer** → **Lägg till applikation** → ge den ett namn (t.ex. "Parkera") → **Spara**.
3. Kopiera nyckeln som visas under Mina applikationer.
4. I appen: ⚙︎ → klistra in nyckeln → **Testa** → **Klar**.

Nyckeln sparas bara i din webbläsare. För att slippa klistra på varje enhet: öppna en gång
`https://<användarnamn>.github.io/parkera/?appid=DIN-NYCKEL` på den nya enheten.
Nyckeln sparas och försvinner sedan ur adressfältet.

Tekniskt: webbläsaren blockerar vanliga anrop till data.goteborg.se (CORS), så appen hämtar via JSONP,
som API:t stöder. Ingen egen server behövs.

## Nattlig Göteborgsdata (rekommenderat)
`.github/workflows/gbg-snapshot.yml` hämtar all Göteborgsdata varje natt till `data/gbg.json`.
Appen läser den filen först, så sökningen går direkt och ingen behöver en egen nyckel.

Engångsinställning: repo → **Settings → Secrets and variables → Actions → New repository secret**,
namn `GBG_APPID`, värde = din nyckel. Kör sedan jobbet en gång: **Actions → Göteborgsdata (nattlig) → Run workflow**.

**Laddplatser (NOBIL):** lägg till en till secret med namnet `NOBIL_KEY` och din NOBIL-nyckel som värde. Nattjobbet hämtar då laddstationerna och sparar dem i `data/nobil/`. Enligt NOBIL:s villkor får nyckeln och API-anropen inte synas i appen, så appen läser bara de färdiga filerna. Datan är NOBIL by Enova, CC BY 4.0, och källraden visas i appens sidfot.

## Låt vänner använda Göteborgs data utan nyckel (äldre alternativ)
Lägg upp den lilla servern i `worker/` (instruktioner i `worker/README.md`, ca 5 min, gratis)
och sätt adressen i `config.js`. Tills dess: Dela-knappen under ⚙︎ kan ta med din nyckel i länken.

## Utveckling
```
npm test                     # enhetstester för logiken
python3 -m http.server 8000  # kör lokalt på http://localhost:8000
```


## Licenser (sälja till företag)

Appen är låst bakom en licens per företag. Hantera kunderna på **/admin.html** (t.ex. `https://eliassahli.github.io/parkera/admin.html`):

1. **Ny kund:** skriv företagsnamn (och ev. slutdatum) → *Skapa licens* → *Aktivera på GitHub* → *Commit changes*. Skicka sedan länken till kunden. Länken visas bara en gång.
2. **Stäng av:** *Stäng av* vid kunden → *Commit changes*. Appen låses för dem vid nästa start, senast inom 6 timmar.
3. **Pausa / förläng:** *Ändra* → sätt `"active": false` eller byt `"expires"`.

Tekniskt: länken innehåller `id.hemlighet`. I `data/licenses/<id>.json` finns bara SHA-256 av hemligheten. Utan nät släpps en tidigare godkänd telefon in i högst 7 dagar.

**Begränsning:** kontrollen körs i webbläsaren och webbsidan är publik, så en tekniskt kunnig person kan ta sig förbi den. Den stoppar vanliga användare, inte en bestämd angripare. För riktig spärr: gör repot privat och låt datan levereras av en server (t.ex. `worker/`) som bara svarar på giltiga licenser.

## Säkerhet

- Inga nycklar i webbläsaren: Göteborgs- och NOBIL-nycklarna finns bara som GitHub-secrets för nattjobbet.
- Content-Security-Policy: bara egen kod körs; nätanrop endast till karta, adressökning och OpenStreetMap.
- Kartbiblioteket (MapLibre) ligger i `vendor/` i stället för att laddas från en extern server.
- All data som visas escapas; länkar i data måste vara `https:`.
- Appen vägrar visas inuti andra sidor (klickkapning).
- Service workern cachar aldrig licenser, så en avstängd licens lever inte kvar.
- Skydda GitHub-kontot med tvåstegsverifiering – det styr både koden och licenserna.
