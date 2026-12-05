export const dynamic = 'force-dynamic';

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const fileId = searchParams.get('file_id');
    if (!fileId) return new Response('Missing file_id', { status: 400 });
    const token = process.env.TELEGRAM_BOT_TOKEN || '8851215455:AAEwFny_xkw2O-hKrZ6T8H6Ekebe37YsyXU';
    const infoRes = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const info = await infoRes.json();
    if (!info?.ok || !info?.result?.file_path) return new Response('Not found', { status: 404 });

    const imgRes = await fetch(`https://api.telegram.org/file/bot${token}/${info.result.file_path}`);
    const arrayBuf = await imgRes.arrayBuffer();
    return new Response(arrayBuf, {
      status: 200,
      headers: {
        'Content-Type': imgRes.headers.get('content-type') || 'image/jpeg',
        'Cache-Control': 'public, max-age=86400'
      }
    });
  } catch (e) {
    return new Response('Error', { status: 500 });
  }
}
