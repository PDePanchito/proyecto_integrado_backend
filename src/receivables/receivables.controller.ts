import { Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { readSession } from '../auth/session-token';
import { ReceivablesService } from './receivables.service';

@Controller('receivables')
export class ReceivablesController {
  constructor(private readonly receivables: ReceivablesService) {}

  @Post()
  async create(@Req() req: Request) {
    return this.receivables.create(await readSession(req.headers.cookie), req.body, req.headers['idempotency-key']);
  }

  @Get()
  async list(@Req() req: Request) {
    return this.receivables.list(await readSession(req.headers.cookie), req.query);
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.receivables.get(await readSession(req.headers.cookie), id);
  }

  @Post(':id/payments')
  async pay(@Param('id') id: string, @Req() req: Request) {
    return this.receivables.pay(await readSession(req.headers.cookie), id, req.body, req.headers['idempotency-key']);
  }

  @Get(':id/payments')
  async payments(@Param('id') id: string, @Req() req: Request) {
    return this.receivables.payments(await readSession(req.headers.cookie), id, req.query);
  }
}
