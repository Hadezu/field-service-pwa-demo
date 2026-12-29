import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const sample = '/samples/field-kit/';
const html = 'text/html; charset=utf-8';
const js = 'text/javascript; charset=utf-8';
const plain = 'text/plain; charset=utf-8';
const assets = new Map([
  ['index.html', html],
  ['app.js', js], ['copy.js', js], ['model.js', js], ['storage.js', js], ['sw.js', js],
  ['field-kit.css', 'text/css; charset=utf-8'],
  ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['icon-192.png', 'image/png'], ['icon-512.png', 'image/png'],
]);

const securityHeaders = {
  'cache-control': 'no-store',
  'content-security-policy': [
    "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
    "form-action 'self'", "script-src 'self'", "style-src 'self'", "worker-src 'self'",
  ].join('; '),
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
};

function send(response, method, status, content, type = plain) {
  response.writeHead(status, {
    ...securityHeaders,
    'content-type': type,
    'content-length': Buffer.byteLength(content),
  });
  response.end(method === 'HEAD' ? undefined : content);
}

export async function createFieldKitServer(assetDirectory = fileURLToPath(new URL('./public/samples/field-kit/', import.meta.url))) {
  const root = await realpath(assetDirectory);
  return createServer(async (request, response) => {
    const { method, url = '' } = request;
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('allow', 'GET, HEAD');
      send(response, method, 405, 'Method not allowed');
      return;
    }

    const [path, query] = url.split('?', 2);
    if (path === '/' || path === sample.slice(0, -1)) {
      const lang = new URLSearchParams(query).get('lang');
      response.writeHead(308, {
        ...securityHeaders,
        location: lang === 'en' || lang === 'pl' ? sample + '?lang=' + lang : sample,
      }).end();
      return;
    }
    if (path === '/robots.txt') {
      send(response, method, 200, 'User-agent: *\nDisallow: /\n');
      return;
    }

    const filename = path === sample ? 'index.html' : path.startsWith(sample) ? path.slice(sample.length) : '';
    const type = assets.get(filename);
    if (!type) {
      send(response, method, 404, 'Not found');
      return;
    }
    let bytes;
    try {
      const asset = await realpath(join(root, filename));
      if (dirname(asset) === root) bytes = await readFile(asset);
    } catch {
      // Missing or unreadable local assets get the same response as an unknown route.
    }
    if (!bytes) {
      send(response, method, 404, 'Not found');
      return;
    }
    send(response, method, 200, bytes, type);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const server = await createFieldKitServer();
  server.listen(4206, '127.0.0.1', () => {
    console.log('Field Kit: http://127.0.0.1:4206/samples/field-kit/?lang=en');
  });
}
