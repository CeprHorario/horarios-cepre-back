import { Logger } from '@nestjs/common';
import express from 'express';
import request from 'supertest';
import { auditHttp } from './audit-http';

async function audited(headers: Record<string, string>) {
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  const app = express();
  app.use(auditHttp());
  app.get('/partes', (req, res) => {
    Object.assign(req, { user: { userId: 'u1', role: 'monitor' } });
    res.sendStatus(200);
  });
  try {
    await request(app).get('/partes').set(headers).expect(200);
    return JSON.parse(log.mock.calls[0][0] as string) as Record<string, unknown>;
  } finally {
    log.mockRestore();
  }
}

describe('auditHttp', () => {
  it('asocia la cuenta con la IP real que envía Cloudflare', async () => {
    expect(
      await audited({ 'CF-Connecting-IP': '203.0.113.7', Cookie: 'secreto' }),
    ).toEqual({
      requestId: expect.any(String) as string,
      actorId: 'u1',
      role: 'monitor',
      ip: '203.0.113.7',
      method: 'GET',
      route: '/partes',
      status: 200,
    });
  });

  it('sin Cloudflare usa la IP de la conexión y nunca registra texto arbitrario', async () => {
    expect((await audited({})).ip).toMatch(/127\.0\.0\.1|::1/);
    expect((await audited({ 'CF-Connecting-IP': 'no es una IP' })).ip).toBeNull();
  });
});
