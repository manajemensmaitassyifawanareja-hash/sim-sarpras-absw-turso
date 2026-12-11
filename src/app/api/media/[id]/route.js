export const dynamic = 'force-dynamic';

import { getDb, ensureDatabaseReady } from '@/lib/db';

export async function GET(_req, { params }) {
  try {
    await ensureDatabaseReady();
    const id = params?.id;
    if (!id) return new Response('Missing id', { status: 400 });
    const res = await getDb().execute({
      sql: 'SELECT name, mime_type, data_base64 FROM media_files WHERE id = ? LIMIT 1',
      args: [String(id)]
    });
    if (!res.rows.length) return new Response('Not found', { status: 404 });
    const row = res.rows[0];
    const b64 = String(row.data_base64 || '').replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(b64, 'base64');
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': row.mime_type || 'application/octet-stream',
        'Content-Disposition': `inline; filename="${encodeURIComponent(row.name || 'file')}"`,
        'Cache-Control': 'public, max-age=31536000, immutable'
      }
    });
  } catch (e) {
    return new Response('Error: ' + e.message, { status: 500 });
  }
}
