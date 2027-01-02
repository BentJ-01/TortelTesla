# TortelTesla

Verdeelt Tesla-laadkosten tussen Bent en Hannah: verbruikte kWh per rit × prijs/kWh van de laatste laadbeurt.

- `public/`: de app (statische PWA, GitHub Pages). Zonder server toont ze demo-data.
- `server/`: Cloudflare Worker met één Durable Object. Volgt ritten via de Tesla Fleet API en deelt de gegevens tussen beide telefoons.

Instellen: zie [SETUP.md](SETUP.md).

```bash
npm test                          # app
npm start                         # http://localhost:3000
cd server && npm ci && npm test   # server, met een nagebootste Tesla
```

## Hoe een rit ontstaat

1. De server kijkt zelf naar kilometerstand en batterij: elke 5 minuten tijdens een rit, elke 10 tot 30 minuten als de auto stilstaat, 's nachts elk uur. Een slapende auto wordt niet gewekt.
2. Hannahs iPhone opent bij het verbinden met de auto haar persoonlijke link (`/start/…`): die rit is van haar. Zonder signaal is een rit van Bent. In de app pas je dat aan.
3. Elke rit begint waar de vorige eindigde, in km en in batterij%. Verlies tijdens stilstand zit dus vanzelf in een rit.
4. Supercharger-beurten worden dagelijks opgehaald. Ander laden (Allego, thuis, ...) wordt afgeleid uit een gestegen batterijpeil; het bedrag vul je in de app in.
5. Elke aanvraag bij Tesla telt mee in een maandbudget van 4000 (ongeveer $8, onder de korting van $10). Het tempo past zich aan wat er overblijft; is het op, dan stopt het meten tot de volgende maand en worden de km daarna bijgeteld.

Het overzicht telt per persoon hoelang de auto van huis was: rijden, plus geparkeerd staan buiten de thuisplaatsen uit Instellingen. Een dag telt vanaf 4 uur.

Coördinaten worden meteen omgezet naar een plaatsnaam en niet bewaard. De server stuurt nooit commando's naar de auto.

**Nog niet getest met een echte auto.** Vooral het formaat van Tesla's laadhistoriek (`toCharge` in `server/src/tesla.js`) is niet gedocumenteerd. Controleer met "Ruwe data" in de app (Instellingen → Hulp bij problemen).

Plaatsnamen: [GeoNames](https://www.geonames.org/) (CC BY 4.0). Gemeentegrenzen: [belgium-topojson](https://github.com/bmesuere/belgium-topojson) (CC0, data van Statbel). Iconen: [Lucide](https://lucide.dev/) (ISC en MIT).
