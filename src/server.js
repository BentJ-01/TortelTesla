import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitCosts, settlement } from './split.js';
import { fetchMonth } from './tessie.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = process.env;
const opts = {
  capacityKwh: Number(env.BATTERY_KWH ?? 75),
  homePrice: env.HOME_PRICE_PER_KWH ? Number(env.HOME_PRICE_PER_KWH) : null,
};
const owner = env.OWNER_NAME ?? 'Bent';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };

async function report(month) {
  let data;
  if (env.TESSIE_TOKEN && env.TESSIE_VIN) {
    const [y, m] = month.split('-').map(Number);
    data = await fetchMonth({ token: env.TESSIE_TOKEN, vin: env.TESSIE_VIN, from: Date.UTC(y, m - 1, 1), to: Date.UTC(y, m, 1) });
  } else {
    data = JSON.parse(await readFile(join(root, 'fixtures/sample.json'), 'utf8')); // demo-modus
  }
  const result = splitCosts(data, opts);
  return { ...result, settlement: settlement(result, owner), demo: !env.TESSIE_TOKEN };
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/report') {
      const month = url.searchParams.get('month') ?? new Date().toISOString().slice(0, 7);
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(await report(month)));
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (file.includes('..')) throw new Error('bad path');
    res.setHeader('content-type', mime[extname(file)] ?? 'text/plain');
    res.end(await readFile(join(root, 'public', file)));
  } catch (e) {
    res.statusCode = 500;
    res.end(String(e.message));
  }
}).listen(env.PORT ?? 3000, () => console.log('http://localhost:' + (env.PORT ?? 3000)));
