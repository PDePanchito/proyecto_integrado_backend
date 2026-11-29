import { Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readSession } from '../auth/session-token';
import { JobCostsService } from './job-costs.service';
import { JobClosuresService } from './job-closures.service';

@Controller('jobs')
export class JobCostingController {
  constructor(private readonly costs: JobCostsService, private readonly closures: JobClosuresService) {}

  @Get(':id/costs')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.costs.get(await readSession(req.headers.cookie), id, req.query);
  }

  @Post(':id/close')
  @HttpCode(200)
  async close(@Param('id') id: string, @Req() req: Request) {
    return this.closures.close(await readSession(req.headers.cookie), id, req.body, req.query);
  }
}
