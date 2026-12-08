import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { requestKey } from '../stripe/transport.mjs';

const CURRENCIES = new Set(['usd', 'eur', 'hkd', 'gbp', 'jpy', 'cny']);

// OFFLINE ONLY: a tiny Products/Prices imitation persisted to one JSON file, so the
// quickstart can be rerun against the same state. It is not Stripe and proves nothing
// about Stripe's behaviour; the live mode is the real API path.
export function createFakeStripe(file, onResponse = () => {}) {
  const db = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { sequence: 0, objects: [], idempotency: {} };
  const persist = () => { writeFileSync(file + '.tmp', JSON.stringify(db, null, 2) + '\n'); renameSync(file + '.tmp', file); };
  return async function request(method, path, params = {}, key) {
    if (!['GET', 'POST'].includes(method) || !/^\/v1\/(products|prices)$/.test(path)) throw new Error('Endpoint outside this catalog sample');
    const wireKey = key === undefined ? undefined : requestKey(key);
    let response;
    if (method === 'POST') {
      response = wireKey ? db.idempotency[wireKey] : undefined;
      if (!response) {
        const metadata = Object.fromEntries(Object.entries(params).flatMap(([name, value]) => {
          const match = /^metadata\[(.+)\]$/.exec(name);
          return match ? [[match[1], String(value)]] : [];
        }));
        const id = n => `${n}_offline_${String(++db.sequence).padStart(4, '0')}`;
        if (path === '/v1/products') {
          response = { status: 200, data: { id: id('prod'), object: 'product', name: String(params.name), livemode: false, metadata } };
        } else if (!CURRENCIES.has(String(params.currency))) {
          response = { status: 400, data: { error: { type: 'invalid_request_error', param: 'currency', message: `Invalid currency: ${params.currency}.` } } };
        } else {
          response = { status: 200, data: { id: id('price'), object: 'price', product: String(params.product), currency: String(params.currency),
            unit_amount: Number(params.unit_amount), recurring: { interval: String(params['recurring[interval]']) }, livemode: false, metadata } };
        }
        if (response.status === 200) db.objects.push(response.data);
        if (wireKey) db.idempotency[wireKey] = response;
      }
    } else {
      const kind = path === '/v1/products' ? 'product' : 'price';
      const data = db.objects.filter(object => object.object === kind && (params.product === undefined || object.product === params.product));
      response = { status: 200, data: { object: 'list', data, has_more: false } };
    }
    persist();
    const copy = structuredClone(response);
    onResponse({ method, path, params, wireKey, ...structuredClone(response) });
    return copy;
  };
}
