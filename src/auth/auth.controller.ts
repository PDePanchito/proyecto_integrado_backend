import { Controller, Get, HttpCode, Param, Post, Req, Res, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { loginInput } from './login-input';
import { PasswordRecoveryService } from './password-recovery.service';
import { readSession, sessionCookie } from './session-token';

const cookieOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly recovery: PasswordRecoveryService) {}

  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (req.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new UnsupportedMediaTypeException();
    }
    const { username, password } = loginInput(req.body);
    const previous = await readSession(req.headers.cookie);
    const { token, view } = await this.auth.login(username, password, previous);
    res.cookie(sessionCookie, token, { ...cookieOptions, expires: view.expiresAt });
    return view;
  }

  @Get('session')
  async session(@Req() req: Request) {
    return this.auth.session(await readSession(req.headers.cookie), false);
  }

  @Post('session/activity')
  @HttpCode(200)
  async activity(@Req() req: Request) {
    return this.auth.session(await readSession(req.headers.cookie), true);
  }

  @Get('accounts')
  async accounts(@Req() req: Request) {
    return this.auth.listAccounts(await readSession(req.headers.cookie), req.query);
  }

  @Post('accounts/:id/password-recovery')
  @HttpCode(201)
  async issuePasswordRecovery(@Param('id') id: string, @Req() req: Request) {
    return this.recovery.issue(await readSession(req.headers.cookie), id);
  }

  @Post('password-recovery/complete')
  @HttpCode(204)
  async completePasswordRecovery(@Req() req: Request) {
    if (!req.is('application/json')) throw new UnsupportedMediaTypeException();
    await this.recovery.complete(req.body);
  }

  @Post('accounts/:id/deactivate')
  @HttpCode(204)
  async deactivate(@Param('id') id: string, @Req() req: Request) {
    await this.auth.deactivateAccount(await readSession(req.headers.cookie), id);
  }

  @Post('accounts/:id/reactivate')
  @HttpCode(204)
  async reactivate(@Param('id') id: string, @Req() req: Request) {
    await this.auth.reactivateAccount(await readSession(req.headers.cookie), id);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(await readSession(req.headers.cookie));
    res.cookie(sessionCookie, '', { ...cookieOptions, maxAge: 0 });
  }
}
