import { runReminders } from '../lib/reminders.js';
import { same } from '../lib/auth.js';

// Vercel calls this once a day with "Authorization: Bearer <CRON_SECRET>".
export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !same(req.headers.authorization || '', `Bearer ${secret}`))
    return res.status(401).json({ error: 'Not allowed' });
  try {
    const result = await runReminders();
    res.status(result.failed ? 502 : 200).json(result);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Reminders failed. Check the Vercel logs.' });
  }
}
