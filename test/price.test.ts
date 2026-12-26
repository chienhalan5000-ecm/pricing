import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { as, secretFile, Service, TestDatabase } from './support.ts';

let database: TestDatabase;
let service: Service;
before(async () => {
  database = await TestDatabase.create();
  service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
});
after(async () => {
  await service.stop();
  await database.drop();
});

const seller = () => as({ sub: crypto.randomUUID(), role: 'seller', shop_id: crypto.randomUUID() });
const buyer = () => as({ sub: crypto.randomUUID(), role: 'buyer' });
const price = { amount: 250_000, cost_amount: 180_000, currency: 'VND' };
const set = (sku: string, body: unknown, caller: Record<string, string>) =>
  service.post(`/seller/prices/${sku}`, body, caller, 'PUT');
const read = (sku: string, caller: Record<string, string>) =>
  fetch(`${service.url}/seller/prices/${sku}`, { headers: caller });

test('a seller sets, changes and reads a price', async () => {
  const [sku, caller] = [crypto.randomUUID(), seller()];
  assert.equal((await set(sku, price, caller)).status, 200);
  assert.equal((await set(sku, { ...price, amount: 240_000 }, caller)).status, 200);
  const response = await read(sku, caller);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { sku_id: sku, ...price, amount: 240_000, version: 2 });
  const { rows } = await database.admin.query('SELECT type, payload FROM outbox WHERE aggregate_id = $1 ORDER BY id', [
    sku,
  ]);
  assert.deepEqual(rows[1], {
    type: 'pricing.price.changed',
    payload: { sku_id: sku, amount: 240_000, currency: 'VND', version: 2 },
  });
});

test('another shop cannot change the price', async () => {
  const [sku, owner] = [crypto.randomUUID(), seller()];
  await set(sku, price, owner);
  assert.equal((await set(sku, { ...price, amount: 1 }, seller())).status, 404);
  assert.equal(((await (await read(sku, owner)).json()) as typeof price).amount, 250_000);
});

test('another shop cannot read the price', async () => {
  const sku = crypto.randomUUID();
  await set(sku, price, seller());
  assert.equal((await read(sku, seller())).status, 404);
});

test('needs a token with the right role', async () => {
  const sku = crypto.randomUUID();
  assert.equal((await read(sku, {})).status, 401);
  assert.equal((await read(sku, buyer())).status, 403);
  assert.equal((await service.post('/quotes', {}, seller())).status, 403);
  const claims = { sub: crypto.randomUUID(), role: 'seller', shop_id: crypto.randomUUID() };
  for (const wrong of [{ exp: Date.now() / 1000 - 1 }, { aud: 'order' }, { iss: 'somebody' }]) {
    assert.equal((await read(sku, as({ ...claims, ...wrong }))).status, 401);
  }
});

test('refuses unknown fields and amounts that are not positive integers', async () => {
  for (const wrong of [{ amount: 0 }, { amount: 1.5 }, { currency: 'XXX' }, { shop_id: crypto.randomUUID() }]) {
    assert.equal((await set(crypto.randomUUID(), { ...price, ...wrong }, seller())).status, 422);
  }
});
