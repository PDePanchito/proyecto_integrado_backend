import { Controller, Get, Header, Query } from '@nestjs/common';
import { RequestValidationError } from '../http/request-validation.error';

@Controller('health')
export class HealthController {
  @Get()
  @Header('Cache-Control', 'no-store')
  health(@Query() query: Record<string, unknown>) {
    if (Object.keys(query).length > 0) {
      throw new RequestValidationError([
        { field: 'query', code: 'UNEXPECTED_PARAMETER' },
      ]);
    }
    return { status: 'ok' };
  }
}
