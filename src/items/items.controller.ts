import { Controller, Get, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { ItemsService } from './items.service';

@Controller('items')
export class ItemsController {
  constructor(private readonly items: ItemsService) {}

  @Get()
  async list(@Req() req: Request) {
    return this.items.list(await readSession(req.headers.cookie), req.query);
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.items.get(await readSession(req.headers.cookie), id);
  }

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const item = await this.items.create(await readSession(req.headers.cookie), req.body);
    res.location(`/api/items/${item.id}`);
    return item;
  }

  @Patch(':id')
  async patch(@Param('id') id: string, @Req() req: Request) {
    return this.items.patch(await readSession(req.headers.cookie), id, req.body);
  }
}
