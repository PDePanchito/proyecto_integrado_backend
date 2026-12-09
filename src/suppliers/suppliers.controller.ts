import { Controller, Get, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { SuppliersService } from './suppliers.service';

@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  async list(@Req() req: Request) {
    return this.suppliers.list(await readSession(req.headers.cookie), req.query);
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.suppliers.get(await readSession(req.headers.cookie), id);
  }

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const supplier = await this.suppliers.create(await readSession(req.headers.cookie), req.body);
    res.location(`/api/suppliers/${supplier.id}`);
    return supplier;
  }

  @Patch(':id')
  async patch(@Param('id') id: string, @Req() req: Request) {
    return this.suppliers.patch(await readSession(req.headers.cookie), id, req.body);
  }
}
