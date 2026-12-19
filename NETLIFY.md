# Overstappen naar Netlify

De site wordt nog steeds door GitHub Actions gebouwd (een run duurt 1,5 tot 3 uur, te lang voor de
eigen build van Netlify). Netlify krijgt alleen de kant-en-klare map `site/` toegestuurd.
De workflow is daar al op voorbereid. Menunamen in Netlify kunnen afwijken van wat hier staat.

Zolang stap 5 niet gedaan is, blijft GitHub Pages ook deployen en blijft de huidige site bestaan.

## 1. Project aanmaken in Netlify
1. Netlify > Add new project > **Deploy manually**. Sleep een willekeurige map met een `index.html` erin;
   de echte inhoud komt later uit GitHub Actions.
2. Koppel het project **niet** aan de GitHub-repo (geen Git-integratie), anders gaat Netlify zelf proberen te bouwen.
3. Hernoem het project naar bijvoorbeeld `kapitoolradar` (Project configuration > General > Project details).
4. Noteer het **Project ID** (ook wel Site ID of API ID) op die pagina.

## 2. Toegangstoken
User settings > Applications > Personal access tokens > New access token.
Kopieer het token meteen; Netlify toont het maar één keer. Plak het nergens anders dan in GitHub.

## 3. Secrets in GitHub
Repo > Settings > Secrets and variables > Actions > New repository secret:
- `NETLIFY_AUTH_TOKEN` = het token uit stap 2
- `NETLIFY_SITE_ID` = het Project ID uit stap 1

Start de workflow met de hand (Actions > Data bijwerken > Run workflow). Na afloop staat de site op
`https://kapitoolradar.netlify.app` (of de naam die je koos). Controleer of hij werkt en data laadt.

## 4. Afschermen (besloten bèta)
Project configuration > General > Visitor access:
- **Password** (één gedeeld wachtwoord voor iedereen): alleen op het Pro-plan.
- **Private** (alleen ingelogde leden van je Netlify-team): op Free en Personal kan alleen de eigenaar het
  zien; op Pro kun je onbeperkt mensen toevoegen.

Zet dit aan vóórdat je het eigen domein koppelt, dan is de data nooit publiek op het nieuwe adres.

## 5. Eigen domein koppelen
1. Domain management > Add a domain > `kapitoolradar.nl` (Netlify voegt `www` meestal zelf toe).
2. Kies één van twee:
   - **Netlify DNS**: zet bij je registrar de nameservers op die van Netlify. Netlify regelt de rest.
     Neem eerst eventuele mailrecords (MX/TXT) over.
   - **DNS bij je registrar houden**: vervang de vier GitHub-A-records (185.199.108-111.153) door het
     A-record dat Netlify toont, en laat `www` met een CNAME naar `<projectnaam>.netlify.app` wijzen.
3. Netlify vraagt automatisch een HTTPS-certificaat aan zodra de DNS klopt. Dat kan even duren.

## 6. GitHub Pages uitzetten
1. Repo > Settings > Secrets and variables > Actions > **Variables**: maak `HOSTING` met waarde `netlify`.
   De workflow deployt dan niet meer naar GitHub Pages.
2. Repo > Settings > Pages: haal het custom domain weg en zet Pages uit, zodat de site niet via
   `github.io` publiek blijft.

## 7. Testen
- Open kapitoolradar.nl in een privévenster: je moet de wachtwoord- of inlogpagina zien.
- Na inloggen: geen melding "Voorbeelddata", dus data.json laadt.
- Probeer ook `https://kapitoolradar.netlify.app/data.json` in een privévenster: dat moet ook afgeschermd zijn.
