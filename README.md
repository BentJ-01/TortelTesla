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

1. Een telefoon verbindt via bluetooth met de auto en stuurt `POST /start` met de eigen sleutel.
2. De server leest elke 5 minuten kilometerstand en batterij, tot de auto twee keer na elkaar geparkeerd staat. Daarna wordt er niets meer gemeten.
3. Kilometers zonder signaal worden een rit met onbekende bestuurder.
4. Supercharger-beurten worden dagelijks opgehaald. Ander laden (Allego, thuis, ...) wordt afgeleid uit een gestegen batterijpeil; het bedrag vul je in de app in.

Coördinaten worden meteen omgezet naar een plaatsnaam en niet bewaard. De server stuurt nooit commando's naar de auto.

**Nog niet getest met een echte auto.** Vooral het formaat van Tesla's laadhistoriek (`toCharge` in `server/src/tesla.js`) is niet gedocumenteerd. Controleer met "Ruwe data" in de app.

Plaatsnamen: [GeoNames](https://www.geonames.org/) (CC BY 4.0).
