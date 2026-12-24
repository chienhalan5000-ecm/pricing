import { Module } from '@nestjs/common';
import { DevPingController } from './dev-ping.controller.js';
import { DevPingService } from './dev-ping.service.js';

/** The sample trace of step C: request, row, event. Exists only with APP_ENV=dev and is removed in ECM-7. */
@Module({ controllers: [DevPingController], providers: [DevPingService] })
export class DevPingModule {}
