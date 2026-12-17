export const dynamic = 'force-dynamic';

import fs from 'fs';
import path from 'path';
import { getDb, ensureDatabaseReady, readTable } from '@/lib/db';

export async function GET(req) {
  try {
    await ensureDatabaseReady();
    const rows = await readTable('ui_configs');
    const pub = rows.find((r) => r.key === 'published');
    let favUrl = '';
    if (pub?.config_json) {
      try {
        const cfg = JSON.parse(pub.config_json);
        favUrl = String(cfg.browserFaviconUrl || '').trim();
      } catch (e) {}
    }

    if (favUrl) {
      if (favUrl.startsWith('data:image/')) {
        const m = favUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (m) {
          return new Response(Buffer.from(m[2], 'base64'), {
            status: 200,
            headers: { 'Content-Type': m[1], 'Cache-Control': 'no-cache, must-revalidate' }
          });
        }
      }
      const mediaMatch = favUrl.match(/\/api\/media\/([a-zA-Z0-9-]+)/);
      if (mediaMatch) {
        const mRes = await getDb().execute({
          sql: 'SELECT mime_type, data_base64 FROM media_files WHERE id = ? LIMIT 1',
          args: [mediaMatch[1]]
        });
        if (mRes.rows.length) {
          const row = mRes.rows[0];
          const b64 = String(row.data_base64 || '').replace(/^data:[^;]+;base64,/, '');
          return new Response(Buffer.from(b64, 'base64'), {
            status: 200,
            headers: { 'Content-Type': row.mime_type || 'image/png', 'Cache-Control': 'no-cache, must-revalidate' }
          });
        }
      }
      const targetUrl = favUrl.startsWith('http')
        ? favUrl
        : (favUrl.startsWith('/') ? `${new URL(req.url).origin}${favUrl}` : `https://lh3.googleusercontent.com/d/${favUrl}=w256`);
      const extRes = await fetch(targetUrl);
      if (extRes.ok) {
        const ab = await extRes.arrayBuffer();
        return new Response(ab, {
          status: 200,
          headers: {
            'Content-Type': extRes.headers.get('content-type') || 'image/png',
            'Cache-Control': 'no-cache, must-revalidate'
          }
        });
      }
    }
  } catch (e) {}

  try {
    const fallbackPath = path.join(process.cwd(), 'public', 'favicon.png');
    const buf = fs.readFileSync(fallbackPath);
    return new Response(buf, {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' }
    });
  } catch (e) {
    return new Response('Not found', { status: 404 });
  }
}
