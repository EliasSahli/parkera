# Parkeras server (Cloudflare Worker)

Låter alla använda Göteborgs Stads data utan egen nyckel. Gratis upp till 100 000 anrop per dag.

## Lägg upp (ca 10 minuter, en gång)
Servern publiceras av GitHub-jobbet **Parkeras server** (`.github/workflows/worker.yml`), som också
lägger in adressen i appen. Du behöver bara ge GitHub två nycklar från Cloudflare:

1. Skapa ett gratis konto på https://dash.cloudflare.com/sign-up och bekräfta e-posten.
2. **Konto-id:** på Cloudflares startsida, välj **Workers & Pages**. Till höger står **Account ID** – kopiera.
3. **API-nyckel:** klicka på profilbilden → **Profile → API Tokens → Create Token** →
   mallen **Edit Cloudflare Workers** → **Use template** → under *Account Resources* välj ditt konto →
   **Continue to summary → Create Token** → kopiera nyckeln (den visas bara en gång).
4. Första gången Workers används ber Cloudflare dig välja en underdomän (t.ex. `dittnamn.workers.dev`). Gör det under **Workers & Pages**.
5. På GitHub: repot **parkera → Settings → Secrets and variables → Actions → New repository secret**:
   - `CLOUDFLARE_ACCOUNT_ID` = konto-id:t från steg 2
   - `CLOUDFLARE_API_TOKEN` = nyckeln från steg 3
   (`GBG_APPID` finns redan och skickas med till servern.)
6. **Actions → Parkeras server → Run workflow.** Efter någon minut är servern uppe, adressen ligger i
   `config.js` och appen visar lediga platser i P-hus.

Gick något fel står det i körningens logg (röda steg). Vanligast: nyckeln saknar behörighet (gör om steg 3)
eller underdomänen är inte vald (steg 4).

### Manuellt (om du hellre vill)
Workers & Pages → Create Worker → namn `parkera` → klistra in `worker.js` → Deploy →
Settings → Variables and Secrets → Secret `GBG_APPID` → lägg adressen i `config.js` (`PROXY_URL`).

## Säkerhet
- Nyckeln ligger bara som hemlighet i Cloudflare, aldrig i koden eller webbläsaren.
- Servern svarar bara för koordinater i Göteborgsområdet och bara till appens adress.
- Svar cachas 60 sekunder, så att samma sökning inte belastar Göteborgs API.


## Statistik (worker/stats.js)

Anonym användning per företag: antal öppningar, sökningar, Kör- och Betala-tryck per dag. Ingen position, IP-adress eller personuppgift sparas.

1. Cloudflare → **Storage & Databases → KV → Create** namespace `parkera-stats`.
2. **Workers & Pages → Create → Worker**, namn `parkera-stats`, klistra in hela `worker/stats.js`, **Deploy**.
3. Workerns **Settings → Bindings → Add → KV namespace**: variabelnamn `STATS`, välj `parkera-stats`.
4. **Settings → Variables and Secrets → Add → Secret**: namn `STATS_KEY`, värde en lång slumpad text (spara den).
5. Lägg adressen (t.ex. `https://parkera-stats.dittnamn.workers.dev`) i `config.js` → `STATS_URL` (eller be Claude göra det).
6. I appen: Företaget → Inställningar → Användningsstatistik: adressen + `STATS_KEY` → Spara och testa.
