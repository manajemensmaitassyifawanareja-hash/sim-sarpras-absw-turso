export const dynamic = 'force-dynamic';

import { ensureDatabaseReady, readTable, wibNowLabel } from '@/lib/db';
import { buildDirRoomPdf, DEFAULT_SIGNATORIES } from '@/lib/pdfGenerator';

export async function GET(req) {
  try {
    await ensureDatabaseReady();
    const urlObj = new URL(req.url);
    const roomParam = String(urlObj.searchParams.get('ruang') || '').trim();
    const gedungParam = String(urlObj.searchParams.get('gedung') || '').trim();
    if (!roomParam) {
      return new Response('Parameter ruang wajib diisi.', { status: 400 });
    }

    const [rooms, items, uiCfgs] = await Promise.all([
      readTable('rooms'),
      readTable('items'),
      readTable('ui_configs')
    ]);

    const rmUp = roomParam.toUpperCase();
    const bldUp = gedungParam.toUpperCase();

    const matchedRoom = rooms.find((r) =>
      String(r.name || '').trim().toUpperCase() === rmUp &&
      (!bldUp || bldUp === 'UMUM' || String(r.building || '').trim().toUpperCase() === bldUp)
    );

    const roomItems = items.filter((it) =>
      String(it.room_id || '').trim().toUpperCase() === rmUp &&
      (!bldUp || bldUp === 'UMUM' || String(it.building || '').trim().toUpperCase() === bldUp)
    );

    let activeSigs = DEFAULT_SIGNATORIES;
    const sigRow = uiCfgs.find((x) => x.key === 'published_signatories_v1');
    if (sigRow?.config_json) {
      try {
        const parsed = JSON.parse(sigRow.config_json);
        if (Array.isArray(parsed) && parsed.length) activeSigs = parsed;
      } catch (e) {}
    }

    const finalRoomName = matchedRoom ? matchedRoom.name : roomParam;
    const finalBuilding = (matchedRoom && matchedRoom.building) || gedungParam || (roomItems[0] && roomItems[0].building) || 'UMUM';
    const finalPic = (matchedRoom && matchedRoom.pic_room) || (roomItems[0] && roomItems[0].pic_name) || '-';
    const scanUrl = `${urlObj.origin}/app.html?ruang=${encodeURIComponent(finalRoomName)}&gedung=${encodeURIComponent(finalBuilding)}`;

    const pdfData = buildDirRoomPdf({
      roomName: finalRoomName,
      building: finalBuilding,
      floor: matchedRoom ? matchedRoom.floor : '',
      picName: finalPic,
      dateStr: wibNowLabel('ymd-full'),
      scanUrl,
      items: roomItems,
      signatories: activeSigs
    });

    return new Response(pdfData.buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${pdfData.filename}"`,
        'Cache-Control': 'no-cache, must-revalidate'
      }
    });
  } catch (err) {
    return new Response('Gagal membuat PDF DIR: ' + err.message, { status: 500 });
  }
}
