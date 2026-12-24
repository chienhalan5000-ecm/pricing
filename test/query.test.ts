import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Controller, Get, Query } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { z } from 'zod';

// The tests load the built class: Node.js cannot run the decorators in src.
const built = new URL('../dist/query.guard.js', import.meta.url).href;
const { QueryGuard } = (await import(built)) as typeof import('../src/query.guard.ts');

test('lets through what a handler declares and nothing else, also with a schema that is not strict', async () => {
  class Prices {
    named() {
      return 'ok';
    }
    listed() {
      return 'ok';
    }
  }
  const { prototype } = Prices;
  Controller()(Prices);
  Get('named')(prototype, 'named', Object.getOwnPropertyDescriptor(prototype, 'named')!);
  Query('page')(prototype, 'named', 0);
  Get('listed')(prototype, 'listed', Object.getOwnPropertyDescriptor(prototype, 'listed')!);
  Query({ schema: z.object({ page: z.string(), size: z.string().optional() }) })(prototype, 'listed', 0);

  const app = await NestFactory.create({ module: Prices, controllers: [Prices] }, new NodeAdapter(), { logger: false });
  app.useGlobalGuards(new QueryGuard());
  const { port } = (await app.listen(0, '127.0.0.1')).address() as AddressInfo;
  const status = async (path: string) => (await fetch(`http://127.0.0.1:${port}/${path}`)).status;
  assert.equal(await status('named?page=1'), 200);
  assert.equal(await status('named?page=1&size=2'), 422);
  assert.equal(await status('listed?page=1&size=2'), 200);
  assert.equal(await status('listed?page=1&sort=price'), 422);
  assert.equal(await status('listed?page=1&__proto__=x'), 422);
  await app.close();
});
