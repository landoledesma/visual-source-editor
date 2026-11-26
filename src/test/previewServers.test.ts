import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { RuntimeInjector } from '../preview/injector';
import { isPreviewRequest } from '../preview/previewRequests';
import { parseLocalPreviewUrl, ReverseProxyServer } from '../preview/proxyServer';
import { StaticPreviewServer } from '../preview/staticServer';

const injector = {
  inject: (html: string) => html.replace('</body>', '<i data-test-runtime></i></body>'),
} as unknown as RuntimeInjector;

describe('preview servers', () => {
  const servers: Array<{ dispose(): Promise<void> }> = [];
  const temporaryDirectories: string[] = [];

  after(async () => {
    await Promise.all(servers.map((server) => server.dispose()));
    await Promise.all(
      temporaryDirectories.map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  it('accepts loopback URLs and rejects remote hosts', () => {
    assert.equal(parseLocalPreviewUrl('http://localhost:5173').port, '5173');
    assert.throws(() => parseLocalPreviewUrl('https://example.com'), /loopback/i);
    assert.throws(() => parseLocalPreviewUrl('http://example@localhost:5173'), /username and password/i);
  });

  it('requires the preview host and a matching Origin when present', () => {
    const port = 8123;
    const host = `127.0.0.1:${port}`;
    assert.ok(isPreviewRequest({ host }, port));
    assert.ok(isPreviewRequest({ host, origin: `http://${host}` }, port));
    assert.equal(isPreviewRequest({ host: 'localhost:8123' }, port), false);
    assert.equal(isPreviewRequest({ host, origin: 'http://127.0.0.1:8124' }, port), false);
  });

  it('proxies and injects a local development server response', async () => {
    let upstreamOrigin: string | undefined;
    const upstream = createServer((request, response) => {
      upstreamOrigin = request.headers.origin;
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
      });
      response.end('<!doctype html><body><h1>Proxy copy</h1></body>');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const proxy = await ReverseProxyServer.start(
      new URL(`http://preview.localhost:${upstreamPort}`),
      injector,
    );
    servers.push(proxy, { dispose: () => new Promise((resolve) => upstream.close(() => resolve())) });

    const response = await fetch(proxy.url, { headers: { origin: new URL(proxy.url).origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-frame-options'), null);
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(upstreamOrigin, `http://preview.localhost:${upstreamPort}`);
    assert.match(await response.text(), /data-test-runtime/);
  });

  it('explains how to recover when the development server is offline', async () => {
    const upstream = createServer();
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const target = new URL(`http://localhost:${(upstream.address() as AddressInfo).port}`);
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    const proxy = await ReverseProxyServer.start(target, injector);
    servers.push(proxy);

    const response = await fetch(proxy.url);
    assert.equal(response.status, 502);
    const message = await response.text();
    assert.ok(message.includes(target.origin));
    assert.match(message, /ECONNREFUSED|connect/);
    assert.match(message, /Start your development server/);
    assert.match(message, /Open Static HTML/);
  });

  it('forwards same-origin WebSocket upgrades for development server hot reload', async () => {
    const upstream = createServer();
    let forwarded: { path?: string; origin?: string } | undefined;
    upstream.on('upgrade', (incoming, socket) => {
      forwarded = { path: incoming.url, origin: incoming.headers.origin };
      socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamOrigin = `http://localhost:${(upstream.address() as AddressInfo).port}`;
    const proxy = await ReverseProxyServer.start(new URL(upstreamOrigin), injector);
    servers.push(proxy, { dispose: () => new Promise((resolve) => upstream.close(() => resolve())) });

    const endpoint = new URL('/_next/webpack-hmr', proxy.url);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const connection = request(endpoint, {
        headers: { connection: 'Upgrade', upgrade: 'websocket', origin: endpoint.origin },
      });
      connection.once('upgrade', (response, socket) => {
        socket.destroy();
        resolve(response.statusCode);
      });
      connection.once('response', (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      connection.once('error', reject);
      connection.end();
    });

    assert.equal(status, 101);
    assert.deepEqual(forwarded, { path: '/_next/webpack-hmr', origin: upstreamOrigin });
  });

  it('serves and injects static HTML while preserving assets', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'visual-source-editor-'));
    temporaryDirectories.push(directory);
    const htmlFile = join(directory, 'index.html');
    await writeFile(htmlFile, '<!doctype html><body><h1>Static copy</h1></body>');
    await writeFile(join(directory, 'app.js'), 'window.staticAssetLoaded = true;');
    const server = await StaticPreviewServer.start(directory, htmlFile, injector);
    servers.push(server);

    const htmlResponse = await fetch(server.url);
    assert.match(await htmlResponse.text(), /data-test-runtime/);
    const assetResponse = await fetch(new URL('/app.js', server.url));
    assert.equal(await assetResponse.text(), 'window.staticAssetLoaded = true;');
  });

  it('rejects selecting hidden files and files linked from outside the static preview directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'visual-source-editor-'));
    temporaryDirectories.push(directory);
    const otherDirectory = await mkdtemp(join(tmpdir(), 'visual-source-editor-'));
    temporaryDirectories.push(otherDirectory);
    await writeFile(join(directory, '.draft.html'), '<h1>Draft</h1>');
    await writeFile(join(otherDirectory, 'index.html'), '<h1>Other project</h1>');
    await symlink(otherDirectory, join(directory, 'linked'), 'junction');

    for (const file of ['.draft.html', join('linked', 'index.html')]) {
      await assert.rejects(StaticPreviewServer.start(directory, join(directory, file), injector), /visible HTML file/);
    }
  });
});
