import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readSession } from '../auth/session-token';
import { PayablesService } from './payables.service';

@Controller('payables')
export class PayablesController {
  constructor(private readonly payables: PayablesService) {}

  @Post()
  async create(@Req() req: Request) {
    return this.payables.create(await readSession(req.headers.cookie), req.body, req.headers['idempotency-key']);
  }

  @Get()
  async list(@Req() req: Request) {
    return this.payables.list(await readSession(req.headers.cookie), req.query);
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.payables.get(await readSession(req.headers.cookie), id);
  }

  @Post(':id/payments')
  async pay(@Param('id') id: string, @Req() req: Request) {
    return this.payables.pay(await readSession(req.headers.cookie), id, req.body, req.headers['idempotency-key']);
  }

  @Get(':id/payments')
  async payments(@Param('id') id: string, @Req() req: Request) {
    return this.payables.payments(await readSession(req.headers.cookie), id, req.query);
  }
}
