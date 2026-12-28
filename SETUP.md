# Instellen

Plak sleutels en tokens nooit in een chat of in een bestand in deze repo. Ze horen alleen bij GitHub Secrets. Enige uitzondering is de deellink uit stap 4, en die is alleen voor Hannah.

## 1. Cloudflare

1. Maak een gratis account op https://dash.cloudflare.com/sign-up.
2. Open één keer **Workers & Pages**. Je krijgt of kiest daar je adres `….workers.dev`.
3. Ga naar **My Profile → API Tokens → Create Token** en kies de sjabloon **Edit Cloudflare Workers**. Kopieer het token.

## 2. GitHub Secrets

In de repo: **Settings → Secrets and variables → Actions → New repository secret**.

| Naam | Waarde |
|---|---|
| `CLOUDFLARE_API_TOKEN` | het token van stap 1 |
| `KEY_BENT` | een lang willekeurig wachtwoord (minstens 20 tekens) |

Bewaar `KEY_BENT` in je wachtwoordmanager. Die sleutel gebruik je in de app, op beide telefoons. Staat er al een `KEY_HANNAH`, dan blijft die gewoon werken; nodig is hij niet meer.

Start daarna **Actions → Server naar Cloudflare → Run workflow**. In het logboek staat het serveradres, bv. `https://laadkosten.jouwnaam.workers.dev`.

## 3. Tesla

1. Log in op https://developer.tesla.com met het Tesla-account waar de auto op staat en maak een app aan.
2. Vul in (vervang door je eigen serveradres):
   - Type toegang: **Authorization Code and Machine-to-Machine**
   - Allowed Origin: `https://laadkosten.jouwnaam.workers.dev`
   - Allowed Redirect URI: `https://laadkosten.jouwnaam.workers.dev/tesla/callback`
   - Rechten: **Vehicle Information**, **Vehicle Location**, **Vehicle Charging Management**
3. Stel een **uitgavenlimiet** in.
4. Zet de Client ID en het Client Secret in GitHub als `TESLA_CLIENT_ID` en `TESLA_CLIENT_SECRET`, en start de workflow opnieuw.

Het laadrecht is nodig om de laadhistoriek te lezen. De server gebruikt het niet om de auto te bedienen.

## 4. De app

Vul op Bents telefoon bij **Instellingen → Verbinding** het serveradres en de sleutel in, tik op **Verbinden** en daarna bovenaan op **Koppel Tesla**. Dat hoeft maar één keer.

Hannah hoeft niets in te vullen: tik bij Instellingen op het deelicoon naast **Ander toestel instellen** en stuur haar de link. Op iPhone opent zij die in Safari en kiest ze **Deel → Zet op beginscherm**. Komt de app daar toch leeg op, plak de link dan in het veld Serveradres.

De link bevat de sleutel: wie hem heeft, kan alles zien en aanpassen.

## 5. Hannahs iPhone

De server volgt de auto vanzelf en zet ritten op naam van Bent. Alleen Hannahs iPhone moet laten weten dat zij instapt. Op Bents telefoon is niets nodig.

De iPhone moet in de auto via bluetooth gekoppeld zijn, zoals voor muziek en bellen.

Apple laat zo'n automatisering alleen op het toestel zelf maken. Open op haar iPhone in onze app **Instellingen → Hannahs iPhone**; daar staan dezelfde stappen met knoppen erbij.

1. Tik op het kopieericoon. Dat is haar persoonlijke link; een sleutel is niet nodig.
2. Maak in **Opdrachten** een automatisering met **Bluetooth**, kies de Tesla en **Voer direct uit**.
   - iOS 26 en ouder: tabblad **Automatisering → +**.
   - iOS 27: tik op **+**. De automatisering hoort er bij de opdracht zelf. Zet ze aan als er een schakelaar staat.
3. Voeg de taak **Haal inhoud van URL op** toe en plak de link. De rest laat je staan.
4. Tik op de afspeelknop en sta de verbinding met de server toe. In de app verschijnt een vinkje naast **Hannahs iPhone**.

De link kan alleen melden dat Hannah instapt. Je kan er niets mee lezen of wijzigen.

## 6. Eerste test

Rijd elk één rit van minstens een paar kilometer. Ongeveer een kwartier na het parkeren staat de rit in de app.
Na een Supercharger-beurt: Instellingen → **Superchargers** → tik op het pijltjesicoon, en controleer kWh en bedrag met de Tesla-app.
