import { type DynamicModule, HttpStatus, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import type { Config } from './config.js';
import { DatabaseModule } from './database.module.js';
import { DevPingModule } from './dev-ping/dev-ping.module.js';
import { HealthController } from './health.controller.js';
import { ProblemFilter } from './problem.filter.js';
import { QueryGuard } from './query.guard.js';

/** Add a feature: a folder in `src` with its module, and one line in `imports`. */
@Module({})
export class AppModule {
  static forRoot(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [DatabaseModule.forRoot(config.DATABASE_URL_FILE), ...(config.APP_ENV === 'dev' ? [DevPingModule] : [])],
      controllers: [HealthController],
      providers: [
        { provide: APP_FILTER, useClass: ProblemFilter },
        { provide: APP_GUARD, useClass: QueryGuard },
        {
          provide: APP_PIPE,
          useValue: new StandardSchemaValidationPipe({ errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY }),
        },
      ],
    };
  }
}
