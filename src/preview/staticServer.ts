import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import type { RuntimeInjector } from './injector';
import { isPreviewRequest } from './previewRequests';
import type { PreviewServer } from './serverTypes';

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function isPublicPath(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && !relative.split(path.sep).some((part) => part.startsWith('.'));
}

export class StaticPreviewServer implements PreviewServer {
  public readonly port: number;
  public readonly url: string;
  public readonly label: string;

  private constructor(
    private readonly server: http.Server,
    private readonly rootDirectory: string,
    private readonly htmlFile: string,
    relativePath: string,
    port: number,
  ) {
    this.port = port;
    const encodedPath = relativePath
      .split(path.sep)
      .map(encodeURIComponent)
      .join('/');
    this.url = `http://127.0.0.1:${port}/${encodedPath}`;
    this.label = htmlFile;
  }

  public static async start(
    rootDirectory: string,
    htmlFile: string,
    injector: RuntimeInjector,
  ): Promise<StaticPreviewServer> {
    const realRoot = await fs.realpath(rootDirectory);
    const realHtml = await fs.realpath(htmlFile);
    const relativePath = path.relative(rootDirectory, htmlFile);
    if (!isPublicPath(rootDirectory, htmlFile) || !isPublicPath(realRoot, realHtml)) {
      throw new Error('Choose a visible HTML file inside the preview directory.');
    }
    let instance: StaticPreviewServer | undefined;
    const server = http.createServer((request, response) => {
      void instance?.handleRequest(request, response, injector);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    instance = new StaticPreviewServer(
      server, realRoot, path.join(realRoot, relativePath), relativePath, address.port,
    );
    return instance;
  }

  public async dispose(): Promise<void> {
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
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' });
      response.end();
      return;
    }

    try {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      const decodedPath = decodeURIComponent(requestUrl.pathname).replace(/^[/\\]+/, '');
      let filePath = path.resolve(this.rootDirectory, decodedPath);
      if (!isPublicPath(this.rootDirectory, filePath)) {
        response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('Forbidden');
        return;
      }

      try {
        const stat = await fs.stat(filePath);
        if (stat.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
        }
      } catch {
        if (!path.extname(filePath)) {
          filePath = this.htmlFile;
        } else {
          throw new Error('Not found');
        }
      }

      const realFile = await fs.realpath(filePath);
      if (!isPublicPath(this.rootDirectory, realFile)) {
        response.writeHead(403).end();
        return;
      }
      if (!(await fs.stat(realFile)).isFile()) {
        response.writeHead(404).end();
        return;
      }
      const bytes = await fs.readFile(realFile);
      const extension = path.extname(filePath).toLocaleLowerCase();
      const isHtml = extension === '.html' || extension === '.htm';
      const body = isHtml ? Buffer.from(injector.inject(bytes.toString('utf8'))) : bytes;
      response.writeHead(200, {
        'content-type': MIME_TYPES[extension] ?? 'application/octet-stream',
        'content-length': body.length,
        'cache-control': isHtml ? 'no-store' : 'no-cache',
        'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
      });
      if (request.method === 'HEAD') {
        response.end();
      } else {
        response.end(body);
      }
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found');
    }
  }
}
