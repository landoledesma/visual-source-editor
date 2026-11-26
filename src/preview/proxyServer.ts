import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import type { Duplex } from 'node:stream';
import * as tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import type { RuntimeInjector } from './injector';
import { isPreviewRequest } from './previewRequests';
import type { PreviewServer } from './serverTypes';

const STRIPPED_FRAME_HEADERS = new Set([
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'cross-origin-embedder-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
]);

const MAX_HTML_BYTES = 12 * 1024 * 1024;

const loopbackLookup: net.LookupFunction = (_hostname, options, callback) => {
  const addresses = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
  const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family;
  const bound = family ? addresses.filter((entry) => entry.family === family) : addresses;
  if (options.all) {
    callback(null, bound);
  } else {
    callback(null, bound[0].address, bound[0].family);
  }
};

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLocaleLowerCase();
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '::1' ||
    normalized === '0.0.0.0' ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

export function parseLocalPreviewUrl(value: string): URL {
  let target: URL;
  try {
    target = new URL(value);
  } catch {
    throw new Error('Enter a valid URL such as http://localhost:5173.');
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    throw new Error('Only HTTP and HTTPS preview URLs are supported.');
  }
  if (!isLoopbackHostname(target.hostname)) {
    throw new Error('Preview URLs are restricted to localhost/loopback hosts.');
  }
  if (target.username || target.password) {
    throw new Error('Remove the username and password from the preview URL.');
  }
  return target;
}

export class ReverseProxyServer implements PreviewServer {
  public readonly port: number;
  public readonly url: string;
  public readonly label: string;
  private readonly upstreamHostname: string;
  private readonly sockets = new Set<Duplex>();

  private constructor(
    private readonly server: http.Server,
    private readonly target: URL,
    port: number,
  ) {
    this.port = port;
    this.upstreamHostname = target.hostname === '0.0.0.0'
      ? '127.0.0.1'
      : target.hostname.replace(/^\[|\]$/g, '');
    const initialPath = `${target.pathname || '/'}${target.search}`;
    this.url = `http://127.0.0.1:${port}${initialPath}`;
    this.label = target.toString();
  }

  public static async start(target: URL, injector: RuntimeInjector): Promise<ReverseProxyServer> {
    const previewTarget = parseLocalPreviewUrl(target.href);
    let instance: ReverseProxyServer | undefined;
    const server = http.createServer((request, response) => {
      void instance?.handleRequest(request, response, injector);
    });
    server.on('upgrade', (request, socket, head) => {
      instance?.handleUpgrade(request, socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    instance = new ReverseProxyServer(server, previewTarget, address.port);
    server.on('connection', (socket) => {
      instance?.sockets.add(socket);
      socket.once('close', () => instance?.sockets.delete(socket));
    });
    return instance;
  }

  public async dispose(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async handleRequest(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    injector: RuntimeInjector,
  ): Promise<void> {
    if (!isPreviewRequest(request.headers, this.port)) {
      response.writeHead(403).end();
      return;
    }
    const transport = this.target.protocol === 'https:' ? https : http;
    const headers: http.OutgoingHttpHeaders = { ...request.headers };
    headers.host = this.target.host;
    headers['accept-encoding'] = 'identity';
    this.rewriteRequestOrigin(headers);

    const upstream = transport.request(
      {
        protocol: this.target.protocol,
        hostname: this.upstreamHostname,
        lookup: loopbackLookup,
        port: this.target.port || (this.target.protocol === 'https:' ? 443 : 80),
        method: request.method,
        path: request.url || '/',
        headers,
      },
      (upstreamResponse) => {
        const contentType = String(upstreamResponse.headers['content-type'] ?? '');
        const contentEncoding = upstreamResponse.headers['content-encoding'];
        const isHtml = /(?:text\/html|application\/xhtml\+xml)/i.test(contentType) && !contentEncoding;
        if (!isHtml) {
          this.writeResponseHeaders(response, upstreamResponse.headers, false);
          response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.statusMessage);
          upstreamResponse.pipe(response);
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        upstreamResponse.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes <= MAX_HTML_BYTES) {
            chunks.push(chunk);
          }
        });
        upstreamResponse.on('end', () => {
          if (totalBytes > MAX_HTML_BYTES) {
            response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            response.end('Visual Source Editor: HTML response is too large to inject safely.');
            return;
          }
          const injected = injector.inject(Buffer.concat(chunks).toString('utf8'));
          this.writeResponseHeaders(response, upstreamResponse.headers, true);
          response.setHeader('content-length', Buffer.byteLength(injected));
          response.setHeader('cache-control', 'no-store');
          response.writeHead(upstreamResponse.statusCode ?? 200, upstreamResponse.statusMessage);
          response.end(injected);
        });
      },
    );

    upstream.on('error', (error: NodeJS.ErrnoException) => {
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      }
      const detail = error.message || error.code || error.name;
      response.end([
        `Visual Source Editor could not reach ${this.target.origin} (${detail}).`,
        'Start your development server and verify its URL, then reopen or reload the preview.',
        'For a local HTML file, use Visual Source Editor: Open Static HTML.',
      ].join('\n'));
    });
    request.pipe(upstream);
  }

  private writeResponseHeaders(
    response: http.ServerResponse,
    headers: http.IncomingHttpHeaders,
    injectedHtml: boolean,
  ): void {
    response.setHeader('cross-origin-resource-policy', 'same-origin');
    for (const [name, value] of Object.entries(headers)) {
      const lowerName = name.toLocaleLowerCase();
      if (
        value === undefined ||
        STRIPPED_FRAME_HEADERS.has(lowerName) ||
        (injectedHtml &&
          ['content-length', 'content-encoding', 'etag', 'transfer-encoding'].includes(lowerName))
      ) {
        continue;
      }
      if (lowerName === 'location') {
        response.setHeader(name, this.rewriteLocation(String(value)));
      } else if (lowerName === 'set-cookie' && Array.isArray(value)) {
        response.setHeader(
          name,
          value.map((cookie) => cookie.replace(/;\s*Domain=[^;]+/gi, '')),
        );
      } else {
        response.setHeader(name, value);
      }
    }
  }

  private rewriteLocation(value: string): string {
    try {
      const location = new URL(value, this.target);
      if (location.origin === this.target.origin) {
        return `${location.pathname}${location.search}${location.hash}`;
      }
    } catch {
      // Preserve malformed or relative Location values exactly as supplied.
    }
    return value;
  }

  private rewriteRequestOrigin(headers: http.OutgoingHttpHeaders): void {
    if (headers.origin) {
      headers.origin = this.target.origin;
    }
    if (headers.referer) {
      try {
        const referer = new URL(String(headers.referer));
        if (referer.origin === new URL(this.url).origin) {
          headers.referer = `${this.target.origin}${referer.pathname}${referer.search}`;
          return;
        }
      } catch {
        // An invalid referrer should not be sent upstream.
      }
      delete headers.referer;
    }
  }

  private handleUpgrade(request: http.IncomingMessage, clientSocket: Duplex, head: Buffer): void {
    if (!isPreviewRequest(request.headers, this.port)) {
      clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const port = Number(this.target.port || (this.target.protocol === 'https:' ? 443 : 80));
    const onConnected = (upstreamSocket: net.Socket): void => {
      const headers = { ...request.headers, host: this.target.host };
      this.rewriteRequestOrigin(headers);
      const lines = [`${request.method ?? 'GET'} ${request.url ?? '/'} HTTP/${request.httpVersion}`];
      for (const [name, value] of Object.entries(headers)) {
        if (value === undefined) {
          continue;
        }
        if (Array.isArray(value)) {
          value.forEach((item) => lines.push(`${name}: ${item}`));
        } else {
          lines.push(`${name}: ${value}`);
        }
      }
      upstreamSocket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
    };

    const options = { host: this.upstreamHostname, port, lookup: loopbackLookup };
    const upstreamSocket = this.target.protocol === 'https:'
      ? tls.connect({ ...options, servername: net.isIP(options.host) ? undefined : options.host }, () =>
        onConnected(upstreamSocket),
      )
      : net.connect(options, () => onConnected(upstreamSocket));
    this.sockets.add(upstreamSocket);
    upstreamSocket.once('close', () => this.sockets.delete(upstreamSocket));
    upstreamSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstreamSocket.destroy());
  }
}
