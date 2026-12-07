import { Body, Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  AccountDeletionService,
  formatDeletionDate,
} from './account-deletion.service';
import {
  adminPage,
  codePage,
  emailPage,
  scheduledPage,
} from './account-deletion.page';

const HTML = 'text/html; charset=utf-8';

// Form values arrive untrusted and may be missing or repeated
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Public web pages at /delete-account (outside the api/v1 prefix). */
@ApiExcludeController()
@Controller('delete-account')
export class AccountDeletionController {
  constructor(private readonly service: AccountDeletionService) {}

  @Get()
  @Header('Content-Type', HTML)
  form(@Query('id') id?: string) {
    return emailPage(text(id));
  }

  @Post()
  @HttpCode(200)
  @Header('Content-Type', HTML)
  async sendCode(@Body() body: Record<string, unknown>) {
    const id = text(body.id);
    const email = text(body.email);
    if (!email) return emailPage(id, 'Enter your account email.');

    await this.service.requestCode(email, id || undefined);
    return codePage(id, email);
  }

  @Post('confirm')
  @HttpCode(200)
  @Header('Content-Type', HTML)
  async confirm(@Body() body: Record<string, unknown>) {
    const id = text(body.id);
    const email = text(body.email);
    if (!email) return emailPage(id, 'Enter your account email.');

    const result = await this.service.confirm(
      email,
      text(body.code),
      id || undefined,
    );

    if (result.status === 'scheduled') {
      return scheduledPage(formatDeletionDate(result.deleteOn));
    }
    if (result.status === 'admin') return adminPage();
    return codePage(id, email, 'That code is wrong or has expired.');
  }
}
