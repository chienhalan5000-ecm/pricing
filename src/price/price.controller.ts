import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { Allow, type Caller, FromToken } from '../caller.guard.js';
import { PriceService } from './price.service.js';

const skuSchema = z.strictObject({ skuId: z.uuid() });
const priceSchema = z.strictObject({
  amount: z.int().positive().max(1_000_000_000_000),
  cost_amount: z.int().nonnegative().max(1_000_000_000_000),
  currency: z.enum(['VND', 'USD']),
});
export type NewPrice = z.infer<typeof priceSchema>;

/** The seller sets and reads the prices of his shop. */
@Controller('seller/prices')
@Allow('seller')
export class PriceController {
  constructor(private readonly prices: PriceService) {}

  @Get(':skuId')
  read(@Param({ schema: skuSchema }) { skuId }: z.infer<typeof skuSchema>, @FromToken() caller: Caller) {
    return this.prices.read(skuId, caller.shopId!);
  }

  @Put(':skuId')
  set(
    @Param({ schema: skuSchema }) { skuId }: z.infer<typeof skuSchema>,
    @Body({ schema: priceSchema }) price: NewPrice,
    @FromToken() caller: Caller,
  ) {
    return this.prices.set(skuId, caller.shopId!, price);
  }
}
