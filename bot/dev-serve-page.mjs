// Local test page for "Sign in with Google" before it goes public.
// Serves ../web/ at http://localhost:8788/app/ and an api.json that points at the local web API (127.0.0.1:8787)
// with the Google client ID turned on. http://localhost:8788 is an authorised JavaScript origin of the OAuth client
// and is in web.ts's CORS list, so the GIS popup and the API calls work from this page only.
// Usage: node dev-serve-page.mjs [clientId]   (default: google-client-id.txt next to this file)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(here, '..', 'web');
const idFile = path.join(here, 'google-client-id.txt');
const clientId = process.argv[2] || (fs.existsSync(idFile) ? fs.readFileSync(idFile, 'utf8').trim() : '');
if (!clientId) { console.error('no client id (argument or google-client-id.txt)'); process.exit(2); }
const apiJson = JSON.stringify({ base: 'http://127.0.0.1:8787', googleClientId: clientId });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/api.json') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(apiJson); }
  if (u.pathname === '/' || u.pathname === '/app') { res.writeHead(302, { location: '/app/' }); return res.end(); }
  if (!u.pathname.startsWith('/app/')) { res.writeHead(404); return res.end(); }
  const rel = u.pathname.slice('/app/'.length) || 'index.html';
  const file = path.join(web, path.normalize(rel));
  if (!file.startsWith(web) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(8788, '127.0.0.1', () => console.log(`http://localhost:8788/app/ (client ${clientId.slice(0, 12)}…)`));
