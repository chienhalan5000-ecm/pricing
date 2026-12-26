import { Body, Controller, Headers, Post, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { Allow, type Caller, FromToken } from '../caller.guard.js';
import { QuoteService } from './quote.service.js';

const quoteSchema = z.strictObject({
  sku_id: z.uuid(),
  quantity: z.int().min(1).max(999),
  unit_amount: z.int().positive().optional(),
});
export type NewQuote = z.infer<typeof quoteSchema>;

@Controller('quotes')
@Allow('buyer')
export class QuoteController {
  constructor(private readonly quotes: QuoteService) {}

  @Post()
  create(
    @Body({ schema: quoteSchema }) quote: NewQuote,
    @Headers('idempotency-key') requestKey: string | undefined,
    @FromToken() caller: Caller,
  ) {
    const key = z.uuid().safeParse(requestKey);
    if (!key.success) throw new UnprocessableEntityException(['idempotency-key: a UUID is needed']);
    return this.quotes.create(caller.userId, key.data, quote);
  }
}
