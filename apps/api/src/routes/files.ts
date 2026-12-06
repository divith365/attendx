import { Hono } from 'hono';
import type { AppEnv } from '../types.js';
import { verifyFileSignature } from '../lib/crypto.js';

const fileRoutes = new Hono<AppEnv>();

fileRoutes.get('/files', async (c) => {
  const key = c.req.query('key') || '';
  const exp = c.req.query('exp') || '';
  const sig = c.req.query('sig') || '';

  if (!key || !exp || !sig) {
    return c.json({ error: 'Missing signed URL parameters' }, 400);
  }

  const valid = await verifyFileSignature(key, exp, sig, c.env.FILE_SIGNING_SECRET);
  if (!valid) {
    return c.json({ error: 'Invalid or expired file URL' }, 403);
  }

  const obj = await c.env.SELFIE_BUCKET.get(key);
  if (!obj) {
    return c.json({ error: 'File not found' }, 404);
  }

  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType || 'image/jpeg');
  headers.set('Cache-Control', 'private, max-age=300');
  return new Response(obj.body, { headers });
});

export default fileRoutes;
