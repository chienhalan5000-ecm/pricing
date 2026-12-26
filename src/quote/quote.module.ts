import { Module } from '@nestjs/common';
import { PriceModule } from '../price/price.module.js';
import { QuoteController } from './quote.controller.js';
import { QuoteService } from './quote.service.js';

@Module({ imports: [PriceModule], controllers: [QuoteController], providers: [QuoteService] })
export class QuoteModule {}
