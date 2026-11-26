import type { IncomingHttpHeaders } from 'node:http';

export function isPreviewRequest(headers: IncomingHttpHeaders, port: number): boolean {
  const host = `127.0.0.1:${port}`;
  return headers.host === host && (headers.origin === undefined || headers.origin === `http://${host}`);
}
