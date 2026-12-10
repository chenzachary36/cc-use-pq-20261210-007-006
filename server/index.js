import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDesk } from '../dispatch/store.js';
import { DeskError, reject } from '../dispatch/errors.js';
import { api } from './api.js';

const outputs = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/desk.css', ['desk.css', 'text/css; charset=utf-8']],
]);
const asset = /^\/assets\/[\w.-]+\.js$/;

async function staticFile(response, root, path) {
  const file = outputs.get(path) ?? (asset.test(path) ? [path.slice(1), 'text/javascript; charset=utf-8'] : null);
  if (!file) reject('unknown_page', '找不到页面', 404);
  const [name, contentType] = file;
  const data = await readFile(join(root, name));
  response.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': asset.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(data);
}

export function makeServer({ root, database = ':memory:', fixture }) {
  const desk = openDesk(database, fixture);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        await api(desk, request, response, url);
      } else if (request.method === 'GET') {
        await staticFile(response, root, url.pathname);
      } else {
        reject('method', '该入口不支持此操作', 405);
      }
    } catch (error) {
      if (response.destroyed) return;
      const known = error instanceof DeskError;
      const missing = error.code === 'ENOENT';
      if (!known && !missing) console.error(error);
      response.writeHead(known ? error.status : missing ? 404 : 500,
        { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({
        code: known ? error.code : missing ? 'missing_file' : 'internal',
        message: known ? error.message : missing ? '找不到文件，请确认已构建前端' : '办理暂不可用',
        details: known ? error.details : undefined,
      }));
    }
  });
  server.once('close', () => desk.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(process.env.TRANSFER_WEB || 'dist/split');
  const database = resolve(process.env.TRANSFER_DB || 'var/transfer.sqlite3');
  mkdirSync(dirname(database), { recursive: true });
  makeServer({ root, database }).listen(Number(process.env.PORT || 4187), '127.0.0.1', function ready() {
    console.log('联运交接台 http://127.0.0.1:' + this.address().port);
  });
}
