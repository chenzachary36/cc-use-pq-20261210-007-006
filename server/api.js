import { dossier, exportEvidence } from '../dispatch/evidence.js';
import { reject } from '../dispatch/errors.js';

function json(response, body, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function payload(request) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
    reject('json_required', '请求应使用 JSON', 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16384) {
      request.resume();
      reject('too_large', '请求数据过大', 413);
    }
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    reject('invalid_json', '无法读取 JSON 对象', 400);
  }
}

const detail = /^\/api\/journeys\/([0-9a-f-]{36})(?:\/(evidence\.csv|handover|rebook|cancel|correct|verify))?$/;

export async function api(desk, request, response, url) {
  const path = url.pathname;
  if (request.method === 'GET') {
    if (path === '/api/layout') {
      const { legs, ...compact } = desk.schedule();
      return json(response, compact);
    }
    if (path === '/api/board') return json(response, { jobs: desk.board() });
    if (path === '/api/capacity') {
      const place = url.searchParams.get('place') ?? '';
      if (place && !desk.schedule().facilities.some(facility => facility.id === place)) {
        reject('unknown_facility', '查不到该场站', 404);
      }
      return json(response, { legs: desk.capacity(place) });
    }
  }

  if (request.method === 'POST') {
    if (path === '/api/preview') return json(response, desk.preview(await payload(request)));
    if (path === '/api/journeys') {
      return json(response, desk.action('book', null, request.headers['x-desk-request'], await payload(request)), 201);
    }
  }
  const match = detail.exec(path);
  if (match) {
    const [, id, command] = match;
    if (request.method === 'GET' && command === 'evidence.csv') {
      const csv = exportEvidence(desk.get(id), desk.schedule());
      response.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="transfer-' + id + '.csv"',
        'Cache-Control': 'no-store',
      });
      response.end(csv);
      return;
    }
    if (request.method === 'GET' && !command) return json(response, dossier(desk.get(id)));
    if (request.method === 'POST' && command && command !== 'evidence.csv') {
      return json(response, desk.action(command, id, request.headers['x-desk-request'], await payload(request)));
    }
    reject('method', '该入口不支持此操作', 405);
  }
  reject('unknown_endpoint', '查不到该服务入口', 404);
}
