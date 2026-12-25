import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LoopbackCallback } from './io.js';

const closingPage =
  '<!doctype html><meta charset="utf-8"><title>Moreflow CLI</title><p>The Moreflow CLI received the response. You can close this tab and return to the terminal.</p>';

/** Listens on 127.0.0.1, on a port the operating system picks, for the redirect that ends a browser login. */
export function listenForCallback(expectedState: string): Promise<LoopbackCallback> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let deliver: (query: URLSearchParams) => void = () => undefined;
    const received = new Promise<URLSearchParams>((settle) => {
      deliver = settle;
    });
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/callback') {
        response.writeHead(404).end();
        return;
      }
      if (settled || url.searchParams.get('state') !== expectedState) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        response.end('Invalid or unexpected authorization state.');
        return;
      }
      settled = true;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(closingPage);
      deliver(url.searchParams);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        redirectUri: `http://127.0.0.1:${port}/callback`,
        received,
        close: () =>
          new Promise<void>((closed) => {
            server.close(() => closed());
            server.closeAllConnections();
          }),
      });
    });
  });
}
