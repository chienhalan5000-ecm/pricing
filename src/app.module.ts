import { type DynamicModule, HttpStatus, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE, Reflector } from '@nestjs/core';
import { CallerGuard } from './caller.guard.js';
import type { Config } from './config.js';
import { DatabaseModule } from './database.module.js';
import { DevPingModule } from './dev-ping/dev-ping.module.js';
import { HealthController } from './health.controller.js';
import { PriceModule } from './price/price.module.js';
import { ProblemFilter } from './problem.filter.js';
import { QueryGuard } from './query.guard.js';
import { QuoteModule } from './quote/quote.module.js';

/** Add a feature: a folder in `src` with its module, and one line in `imports`. */
@Module({})
export class AppModule {
  static forRoot(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        DatabaseModule.forRoot(config.DATABASE_URL_FILE),
        PriceModule,
        QuoteModule,
        ...(config.APP_ENV === 'dev' ? [DevPingModule] : []),
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemFilter },
        {
          provide: APP_GUARD,
          useFactory: (reflector: Reflector) => new CallerGuard(config.IDENTITY_PUBLIC_KEY_FILE, reflector),
          inject: [Reflector],
        },
        { provide: APP_GUARD, useClass: QueryGuard },
        {
          provide: APP_PIPE,
          useValue: new StandardSchemaValidationPipe({ errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY }),
        },
      ],
    };
  }
}
