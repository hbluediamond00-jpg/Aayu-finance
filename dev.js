// Local stand-in for Vercel: `npm run dev` with the .env.example variables set.
import http from 'node:http';
import handler from './api/index.js';

http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (v) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
  await handler(req, res);
}).listen(process.env.PORT || 3000, () => console.log('API on http://localhost:' + (process.env.PORT || 3000)));
