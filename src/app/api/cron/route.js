export const dynamic = 'force-dynamic';

import { ensureDatabaseReady, readTable, escapeHtml, wibNowLabel } from '@/lib/db';
import { sendToGroupTopic } from '@/lib/telegram';

export async function GET() {
  try {
    await ensureDatabaseReady();
    const cfgs = await readTable('ui_configs');
    const row = cfgs.find((c) => c.key === 'scheduled_inspections_v1');
    const list = row?.config_json ? JSON.parse(row.config_json) : [];
    const today = wibNowLabel('ymd-full');
    const due = (Array.isArray(list) ? list : []).filter((x) => String(x.next_date || '') <= today);
    for (const item of due) {
      const text = `🗓️ <b>PENGINGAT OTOMATIS PEMERIKSAAN SARANA</b>\nGedung: <b>${escapeHtml(item.building)}</b>\nZona / Ruang: ${escapeHtml(item.zone || 'Semua Ruangan')}\nKategori: <b>${escapeHtml(item.category)}</b>\nFrekuensi: ${escapeHtml(item.frequency)}\nJadwal: <code>${escapeHtml(item.next_date)}</code>\nPJ Lapangan: <b>${escapeHtml(item.pic_name || '-')}</b>`;
      const kb = [[
        { text: '✅ Sudah Diperiksa (Aman)', callback_data: `INSP_DONE:${item.id}` },
        { text: '🔧 Ada Temuan Rusak', callback_data: `INSP_SRP:${item.id}` }
      ]];
      await sendToGroupTopic('penjadwalan', text, kb);
    }
    return Response.json({ ok: true, sent: due.length });
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}
