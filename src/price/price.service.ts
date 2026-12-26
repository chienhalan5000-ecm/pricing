import { Injectable, NotFoundException } from '@nestjs/common';
import { Database } from '../database.module.js';
import { addToOutbox } from '../outbox.js';
import type { NewPrice } from './price.controller.js';

@Injectable()
export class PriceService {
  constructor(private readonly database: Database) {}

  async read(skuId: string, shopId: string) {
    const price = await this.database
      .selectFrom('price')
      .select(['sku_id', 'amount', 'cost_amount', 'currency', 'version'])
      .where('sku_id', '=', skuId)
      .where('shop_id', '=', shopId)
      .executeTakeFirst();
    if (!price) throw new NotFoundException('No such price');
    return price;
  }

  set(skuId: string, shopId: string, { amount, cost_amount, currency }: NewPrice) {
    return this.database.transaction().execute(async (transaction) => {
      const price = await transaction
        .insertInto('price')
        .values({ sku_id: skuId, shop_id: shopId, amount, cost_amount, currency, version: 1 })
        .onConflict((conflict) =>
          conflict
            .column('sku_id')
            .doUpdateSet((row) => ({ amount, cost_amount, currency, version: row('price.version', '+', 1) }))
            .where('price.shop_id', '=', shopId),
        )
        .returning(['sku_id', 'amount', 'cost_amount', 'currency', 'version'])
        .executeTakeFirst();
      if (!price) throw new NotFoundException('No such price'); // it belongs to another shop
      await addToOutbox(transaction, {
        type: 'pricing.price.changed',
        aggregateId: price.sku_id,
        version: price.version,
        payload: { sku_id: price.sku_id, amount, currency, version: price.version },
      });
      return price;
    });
  }
}
