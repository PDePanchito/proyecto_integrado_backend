import { Controller, Get, Param, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readSession } from '../auth/session-token';
import { JobCostsService } from './job-costs.service';

@Controller('jobs')
export class JobCostingController {
  constructor(private readonly costs: JobCostsService) {}

  @Get(':id/costs')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.costs.get(await readSession(req.headers.cookie), id, req.query);
  }
}
