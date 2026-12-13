import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { readSession } from '../auth/session-token';
import { PurchaseOrdersService } from './purchase-orders.service';

@Controller('purchase-orders')
export class PurchaseOrdersController {
  constructor(private readonly orders: PurchaseOrdersService) {}

  @Get()
  async list(@Req() req: Request) {
    return this.orders.list(await readSession(req.headers.cookie), req.query);
  }

  // Declared before ':id' so the literal path is not read as an order ID.
  @Get('item-options')
  async itemOptions(@Req() req: Request) {
    return this.orders.itemOptions(await readSession(req.headers.cookie), req.query);
  }

  @Get(':id')
  async get(@Param('id') id: string, @Req() req: Request) {
    return this.orders.get(await readSession(req.headers.cookie), id);
  }

  @Post()
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const order = await this.orders.create(await readSession(req.headers.cookie), req.body);
    res.location(`/api/purchase-orders/${order.id}`);
    return order;
  }
}
