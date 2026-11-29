import { Controller, Get, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readSession } from '../auth/session-token';
import { LaborRatesService } from './labor-rates.service';

@Controller('costing/labor-rates')
export class LaborRatesController {
  constructor(private readonly rates: LaborRatesService) {}

  @Get()
  async list(@Req() req: Request) {
    return this.rates.list(await readSession(req.headers.cookie), req.query);
  }

  @Post()
  async create(@Req() req: Request) {
    return this.rates.create(await readSession(req.headers.cookie), req.body);
  }
}
