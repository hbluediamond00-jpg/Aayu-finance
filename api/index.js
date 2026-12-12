import { handle, ApiError } from '../lib/actions.js';
import { verify } from '../lib/auth.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const ip = req.headers['x-real-ip'] || req.socket?.remoteAddress || '';
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    res.status(200).json(await handle(body, token, { ip }, verify));
  } catch (e) {
    if (e instanceof ApiError) return res.status(e.status).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: 'Server error. Check the Vercel logs.' });
  }
}
