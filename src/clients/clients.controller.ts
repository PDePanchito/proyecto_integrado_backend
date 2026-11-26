import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { ClientsService } from './clients.service';

@Controller('clients')
export class ClientsController {
  constructor(private readonly clients: ClientsService) {}

  @Get()
  async list(@Req() req: Request) {
    return this.clients.list(await readSession(req.headers.cookie), req.query);
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.clients.get(await readSession(req.headers.cookie), id);
  }

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const client = await this.clients.create(await readSession(req.headers.cookie), req.body);
    res.location(`/api/clients/${client.id}`);
    return client;
  }

  @Patch(':id')
  async patch(@Param('id') id: string, @Req() req: Request) {
    return this.clients.patch(await readSession(req.headers.cookie), id, req.body);
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@Param('id') id: string, @Req() req: Request) {
    await this.clients.delete(await readSession(req.headers.cookie), id, req.body);
  }
}
