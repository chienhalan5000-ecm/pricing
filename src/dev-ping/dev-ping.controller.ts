import { Public } from '@chienhalan5000-ecm/nest-platform/http';
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { DevPingService } from './dev-ping.service.js';

const pingSchema = z.strictObject({ id: z.uuid() });

@Controller('dev/ping')
export class DevPingController {
  constructor(private readonly pings: DevPingService) {}

  @Public()
  @Post()
  @HttpCode(202)
  ping(@Body({ schema: pingSchema }) { id }: z.infer<typeof pingSchema>) {
    return this.pings.ping(id);
  }
}
