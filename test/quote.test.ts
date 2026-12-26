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

const buyerId = crypto.randomUUID();
const buyer = (key: string = crypto.randomUUID()) => ({
  ...as({ sub: buyerId, role: 'buyer' }),
  'idempotency-key': key,
});

async function sku(amount: number): Promise<string> {
  const id = crypto.randomUUID();
  const seller = as({ sub: crypto.randomUUID(), role: 'seller', shop_id: crypto.randomUUID() });
  await service.post(`/seller/prices/${id}`, { amount, cost_amount: 1, currency: 'VND' }, seller, 'PUT');
  return id;
}

test('a buyer gets a quote for the price of the shop', async () => {
  const sku_id = await sku(120_000);
  const response = await service.post('/quotes', { sku_id, quantity: 3 }, buyer());
  assert.equal(response.status, 201);
  const { id, ...quote } = (await response.json()) as { id: string };
  assert.deepEqual(quote, { sku_id, quantity: 3, unit_amount: 120_000, total_amount: 360_000, currency: 'VND' });
  const { rows } = await database.admin.query('SELECT buyer_id FROM quote WHERE id = $1', [id]);
  assert.deepEqual(rows, [{ buyer_id: buyerId }]);
});

test('the buyer cannot choose the price', async () => {
  const response = await service.post('/quotes', { sku_id: await sku(120_000), quantity: 1, unit_amount: 1 }, buyer());
  assert.equal(response.status, 422);
});

test('a repeated request gets the first quote, also when the price changed or many come at once', async () => {
  const seller = as({ sub: crypto.randomUUID(), role: 'seller', shop_id: crypto.randomUUID() });
  const sku_id = crypto.randomUUID();
  const setPrice = (amount: number) =>
    service.post(`/seller/prices/${sku_id}`, { amount, cost_amount: 1, currency: 'VND' }, seller, 'PUT');
  await setPrice(120_000);
  const caller = buyer();
  const ask = async () => (await service.post('/quotes', { sku_id, quantity: 1 }, caller)).json();
  const answers = await Promise.all(Array.from({ length: 50 }, ask));
  await setPrice(130_000);
  answers.push(await ask());
  for (const answer of answers) assert.deepEqual(answer, answers[0]);
  const { rows } = await database.admin.query('SELECT id FROM quote WHERE sku_id = $1', [sku_id]);
  assert.equal(rows.length, 1);
});

test('a key belongs to one buyer and one request', async () => {
  const sku_id = await sku(120_000);
  const key = crypto.randomUUID();
  assert.equal((await service.post('/quotes', { sku_id, quantity: 1 }, buyer(key))).status, 201);
  assert.equal((await service.post('/quotes', { sku_id, quantity: 2 }, buyer(key))).status, 422);
  const other = { ...as({ sub: crypto.randomUUID(), role: 'buyer' }), 'idempotency-key': key };
  assert.equal((await service.post('/quotes', { sku_id, quantity: 2 }, other)).status, 201);
});

test('refuses a quote without a key, without a price or for no item', async () => {
  const sku_id = await sku(120_000);
  const { authorization } = buyer();
  assert.equal((await service.post('/quotes', { sku_id, quantity: 1 }, { authorization })).status, 422);
  assert.equal((await service.post('/quotes', { sku_id: crypto.randomUUID(), quantity: 1 }, buyer())).status, 404);
  assert.equal((await service.post('/quotes', { sku_id, quantity: 0 }, buyer())).status, 422);
});
