import { ConfigService } from '@nestjs/config';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { SessionObjectStorage } from './session-object-storage.service';
import { MAX_SESSION_FILE_SIZE } from './session-file.validation';

describe('SessionObjectStorage download', () => {
  let handle: (response: ServerResponse) => void;
  const server = createServer((_, response) => handle(response));
  let storage: SessionObjectStorage;

  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    storage = new SessionObjectStorage(
      new ConfigService({
        STORAGE_EMULATOR_HOST: `http://127.0.0.1:${port}`,
        GOOGLE_CLOUD_PROJECT: 'storage-test',
      }),
    );
  });

  afterAll(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  });

  it('rejects on time and survives headers arriving after the deadline', async () => {
    const request = new Promise<ServerResponse>((resolve) => {
      handle = resolve;
    });
    const expired = expect(
      storage.download('captures', 'late.webp', '123', 200),
    ).rejects.toThrow('Storage read timed out');
    const response = await request;
    await expired;
    response.end('late bytes');

    handle = (next) => next.end('next download');
    await expect(
      storage.download('captures', 'next.webp', '123', 2000),
    ).resolves.toEqual(Buffer.from('next download'));
  });

  it('times out a download with headers but no complete body', async () => {
    handle = (response) => response.write('partial');
    await expect(
      storage.download('captures', 'partial.webp', '123', 200),
    ).rejects.toThrow('Storage read timed out');
  });

  it('rejects oversized objects', async () => {
    handle = (response) =>
      response.end(Buffer.alloc(MAX_SESSION_FILE_SIZE + 1));
    await expect(
      storage.download('captures', 'oversized.webp', '123'),
    ).rejects.toThrow('Storage object too large');
  });
});
