export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const rawUrl = String(searchParams.get('url') || '').trim();
    if (!rawUrl) return new Response('Missing url', { status: 400 });
    const target = rawUrl.startsWith('http') ? rawUrl : `https://lh3.googleusercontent.com/d/${rawUrl}=w300`;
    const res = await fetch(target, { redirect: 'follow' });
    if (!res.ok) return new Response('Upstream error', { status: 502 });
    const ab = await res.arrayBuffer();
    return new Response(ab, {
      status: 200,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'image/png',
        'Cache-Control': 'public, max-age=86400'
      }
    });
  } catch (e) {
    return new Response('Proxy error', { status: 500 });
  }
}
