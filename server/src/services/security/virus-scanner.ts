import { createConnection } from 'node:net';

export interface VirusScanner {
  scan(bytes: Buffer): Promise<void>;
}

export class MalwareDetectedError extends Error {
  constructor() {
    super('ClamAV found malware in the uploaded report');
    this.name = 'MalwareDetectedError';
  }
}

export class DisabledVirusScanner implements VirusScanner {
  async scan(_bytes: Buffer): Promise<void> {}
}

export class ClamAvVirusScanner implements VirusScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  async scan(bytes: Buffer): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: this.host, port: this.port });
      let response = '';
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(error);
      };

      socket.setTimeout(this.timeoutMs, () => fail(new Error('ClamAV scan timed out')));
      socket.on('error', (error) => fail(new Error(`ClamAV scanner unavailable: ${error.message}`)));
      socket.on('data', (chunk: Buffer) => { response += chunk.toString('utf8'); });
      socket.on('close', () => {
        if (settled) return;
        settled = true;
        if (/\bFOUND\b/.test(response)) return reject(new MalwareDetectedError());
        if (/\bOK\b/.test(response) && !/\bERROR\b/.test(response)) return resolve();
        reject(new Error(`ClamAV returned an invalid scan response: ${response.replace(/[\0\r\n]/g, ' ').slice(0, 200)}`));
      });

      socket.on('connect', () => {
        void (async () => {
          try {
            await write(socket, Buffer.from('zINSTREAM\0'));
            const chunkSize = 64 * 1024;
            for (let offset = 0; offset < bytes.length; offset += chunkSize) {
              const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
              const size = Buffer.allocUnsafe(4);
              size.writeUInt32BE(chunk.length, 0);
              await write(socket, size);
              await write(socket, chunk);
            }
            await write(socket, Buffer.alloc(4));
          } catch (error) {
            fail(error instanceof Error ? error : new Error('Could not send file to ClamAV'));
          }
        })();
      });
    });
  }
}

function write(socket: ReturnType<typeof createConnection>, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.write(data, (error) => error ? reject(error) : resolve());
  });
}
