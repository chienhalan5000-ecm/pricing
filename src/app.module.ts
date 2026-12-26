import { DatabaseModule } from '@chienhalan5000-ecm/nest-platform/database';
import { type DynamicModule, Module } from '@nestjs/common';
import type { Config } from './config.js';
import { Database } from './database.js';
import { DevPingModule } from './dev-ping/dev-ping.module.js';

/** Add a feature: a folder in `src` with its module, and one line in `imports`. */
@Module({})
export class AppModule {
  static forRoot(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        DatabaseModule.forRoot(Database, config.DATABASE_URL_FILE),
        ...(config.APP_ENV === 'dev' ? [DevPingModule] : []),
      ],
    };
  }
}
