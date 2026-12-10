# tesla-split

Verdeelt Tesla-laadkosten tussen bestuurders op basis van verbruikte kWh per rit
× prijs/kWh van de laatste laadbeurt. Data komt uit de Tessie-API.

```bash
npm test
npm start   # http://localhost:3000 (demo-data zonder token)
```

Gehost als statische PWA op GitHub Pages (workflow `.github/workflows/pages.yml`).
Token, VIN en instellingen vul je in de app in en blijven in `localStorage` op het toestel; ze staan nooit in de repo.

**Let op:** de Tessie-veldnamen (vooral waar het bestuurdersprofiel staat) in `public/js/tessie.js` en of de API vanuit de browser (CORS) bereikbaar is, zijn nog niet met een echt token getest. Gebruik de knop "Ruwe data" in de app om dit te controleren.
