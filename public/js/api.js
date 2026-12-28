// Verbinding met onze eigen server (map server/).
async function request({ url, key }, method, path, body) {
  let res;
  try {
    res = await fetch(url.replace(/\/+$/, '') + path, {
      method, headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
    });
  } catch { throw new Error('Geen verbinding met de server. Controleer je internet en het serveradres.'); }
  const json = await res.json().catch(() => null);
  if (res.status === 401) throw Object.assign(new Error('De sleutel klopt niet. Controleer je instellingen.'), { status: 401 });
  if (!res.ok || !json) throw new Error(json?.error ?? `De server antwoordde met fout ${res.status}.`);
  return json;
}

export const fetchMonth = (server, { from, to }) => request(server, 'GET', `/data?from=${from}&to=${to}`);
export const savePref = (server, kind, key, value) => request(server, 'PUT', '/pref', { kind, key, value });
export const connectTesla = (server) => request(server, 'POST', '/tesla/connect');
export const syncCharges = (server) => request(server, 'POST', '/sync');
export const fetchRaw = (server) => request(server, 'GET', '/raw');
