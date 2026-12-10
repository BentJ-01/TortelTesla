# tesla-split

Verdeelt Tesla-laadkosten tussen bestuurders op basis van verbruikte kWh per rit
× prijs/kWh van de laatste laadbeurt. Data komt uit de Tessie-API.

```bash
npm test
npm start          # demo-modus met fixtures/sample.json
```

Echte data: zet `TESSIE_TOKEN`, `TESSIE_VIN`, optioneel `OWNER_NAME`, `BATTERY_KWH`, `HOME_PRICE_PER_KWH`.

**Let op:** de Tessie-veldnamen (vooral waar het bestuurdersprofiel staat) in `src/tessie.js` zijn nog niet met een echt token getest.
