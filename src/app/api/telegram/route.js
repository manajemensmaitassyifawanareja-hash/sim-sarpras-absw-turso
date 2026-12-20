import crypto from 'crypto';
export const dynamic = 'force-dynamic';

import {
  getDb,
  ensureDatabaseReady,
  readTable,
  insertRow,
  updateRowById,
  appendAuditLog,
  autoAssignWorkerByBuilding,
  escapeHtml,
  uuid,
  wibNowLabel,
  SIX_OFFICIAL_AREAS
} from '@/lib/db';
import {
  getTelegramBotUsername,
  sendTelegramRaw,
  editTelegramMessage,
  editTelegramCaption,
  answerCallbackQuery,
  sendToGroupTopic,
  getTgState,
  setTgState,
  clearTgState,
  getTgLinkedUser,
  linkTgUser,
  checkAndMarkDedup
} from '@/lib/telegram';

function buildWoGroupKeyboard(woId) {
  return [[
    { text: '▶️ Kerjakan', callback_data: `WO_WIP:${woId}` },
    { text: '✅ Pekerjaan Selesai', callback_data: `WO_DONE:${woId}` }
  ]];
}

function canActorManageWo(linkedUser, wo) {
  if (!linkedUser) return false;
  if (['master_developer', 'developer', 'admin', 'wks_humsar'].includes(linkedUser.role)) return true;
  const assigned = String(wo.assigned_to || '').toUpperCase();
  if (!assigned) return true;
  const tokens = String(linkedUser.full_name || '').toUpperCase().split(/\s+/).filter((w) => w.length >= 3);
  return tokens.some((tok) => assigned.includes(tok));
}

async function trackPublicTicket(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return { found: false };
  const [reports, tasks, wos, borrowings, items, rooms] = await Promise.all([
    readTable('damage_reports', 200),
    readTable('operational_tasks', 200),
    readTable('work_orders', 200),
    readTable('borrowings', 200),
    readTable('items', 300),
    readTable('rooms')
  ]);
  const rep = reports.find((r) => String(r.tracking_code).toUpperCase().includes(code));
  if (rep) {
    const wo = wos.find((w) => String(w.report_id) === String(rep.id)) || {};
    return { found: true, type: 'SRP', code: rep.tracking_code, title: rep.report_title, location: `${rep.building} · ${rep.room}`, reporter: rep.reporter_name, assigned_to: wo.assigned_to || autoAssignWorkerByBuilding(rep.building), status: wo.status || rep.status };
  }
  const tsk = tasks.find((t) => String(t.task_code).toUpperCase().includes(code));
  if (tsk) {
    const wo = wos.find((w) => String(w.report_id) === String(tsk.id)) || {};
    return { found: true, type: 'TGS', code: tsk.task_code, title: tsk.task_title, location: `${tsk.building} · ${tsk.room}`, reporter: tsk.requester_name, assigned_to: wo.assigned_to || autoAssignWorkerByBuilding(tsk.building), status: wo.status || tsk.status };
  }
  const pjm = borrowings.find((b) => String(b.pjm_code).toUpperCase() === code);
  if (pjm) {
    return { found: true, type: 'PJM', code: pjm.pjm_code, title: pjm.room_name ? `Booking Ruangan: ${pjm.room_name}` : pjm.facility_name, location: `${pjm.building || '-'} (${pjm.borrowing_date})`, reporter: pjm.borrower_name, assigned_to: pjm.approved_by || 'Menunggu Verifikasi', status: pjm.status };
  }
  const asset = items.find((it) => String(it.code).toUpperCase() === code);
  if (asset) {
    const rm = rooms.find((r) => String(r.id) === String(asset.room_id));
    return { found: true, type: 'ASET', code: asset.code, title: asset.name, location: `${asset.building || '-'} · ${rm ? rm.name : asset.room_id || '-'}`, assigned_to: `Kondisi: ${asset.condition || 'Baik'}`, status: 'Terdaftar di Inventaris' };
  }
  return { found: false };
}

async function applyPickupActionInternal(reqCode, actionCode, actorName, linkedUser = null) {
  const reqs = await readTable('bhp_requisitions', 150);
  const req = reqs.find((r) => String(r.req_code || '').toUpperCase() === String(reqCode).toUpperCase());
  if (!req) return { ok: false, error: 'Data pengajuan tidak ditemukan.' };
  const isSparePickup = req.category === 'pickup_sparepart';
  if (isSparePickup && (actionCode === 'APPROVE' || actionCode === 'REJECT')) {
    const canWks = linkedUser && (linkedUser.is_wks_humsar === true || linkedUser.role === 'master_developer');
    if (!canWks) {
      return { ok: false, error: '⚠️ Pengambilan suku cadang wajib disetujui oleh WKS HUMSAR yang sudah menautkan akun (/start).' };
    }
  }
  let meta = {};
  try { meta = JSON.parse(req.items_json || '{}'); } catch (e) {}
  const itemsList = Array.isArray(meta.items) ? meta.items : [];
  const txIds = Array.isArray(meta.tx_ids) ? meta.tx_ids : [];
  let nextStatus = req.status;

  if (actionCode === 'APPROVE') {
    nextStatus = isSparePickup ? 'Disetujui WKS' : 'Disetujui Admin';
    for (const tid of txIds) { try { await updateRowById('stock_transactions', tid, { approval_status: nextStatus }); } catch (e) {} }
  } else if (actionCode === 'REJECT') {
    nextStatus = 'Ditolak';
    for (const tid of txIds) { try { await updateRowById('stock_transactions', tid, { approval_status: 'Ditolak' }); } catch (e) {} }
    if (req.status !== 'Ditolak') {
      const items = await readTable('items');
      for (const it of itemsList) {
        const cur = items.find((x) => String(x.id) === String(it.item_id));
        if (cur) await updateRowById('items', cur.id, { quantity: Number(cur.quantity || 0) + Number(it.qty || 0) });
      }
    }
  } else if (actionCode === 'READY') {
    nextStatus = 'Barang Siap Diambil';
    for (const tid of txIds) { try { await updateRowById('stock_transactions', tid, { approval_status: 'Barang Siap Diambil' }); } catch (e) {} }
  } else if (actionCode === 'DONE') {
    nextStatus = 'Selesai Diambil';
    for (const tid of txIds) { try { await updateRowById('stock_transactions', tid, { approval_status: 'Disetujui / Selesai' }); } catch (e) {} }
  }

  await updateRowById('bhp_requisitions', req.id, { status: nextStatus });

  if (req.requester_chat_id) {
    const listText = itemsList.map((x, i) => `${i + 1}. ${escapeHtml(x.name)} (${x.qty} ${escapeHtml(x.unit)})`).join('\n');
    if (actionCode === 'APPROVE') {
      await sendTelegramRaw(req.requester_chat_id, `✅ <b>PENGAJUAN PENGAMBILAN DISETUJUI</b>\nKode: <code>${escapeHtml(req.req_code)}</code>\nDisetujui oleh: <b>${escapeHtml(actorName)}</b>\n\n<b>Daftar Barang:</b>\n${listText}`);
    } else if (actionCode === 'REJECT') {
      await sendTelegramRaw(req.requester_chat_id, `❌ <b>PENGAJUAN PENGAMBILAN DITOLAK</b>\nKode: <code>${escapeHtml(req.req_code)}</code>\nOleh: <b>${escapeHtml(actorName)}</b>`);
    } else if (actionCode === 'READY') {
      await sendTelegramRaw(req.requester_chat_id, `📦 <b>BARANG SUDAH SIAP DIAMBIL!</b>\nKode: <code>${escapeHtml(req.req_code)}</code>\nDisiapkan oleh: <b>${escapeHtml(actorName)}</b>\n\n<b>Daftar Barang:</b>\n${listText}`);
    }
  }
  return { ok: true, req, itemsList, nextStatus, area: meta.area || '-' };
}

async function sendBotMainMenu(chatId, threadId = null) {
  const linked = await getTgLinkedUser(chatId);
  const greeting = linked
    ? `Assalamu’alaikum, <b>${escapeHtml(linked.full_name)}</b> 👋\nPilih menu layanan di bawah ini:`
    : 'Assalamu’alaikum Warahmatullahi Wabarakatuh 👋\nSelamat datang di <b>Bot SIM SARPRAS ABSW</b>.\n\nTautkan akun petugas Anda sekali saja agar bisa mengambil &amp; menyelesaikan WO langsung dari chat.';
  const rows = [
    [{ text: '🔧 Buat Laporan Kerusakan (SRP)', callback_data: 'BOT_ACT:NEW_LAPORAN' }],
    [{ text: '🔍 Lacak Status Tiket / Aset', callback_data: 'BOT_ACT:LACAK' }]
  ];
  if (linked) {
    rows.splice(1, 0, [{ text: `📋 WO Aktif Saya (${linked.full_name.split(' ')[0]})`, callback_data: 'BOT_ACT:MY_WO' }]);
    rows.push([{ text: '🔄 Ganti Akun Tertaut', callback_data: 'BOT_ACT:LINK_ACC' }, { text: '🛑 Selesai', callback_data: 'BOT_ACT:END_SESSION' }]);
  } else {
    rows.push([{ text: '🔗 Tautkan Akun Petugas / Admin', callback_data: 'BOT_ACT:LINK_ACC' }, { text: '🛑 Selesai', callback_data: 'BOT_ACT:END_SESSION' }]);
  }
  await sendTelegramRaw(chatId, greeting, threadId, rows);
}

async function finalizeBotDamageReport(chatId, stateData, photoUrl, originUrl) {
  const linked = await getTgLinkedUser(chatId);
  const reporterName = linked ? linked.full_name : (stateData.senderName || 'Pelapor Telegram');
  const building = String(stateData.building || '').trim();
  const room = String(stateData.room || '-').trim();
  const title = String(stateData.title || '').trim();
  const desc = String(stateData.desc || title).trim();
  const fullPhotoUrl = photoUrl ? (photoUrl.startsWith('http') ? photoUrl : `${originUrl}${photoUrl}`) : '';
  const photos = fullPhotoUrl ? [fullPhotoUrl] : [];

  const id = uuid();
  const srpCode = `SRP-${wibNowLabel('ymd')}-${id.slice(0, 5).toUpperCase()}`;
  const woId = uuid();
  const now = new Date().toISOString();
  const worker = autoAssignWorkerByBuilding(building);

  await insertRow('damage_reports', {
    id, tracking_code: srpCode, reporter_name: reporterName, building, room, report_title: title, description: desc,
    status: 'Diterima', photos_json: JSON.stringify(photos), reporter_chat_id: String(chatId), created_at: now
  });
  await insertRow('work_orders', {
    id: woId, report_id: id, title: `[SRP] ${title}`, assigned_to: worker, instructions: desc,
    status: 'Antrean', completion_photo_url: '', created_by: reporterName, created_at: now, completed_at: '', wo_category: 'SRP'
  });

  await Promise.all([
    appendAuditLog(linked ? linked.id : '', 'create_damage_report', 'damage_reports', id, { source: 'telegram_bot', tracking_code: srpCode }),
    sendToGroupTopic(
      'wo',
      `🔧 <b>LAPORAN KERUSAKAN BARU (SRP)</b>\nKode: <code>${escapeHtml(srpCode)}</code>\nGedung: <b>${escapeHtml(building)}</b> (${escapeHtml(room)})\nJudul: ${escapeHtml(title)}\nPelapor: ${escapeHtml(reporterName)}\nPetugas Gedung: <b>${escapeHtml(worker)}</b>` + (fullPhotoUrl ? `\n📷 <a href="${escapeHtml(fullPhotoUrl)}">Lihat Foto Kondisi Awal</a>` : ''),
      buildWoGroupKeyboard(woId)
    ),
    sendTelegramRaw(
      chatId,
      `✅ <b>Laporan Berhasil Masuk ke SIM SARPRAS!</b>\n\nKode Tiket: <code>${escapeHtml(srpCode)}</code>\nGedung: <b>${escapeHtml(building)}</b>\nRuangan: ${escapeHtml(room)}\nKeluhan: ${escapeHtml(title)}\nPetugas: <b>${escapeHtml(worker)}</b>`,
      null,
      [[{ text: '🏠 Menu Utama', callback_data: 'BOT_ACT:MENU' }, { text: '🛑 Selesai Melapor', callback_data: 'BOT_ACT:END_SESSION' }]]
    )
  ]);
}

async function completeWoFromBot(chatId, woId, photoUrl, linkedUser, originUrl) {
  const wos = await readTable('work_orders', 200);
  const wo = wos.find((w) => String(w.id) === String(woId));
  if (!wo) {
    await sendTelegramRaw(chatId, '❌ Work Order tidak ditemukan.');
    return;
  }
  const fullPhotoUrl = photoUrl ? (photoUrl.startsWith('http') ? photoUrl : `${originUrl}${photoUrl}`) : '';
  const now = new Date().toISOString();
  const actorName = linkedUser ? linkedUser.full_name : 'Petugas Telegram';

  await updateRowById('work_orders', wo.id, { status: 'Selesai', completed_at: now, completion_photo_url: fullPhotoUrl });

  let ticketCode = '';
  let reporterChatId = '';
  if (wo.report_id) {
    const tbl = wo.wo_category === 'TGS' ? 'operational_tasks' : 'damage_reports';
    const rows = await readTable(tbl, 200);
    const src = rows.find((x) => String(x.id) === String(wo.report_id));
    if (src) {
      ticketCode = src.tracking_code || src.task_code || '';
      reporterChatId = src.reporter_chat_id || '';
      await updateRowById(tbl, src.id, { status: 'Selesai' });
    }
  }

  const jobs = [
    appendAuditLog(linkedUser ? linkedUser.id : '', 'update_work_order_status', 'work_orders', wo.id, { source: 'telegram_bot', new_status: 'Selesai', executed_as: actorName }),
    sendToGroupTopic(
      'wo',
      `✅ <b>WORK ORDER SELESAI</b>\n${ticketCode ? `Kode: <code>${escapeHtml(ticketCode)}</code>\n` : ''}Judul: <b>${escapeHtml(wo.title)}</b>\nPetugas: <b>${escapeHtml(actorName)}</b>\nStatus: <b>Selesai</b>` + (fullPhotoUrl ? `\n📷 <a href="${escapeHtml(fullPhotoUrl)}">Lihat Foto Bukti After</a>` : '')
    ),
    sendTelegramRaw(
      chatId,
      `🎉 <b>Pekerjaan Selesai &amp; Tersimpan!</b>\n${ticketCode ? `Kode: <code>${escapeHtml(ticketCode)}</code>\n` : ''}Judul: ${escapeHtml(wo.title)}\nStatus otomatis berubah menjadi <b>Selesai</b>.`,
      null,
      [[{ text: '📋 WO Aktif Saya', callback_data: 'BOT_ACT:MY_WO' }, { text: '🛑 Selesai', callback_data: 'BOT_ACT:END_SESSION' }]]
    )
  ];
  if (reporterChatId && String(reporterChatId) !== String(chatId)) {
    jobs.push(sendTelegramRaw(
      reporterChatId,
      `✅ <b>Laporan Anda Telah Selesai Dikerjakan!</b>\n${ticketCode ? `Kode: <code>${escapeHtml(ticketCode)}</code>\n` : ''}Judul: ${escapeHtml(wo.title)}\nPetugas: <b>${escapeHtml(actorName)}</b>` + (fullPhotoUrl ? `\n📷 <a href="${escapeHtml(fullPhotoUrl)}">Lihat Foto Hasil (After)</a>` : '')
    ));
  }
  await Promise.all(jobs);
}

export async function POST(req) {
  try {
    const originUrl = new URL(req.url).origin;
    await ensureDatabaseReady();
    const update = await req.json();

    if (update.update_id && await checkAndMarkDedup(`TG_UPD_${update.update_id}`, 300)) {
      return Response.json({ ok: true });
    }

    if (update.callback_query) {
      const cq = update.callback_query;
      const data = String(cq.data || '');
      const fromId = cq.from ? String(cq.from.id) : '';
      const cqChatId = cq.message ? String(cq.message.chat.id) : fromId;
      const cqThreadId = cq.message?.message_thread_id || null;
      const actor = cq.from ? ([cq.from.first_name, cq.from.last_name].filter(Boolean).join(' ') || cq.from.username || 'Admin') : 'Admin';
      const [cmd, ...rest] = data.split(':');
      const arg = rest.join(':');

      if (cmd === 'INSP_DONE' || cmd === 'INSP_SRP') {
        const cfgs = await readTable('ui_configs');
        const cfgRow = cfgs.find((c) => c.key === 'scheduled_inspections_v1');
        let list = [];
        if (cfgRow?.config_json) { try { list = JSON.parse(cfgRow.config_json) || []; } catch (e) {} }
        const idx = list.findIndex((x) => String(x.id) === String(arg));
        if (idx === -1) {
          await answerCallbackQuery(cq.id, 'Jadwal pemeriksaan tidak ditemukan.');
          return Response.json({ ok: true });
        }
        const item = list[idx];
        if (cmd === 'INSP_DONE') {
          const base = item.next_date ? new Date(String(item.next_date).slice(0, 10) + 'T00:00:00Z') : new Date();
          if (String(item.frequency).toLowerCase().includes('2')) base.setUTCDate(base.getUTCDate() + 14);
          else base.setUTCMonth(base.getUTCMonth() + 1);
          const nextDate = base.toISOString().slice(0, 10);
          list[idx].last_checked_at = new Date().toISOString();
          list[idx].last_checked_by = actor;
          list[idx].next_date = nextDate;
          await getDb().execute({
            sql: 'INSERT OR REPLACE INTO ui_configs (key, config_json, updated_at, updated_by) VALUES (?, ?, ?, ?)',
            args: ['scheduled_inspections_v1', JSON.stringify(list), new Date().toISOString(), actor]
          });
          await answerCallbackQuery(cq.id, `✅ Diperiksa! Jadwal berikutnya: ${nextDate}`);
          if (cq.message) {
            await editTelegramMessage(cq.message.chat.id, cq.message.message_id, `🗓️ <b>PEMERIKSAAN SARANA TERJADWAL</b>\nGedung: <b>${escapeHtml(item.building)}</b>\nZona: ${escapeHtml(item.zone)}\nKategori: <b>${escapeHtml(item.category)}</b>\n\n✅ <b>SUDAH DIPERIKSA (AMAN)</b> oleh ${escapeHtml(actor)}\n📅 Jadwal berikutnya: <code>${escapeHtml(nextDate)}</code>`, null);
          }
        } else {
          const botUser = await getTelegramBotUsername();
          await answerCallbackQuery(cq.id, 'Silakan kirim detail kerusakan lewat chat pribadi bot.');
          const linkNote = botUser ? `\n👉 Klik untuk lapor kerusakan langsung: https://t.me/${botUser}?start=NEW_SRP` : '';
          await sendToGroupTopic('penjadwalan', `🔧 <b>TEMUAN PEMERIKSAAN (${escapeHtml(item.building)} — ${escapeHtml(item.category)})</b>\nDilaporkan oleh: <b>${escapeHtml(actor)}</b>${linkNote}`);
        }
        return Response.json({ ok: true });
      }

      if (cmd === 'AFK_APP' || cmd === 'AFK_REJ') {
        const linked = await getTgLinkedUser(fromId);
        const canApprove = linked && (linked.is_wks_humsar === true || linked.role === 'master_developer' || /sarpras|admin|petugas|staf/i.test(String(linked.role || '')));
        if (!canApprove) {
          await answerCallbackQuery(cq.id, '⚠️ Hanya WKS HUMSAR yang sudah menautkan akun (/start) yang berhak menyetujui.');
          return Response.json({ ok: true });
        }
        const db = getDb();
        const res = await db.execute({
          sql: 'SELECT * FROM asset_disposals WHERE batch_code = ? OR disposal_code = ? OR id = ?',
          args: [String(arg), String(arg), String(arg)]
        });
        const pendingRows = (res.rows || []).filter((r) => String(r.status) === 'Menunggu Persetujuan WKS');
        if (!pendingRows.length) {
          await answerCallbackQuery(cq.id, 'Pengajuan afkir tidak ditemukan atau sudah diproses.');
          return Response.json({ ok: true });
        }
        const nextSt = cmd === 'AFK_APP' ? 'Disetujui' : 'Ditolak';
        const now = new Date().toISOString();
        const items = await readTable('items');
        for (const row of pendingRows) {
          if (nextSt === 'Disetujui') {
            const target = items.find((i) => String(i.id) === String(row.item_id));
            if (target) {
              const nextQty = Math.max(0, Number(target.quantity || 0) - Number(row.quantity || 0));
              target.quantity = nextQty;
              await updateRowById('items', target.id, {
                quantity: nextQty,
                description: `${target.description || ''} [Afkir ${row.disposal_code}: -${row.quantity} ${row.unit} (${row.disposal_date})]`.trim()
              });
            }
          }
          await db.execute({
            sql: 'UPDATE asset_disposals SET status = ?, approved_by = ?, approved_at = ? WHERE id = ?',
            args: [nextSt, linked.full_name, now, String(row.id)]
          });
        }
        await answerCallbackQuery(cq.id, `Status Afkir: ${nextSt}`);
        if (cq.message) {
          const badge = nextSt === 'Disetujui'
            ? `✅ <b>DISETUJUI OLEH ${escapeHtml(linked.full_name)}</b> (Stok DIR otomatis disesuaikan)`
            : `❌ <b>DITOLAK OLEH ${escapeHtml(linked.full_name)}</b>`;
          const suratUrl = `${originUrl}/app.html?surat_afkir=${encodeURIComponent(arg)}`;
          await editTelegramMessage(
            cq.message.chat.id,
            cq.message.message_id,
            `🗑️ <b>PENGAJUAN PERUCATAN / AFKIR SARANA</b>\nNo. Berita Acara: <code>${escapeHtml(arg)}</code>\nJumlah Item: <b>${pendingRows.length} jenis barang</b>\n\n${badge}`,
            [[{ text: '📄 Buka Berkas Surat Afkir', url: suratUrl }]]
          );
        }
        return Response.json({ ok: true });
      }

      if (cmd === 'URG_APP' || cmd === 'URG_REJ') {
        const linked = await getTgLinkedUser(fromId);
        const approverName = linked ? linked.full_name : ([cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(' ') || 'Tim Sarpras');
        if (linked) {
          const roleStr = String(linked.role || '').toLowerCase();
          const canApproveUrg = linked.is_wks_humsar === true || roleStr === 'master_developer' || /sarpras|admin|petugas|staf|operator|teknisi/.test(roleStr);
          if (!canApproveUrg) {
            await answerCallbackQuery(cq.id, '⚠️ Hanya Petugas Sarpras, WKS HUMSAR, atau Developer yang berhak menyetujui.');
            return Response.json({ ok: true });
          }
        } else {
          await answerCallbackQuery(cq.id, '⚠️ Silakan tautkan akun internal Anda dulu via /start di bot.');
          return Response.json({ ok: true });
        }

        const configs = await readTable('ui_configs');
        const cfgRow = configs.find((c) => c.key === 'urgent_pjm_tokens_v1');
        let tokenMap = {};
        if (cfgRow?.config_json) {
          try { tokenMap = JSON.parse(cfgRow.config_json) || {}; } catch (err) { tokenMap = {}; }
        }
        const cleanTok = String(arg || '').trim().toUpperCase();
        const entry = tokenMap[cleanTok];
        if (!entry) {
          await answerCallbackQuery(cq.id, 'Permohonan izin mendadak tidak ditemukan.');
          return Response.json({ ok: true });
        }
        if (entry.status !== 'pending') {
          await answerCallbackQuery(cq.id, `Sudah diproses sebelumnya (Status: ${entry.status}).`);
          return Response.json({ ok: true });
        }

        const approved = cmd === 'URG_APP';
        const nowIso = new Date().toISOString();
        const objLabel = entry.booking_type === 'ruangan' ? (entry.room_name || '-') : (entry.facility_name || '-');
        const topicKey = entry.booking_type === 'ruangan' ? 'peminjaman_ruangan' : 'peminjaman_barang';
        const baseOrigin = String(entry.origin_url || 'https://verceltursoapp.vercel.app').replace(/\/+$/, '');

        let pjmCode = entry.pjm_code || '';
        const cleanPurpose = String(entry.purpose || '-').replace(/^\[MENDADAK[^\]]*\]\s*/i, '');
        if (approved) {
          if (entry.borrowing_id) {
            try {
              await updateRowById('borrowings', entry.borrowing_id, {
                status: 'Disetujui',
                approved_by: approverName,
                approved_at: nowIso,
                purpose: `[MENDADAK • Izin: ${approverName}] ${cleanPurpose}`
              });
            } catch (e) {
              const newId = entry.borrowing_id;
              pjmCode = pjmCode || `PJM-${String(entry.borrowing_date || nowIso.slice(0, 10)).replace(/-/g, '').slice(2, 8)}-${String(newId).slice(0, 5).toUpperCase()}`;
              await insertRow('borrowings', {
                id: newId, pjm_code: pjmCode, borrower_name: entry.borrower_name || '-', building: entry.building || '-',
                room_name: entry.booking_type === 'ruangan' ? (entry.room_name || '-') : '',
                facility_name: entry.booking_type === 'sarana' ? (entry.facility_name || '-') : '',
                borrowing_date: entry.borrowing_date || nowIso.slice(0, 10),
                return_date: entry.return_date || entry.borrowing_date || nowIso.slice(0, 10),
                start_time: entry.start_time || '07:15', end_time: entry.end_time || '08:00',
                purpose: `[MENDADAK • Izin: ${approverName}] ${cleanPurpose}`, letter_pdf_url: '',
                status: 'Disetujui', approved_by: approverName, approved_at: nowIso, reporter_chat_id: '',
                created_at: nowIso, booking_type: entry.booking_type === 'ruangan' ? 'ruangan' : 'sarana'
              });
            }
          } else {
            const newId = crypto.randomUUID ? crypto.randomUUID() : `pjm-${Date.now()}-${Math.floor(Math.random()*9999)}`;
            const ymd = String(entry.borrowing_date || nowIso.slice(0, 10)).replace(/-/g, '').slice(2, 8);
            pjmCode = `PJM-${ymd}-${String(newId).slice(0, 5).toUpperCase()}`;
            await insertRow('borrowings', {
              id: newId, pjm_code: pjmCode, borrower_name: entry.borrower_name || '-', building: entry.building || '-',
              room_name: entry.booking_type === 'ruangan' ? (entry.room_name || '-') : '',
              facility_name: entry.booking_type === 'sarana' ? (entry.facility_name || '-') : '',
              borrowing_date: entry.borrowing_date || nowIso.slice(0, 10),
              return_date: entry.return_date || entry.borrowing_date || nowIso.slice(0, 10),
              start_time: entry.start_time || '07:15', end_time: entry.end_time || '08:00',
              purpose: `[MENDADAK • Izin: ${approverName}] ${cleanPurpose}`, letter_pdf_url: '',
              status: 'Disetujui', approved_by: approverName, approved_at: nowIso, reporter_chat_id: '',
              created_at: nowIso, booking_type: entry.booking_type === 'ruangan' ? 'ruangan' : 'sarana'
            });
          }
          entry.status = 'used';
          entry.used_pjm_code = pjmCode;
          entry.used_at = nowIso;
        } else {
          if (entry.borrowing_id) {
            try {
              await updateRowById('borrowings', entry.borrowing_id, {
                status: 'Ditolak',
                approved_by: approverName,
                approved_at: nowIso
              });
            } catch (e) {}
          }
          entry.status = 'rejected';
        }
        entry.approved_by = approverName;
        entry.approved_at = nowIso;
        tokenMap[cleanTok] = entry;
        await updateRowById('ui_configs', 'urgent_pjm_tokens_v1', { config_json: JSON.stringify(tokenMap), updated_at: nowIso });
        await answerCallbackQuery(cq.id, approved ? `✅ Disetujui & masuk Reservasi (${pjmCode})!` : '❌ Izin reservasi mendadak ditolak.');

        if (cq.message) {
          const badge = approved
            ? `✅ <b>DISETUJUI &amp; MASUK RESERVASI (${escapeHtml(pjmCode)}) OLEH ${escapeHtml(approverName)}</b>`
            : `❌ <b>DITOLAK OLEH ${escapeHtml(approverName)}</b>`;
          await editTelegramMessage(
            cq.message.chat.id,
            cq.message.message_id,
            `⚡ <b>PERMOHONAN IZIN RESERVASI MENDADAK (&lt; H-3)</b>\nKode Izin: <code>${escapeHtml(cleanTok)}</code>\nPemohon: <b>${escapeHtml(entry.borrower_name)}</b>\nObjek (${entry.booking_type === 'ruangan' ? 'Ruangan' : 'Sarana'}): <b>${escapeHtml(objLabel)}</b>\nTanggal: ${escapeHtml(entry.borrowing_date)} (${escapeHtml(entry.start_time)}–${escapeHtml(entry.end_time)})\n\n${badge}`,
            null
          );
        }

        if (approved) {
          const trackUrl = `${baseOrigin}/?track=${encodeURIComponent(pjmCode)}`;
          const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=420x420&margin=16&data=${encodeURIComponent(trackUrl)}`;
          const followText =
            `✅ <b>RESERVASI MENDADAK DISETUJUI &amp; TERCATAT</b>\n` +
            `Kode Tiket: <code>${escapeHtml(pjmCode)}</code>\n` +
            `Disetujui oleh: <b>${escapeHtml(approverName)}</b>\n` +
            `Pemohon: <b>${escapeHtml(entry.borrower_name)}</b>\n` +
            `Objek: <b>${escapeHtml(objLabel)}</b>\n` +
            `Tanggal: <b>${escapeHtml(entry.borrowing_date)} (${escapeHtml(entry.start_time)}–${escapeHtml(entry.end_time)})</b>\n\n` +
            `Data sudah <b>otomatis masuk ke daftar ${entry.booking_type === 'ruangan' ? 'Reservasi Ruangan' : 'Reservasi Barang'}</b>. Berikut QR &amp; link bukti tiketnya:\n` +
            `🔗 ${escapeHtml(trackUrl)}`;
          try {
            const qrResp = await fetch(qrUrl);
            if (qrResp.ok) {
              const arrBuf = await qrResp.arrayBuffer();
              const buf = Buffer.from(arrBuf);
              const { sendPhotoToGroupTopic } = await import('@/lib/telegram');
              await sendPhotoToGroupTopic(topicKey, buf, `QR_${pjmCode}.png`, 'image/png', followText, [[{ text: '🔎 Lihat Tiket Reservasi', url: trackUrl }]]);
            } else {
              await sendToGroupTopic(topicKey, followText, [[{ text: '🔎 Lihat Tiket Reservasi', url: trackUrl }]]);
            }
          } catch (err) {
            await sendToGroupTopic(topicKey, followText, [[{ text: '🔎 Lihat Tiket Reservasi', url: trackUrl }]]);
          }
        }
        return Response.json({ ok: true });
      }

      if (cmd === 'PJM_APP' || cmd === 'PJM_REJ') {
        const linked = await getTgLinkedUser(fromId);
        const canApprove = linked && (linked.is_wks_humsar === true || linked.role === 'master_developer');
        if (!canApprove) {
          await answerCallbackQuery(cq.id, '⚠️ Hanya WKS HUMSAR yang sudah menautkan akun (/start) yang berhak menyetujui.');
          return Response.json({ ok: true });
        }
        const bors = await readTable('borrowings');
        const targetBor = bors.find((b) => String(b.id) === String(arg) || String(b.pjm_code) === String(arg));
        if (!targetBor) {
          await answerCallbackQuery(cq.id, 'Data peminjaman tidak ditemukan.');
          return Response.json({ ok: true });
        }
        const nextSt = cmd === 'PJM_APP' ? 'Disetujui' : 'Ditolak';
        await updateRowById('borrowings', targetBor.id, {
          status: nextSt,
          approved_by: linked.full_name,
          approved_at: new Date().toISOString()
        });
        await answerCallbackQuery(cq.id, `Status: ${nextSt}`);
        if (cq.message) {
          const objName = targetBor.booking_type === 'ruangan' ? targetBor.room_name : targetBor.facility_name;
          const badge = nextSt === 'Disetujui'
            ? `✅ <b>DISETUJUI OLEH ${escapeHtml(linked.full_name)}</b>`
            : `❌ <b>DITOLAK OLEH ${escapeHtml(linked.full_name)}</b>`;
          await editTelegramMessage(cq.message.chat.id, cq.message.message_id, `📋 <b>PENGAJUAN PEMINJAMAN (PJM)</b>\nKode: <code>${escapeHtml(targetBor.pjm_code)}</code>\nObjek: <b>${escapeHtml(objName || '-')}</b>\nTanggal: ${escapeHtml(targetBor.borrowing_date)} (${escapeHtml(targetBor.start_time)}–${escapeHtml(targetBor.end_time)})\nPemohon: <b>${escapeHtml(targetBor.borrower_name)}</b>\n\n${badge}`, null);
        }
        if (targetBor.reporter_chat_id) {
          await sendTelegramRaw(targetBor.reporter_chat_id, `🔔 <b>UPDATE PEMINJAMAN (${escapeHtml(targetBor.pjm_code)})</b>\nStatus: <b>${escapeHtml(nextSt)}</b> oleh ${escapeHtml(linked.full_name)}.`);
        }
        return Response.json({ ok: true });
      }

      if (cmd === 'PUR_APP' || cmd === 'PUR_REJ') {
        const linked = await getTgLinkedUser(fromId);
        const canApprove = linked && (linked.is_wks_humsar === true || linked.role === 'master_developer');
        if (!canApprove) {
          await answerCallbackQuery(cq.id, '⚠️ Hanya WKS HUMSAR yang sudah menautkan akun (/start) yang berhak menyetujui.');
          return Response.json({ ok: true });
        }
        const reqs = await readTable('bhp_requisitions', 150);
        const target = reqs.find((r) => String(r.req_code || '').toUpperCase() === String(arg).toUpperCase());
        if (!target) {
          await answerCallbackQuery(cq.id, 'Data pengajuan pengadaan tidak ditemukan.');
          return Response.json({ ok: true });
        }
        const nextSt = cmd === 'PUR_APP' ? 'Disetujui WKS' : 'Ditolak WKS';
        let meta = {};
        try { meta = JSON.parse(target.items_json || '{}'); } catch (e) {}
        meta.approved_by = linked.full_name;
        meta.approved_at = new Date().toISOString();
        await updateRowById('bhp_requisitions', target.id, {
          status: nextSt,
          items_json: JSON.stringify(meta)
        });
        await answerCallbackQuery(cq.id, `Status Pengajuan: ${nextSt}`);
        if (cq.message) {
          const itemsArr = Array.isArray(meta.items) ? meta.items : [];
          const formatRp = (n) => 'Rp ' + Math.round(Number(n || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
          const lines = itemsArr.slice(0, 10).map((x, i) => `${i + 1}. <b>${escapeHtml(x.ket)}</b> (${x.qty} ${escapeHtml(x.unit || 'Pcs')} = ${formatRp(x.subtotal)})`).join('\n');
          const badge = cmd === 'PUR_APP'
            ? `✅ <b>DISETUJUI OLEH WKS HUMSAR (${escapeHtml(linked.full_name)})</b>`
            : `❌ <b>DITOLAK OLEH WKS HUMSAR (${escapeHtml(linked.full_name)})</b>`;
          const captionText = `📋 <b>PENGAJUAN PENGADAAN SARPRAS</b>\nNo. Ajuan: <code>${escapeHtml(target.req_code)}</code>\nPengaju: ${escapeHtml(target.created_by)}\nTotal: <b>${formatRp(target.total_expense)}</b>\n\n${lines}\n\n${badge}`;
          if (cq.message.document) {
            await editTelegramCaption(cq.message.chat.id, cq.message.message_id, captionText, null);
          } else {
            await editTelegramMessage(cq.message.chat.id, cq.message.message_id, captionText, null);
          }
        }
        const topic = target.category === 'purchase_chemical' ? 'pengambilan_kebersihan' : 'wo';
        await sendToGroupTopic(
          topic,
          `${cmd === 'PUR_APP' ? '✅' : '❌'} <b>KEPUTUSAN WKS — PENGAJUAN PENGADAAN (${escapeHtml(target.req_code)})</b>\nStatus: <b>${escapeHtml(nextSt)}</b> oleh <b>${escapeHtml(linked.full_name)}</b>.`
        );
        return Response.json({ ok: true });
      }

      if (cmd === 'BHP_APP' || cmd === 'BHP_REJ' || cmd === 'BHP_READY') {
        const linked = await getTgLinkedUser(fromId);
        const act = cmd === 'BHP_APP' ? 'APPROVE' : (cmd === 'BHP_REJ' ? 'REJECT' : 'READY');
        const actorDisplay = linked ? linked.full_name : actor;
        const res = await applyPickupActionInternal(arg, act, actorDisplay, linked);
        await answerCallbackQuery(cq.id, res.ok ? `Status: ${res.nextStatus}` : (res.error || 'Gagal'));
        if (res.ok && cq.message) {
          const isSparePickup = res.req.category === 'pickup_sparepart';
          const listText = res.itemsList.map((x, i) => `${i + 1}. ${escapeHtml(x.name)} — <b>${x.qty} ${escapeHtml(x.unit)}</b>`).join('\n');
          const statusBanner = act === 'APPROVE'
            ? `✅ <b>DISETUJUI OLEH ${escapeHtml(actorDisplay)}</b>`
            : (act === 'REJECT' ? `❌ <b>DITOLAK OLEH ${escapeHtml(actorDisplay)}</b>` : `📦 <b>BARANG SIAP DIAMBIL (${escapeHtml(actorDisplay)})</b>`);
          const nextKb = act === 'APPROVE' ? [[{ text: '📦 Barang Siap Diambil', callback_data: `BHP_READY:${arg}` }]] : null;
          const headerTitle = isSparePickup ? '🔩 <b>PENGAMBILAN SUKU CADANG (FIFO)</b>' : '🧹 <b>PENGAMBILAN BAHAN &amp; ALAT KEBERSIHAN</b>';
          const updatedHtml = `${headerTitle}\nKode: <code>${escapeHtml(arg)}</code>\nPemohon: ${escapeHtml(res.req.created_by)}\nArea: ${escapeHtml(res.area)}\n\n${listText}\n\n${statusBanner}`;
          if (cq.message.document) {
            await editTelegramCaption(cq.message.chat.id, cq.message.message_id, updatedHtml, nextKb);
          } else {
            await editTelegramMessage(cq.message.chat.id, cq.message.message_id, updatedHtml, nextKb);
          }
        }
        return Response.json({ ok: true });
      }

      if (cmd === 'BOT_ACT') {
        if (arg === 'MENU') {
          await Promise.all([answerCallbackQuery(cq.id, 'Menu Utama'), clearTgState(fromId)]);
          await sendBotMainMenu(cqChatId, cqThreadId);
        } else if (arg === 'CANCEL') {
          await Promise.all([answerCallbackQuery(cq.id, 'Dibatalkan'), clearTgState(fromId)]);
          await sendTelegramRaw(cqChatId, '❌ Proses dibatalkan.', cqThreadId, [[{ text: '🏠 Menu Utama', callback_data: 'BOT_ACT:MENU' }]]);
        } else if (arg === 'END_SESSION') {
          await Promise.all([answerCallbackQuery(cq.id, 'Sesi selesai'), clearTgState(fromId)]);
          await sendTelegramRaw(cqChatId, '✅ Sesi bot ditutup. Ketik <code>/menu</code> kapan saja jika ingin memulai lagi.', cqThreadId);
        } else if (arg === 'LINK_ACC') {
          await Promise.all([answerCallbackQuery(cq.id, 'Masukkan username'), setTgState(fromId, { step: 'WAIT_LINK_USERNAME' })]);
          await sendTelegramRaw(cqChatId, '🔗 Ketik <b>username internal SIM SARPRAS</b> Anda (contoh: <code>yudir26</code>, <code>bimolapangan</code>, <code>adminvina26</code>, <code>csabsw26</code>):', cqThreadId, [[{ text: '❌ Batal', callback_data: 'BOT_ACT:CANCEL' }]]);
        } else if (arg === 'LACAK') {
          await Promise.all([answerCallbackQuery(cq.id, 'Masukkan kode tiket'), setTgState(fromId, { step: 'WAIT_TRACK_CODE' })]);
          await sendTelegramRaw(cqChatId, '🔍 Ketik <b>Kode Tiket</b> yang ingin dilacak:', cqThreadId, [[{ text: '❌ Batal', callback_data: 'BOT_ACT:CANCEL' }]]);
        } else if (arg === 'NEW_LAPORAN') {
          await Promise.all([answerCallbackQuery(cq.id, 'Pilih gedung'), clearTgState(fromId)]);
          const areaButtons = SIX_OFFICIAL_AREAS.map((areaName, idx) => [{ text: `🏢 ${areaName}`, callback_data: `BOT_AREA:${idx}` }]);
          areaButtons.push([{ text: '❌ Batal', callback_data: 'BOT_ACT:CANCEL' }]);
          await sendTelegramRaw(cqChatId, '🔧 <b>BUAT LAPORAN KERUSAKAN BARU</b>\nPilih <b>Gedung / Area</b> lokasi kerusakan:', cqThreadId, areaButtons);
        } else if (arg === 'SKIP_PHOTO') {
          const st = await getTgState(fromId);
          if (!st || st.step !== 'WAIT_REPORT_PHOTO') {
            await answerCallbackQuery(cq.id, 'Sesi sudah berakhir.');
          } else {
            await Promise.all([answerCallbackQuery(cq.id, 'Mengirim laporan...'), clearTgState(fromId)]);
            await finalizeBotDamageReport(fromId, st.data, '', originUrl);
          }
        } else if (arg === 'MY_WO') {
          const linked = await getTgLinkedUser(fromId);
          if (!linked) {
            await answerCallbackQuery(cq.id, 'Tautkan akun dulu.');
            await sendTelegramRaw(cqChatId, '⚠️ Akun Telegram Anda belum tertaut:', cqThreadId, [[{ text: '🔗 Tautkan Akun Petugas', callback_data: 'BOT_ACT:LINK_ACC' }]]);
            return Response.json({ ok: true });
          }
          await answerCallbackQuery(cq.id, 'Memuat WO aktif...');
          const allWos = await readTable('work_orders', 150);
          const myWos = allWos.filter((w) => {
            const st = String(w.status || '').toLowerCase();
            return st !== 'selesai' && st !== 'ditutup' && canActorManageWo(linked, w);
          }).reverse().slice(0, 8);

          if (!myWos.length) {
            await sendTelegramRaw(cqChatId, `🎉 Tidak ada antrean WO aktif untuk <b>${escapeHtml(linked.full_name)}</b> saat ini.`, cqThreadId, [[{ text: '🏠 Menu Utama', callback_data: 'BOT_ACT:MENU' }, { text: '🛑 Selesai', callback_data: 'BOT_ACT:END_SESSION' }]]);
          } else {
            await sendTelegramRaw(cqChatId, `📋 <b>WO Aktif untuk ${escapeHtml(linked.full_name)} (${myWos.length} terbaru):</b>`, cqThreadId);
            for (let i = 0; i < myWos.length; i++) {
              const w = myWos[i];
              await sendTelegramRaw(cqChatId, `<b>#${i + 1} — ${escapeHtml(w.title)}</b>\nStatus: <b>${escapeHtml(w.status)}</b>\nPetugas: ${escapeHtml(w.assigned_to || '-')}`, cqThreadId, buildWoGroupKeyboard(w.id));
            }
          }
        }
        return Response.json({ ok: true });
      }

      if (cmd === 'BOT_AREA') {
        const areaName = SIX_OFFICIAL_AREAS[Number(arg)];
        if (!areaName) {
          await answerCallbackQuery(cq.id, 'Area tidak valid.');
          return Response.json({ ok: true });
        }
        await Promise.all([
          answerCallbackQuery(cq.id, areaName),
          setTgState(fromId, { step: 'WAIT_ROOM_TITLE', data: { building: areaName, senderName: actor } })
        ]);
        await sendTelegramRaw(cqChatId, `🏢 Gedung: <b>${escapeHtml(areaName)}</b>\n\nSilakan ketik <b>Ruangan &amp; Keluhan Kerusakan</b> dalam satu chat.\nContoh: <code>Kamar 102 - Keran air patah</code>`, cqThreadId, [[{ text: '❌ Batal', callback_data: 'BOT_ACT:CANCEL' }]]);
        return Response.json({ ok: true });
      }

      if (cmd === 'WO_WIP' || cmd === 'WO_DONE') {
        const linked = await getTgLinkedUser(fromId);
        if (!linked) {
          await answerCallbackQuery(cq.id, '⚠️ Tautkan akun dulu di chat pribadi Bot (/start)!');
          return Response.json({ ok: true });
        }
        const wos = await readTable('work_orders', 200);
        const wo = wos.find((w) => String(w.id) === String(arg));
        if (!wo) { await answerCallbackQuery(cq.id, 'WO tidak ditemukan.'); return Response.json({ ok: true }); }
        if (!canActorManageWo(linked, wo)) { await answerCallbackQuery(cq.id, `⛔ WO ini untuk ${wo.assigned_to || 'petugas lain'}.`); return Response.json({ ok: true }); }
        if (String(wo.status || '').toLowerCase() === 'selesai') { await answerCallbackQuery(cq.id, '✅ WO ini sudah Selesai.'); return Response.json({ ok: true }); }

        if (cmd === 'WO_WIP') {
          const curSt = String(wo.status || '').toLowerCase();
          if (curSt === 'dikerjakan' || curSt === 'dalam proses') {
            await answerCallbackQuery(cq.id, '🔨 WO ini sudah berstatus Sedang Dikerjakan.');
            return Response.json({ ok: true });
          }
          const startedAt = wibNowLabel('datetime');
          const relTable = wo.wo_category === 'TGS' ? 'operational_tasks' : 'damage_reports';
          let relRow = null;
          if (wo.report_id) {
            try {
              const relRows = await readTable(relTable, 250);
              relRow = relRows.find((r) => String(r.id) === String(wo.report_id)) || null;
            } catch (e) {}
          }
          const updatedKb = [[
            { text: `🔨 Sedang Dikerjakan (${linked.full_name.split(' ')[0]})`, callback_data: `WO_WIP:${wo.id}` },
            { text: '✅ Pekerjaan Selesai', callback_data: `WO_DONE:${wo.id}` }
          ]];
          const hasPhoto = Boolean(cq.message?.photo?.length || cq.message?.document || cq.message?.caption !== undefined);
          const origBody = String(hasPhoto ? (cq.message?.caption || '') : (cq.message?.text || '')).trim();
          const statusStamp = `\n\n🔨 <b>STATUS: SEDANG DIKERJAKAN</b>\nPetugas: <b>${escapeHtml(linked.full_name)}</b>\nMulai: ${escapeHtml(startedAt)} WIB`;
          const nextBody = origBody.includes('STATUS: SEDANG DIKERJAKAN') ? origBody : (origBody + statusStamp);
          const editTask = (cq.message?.message_id && cqChatId)
            ? (hasPhoto
                ? editTelegramCaption(cqChatId, cq.message.message_id, nextBody, updatedKb)
                : editTelegramMessage(cqChatId, cq.message.message_id, nextBody, updatedKb))
            : Promise.resolve();
          const reporterNotify = relRow?.reporter_chat_id
            ? sendTelegramRaw(
                relRow.reporter_chat_id,
                `🔨 <b>Laporan Anda Sedang Dikerjakan!</b>\nKode: <code>${escapeHtml(relRow.tracking_code || relRow.task_code || '-')}</code>\nJudul: ${escapeHtml(wo.title)}\nPetugas: <b>${escapeHtml(linked.full_name)}</b>\nWaktu Mulai: ${escapeHtml(startedAt)} WIB`
              ).catch(() => {})
            : Promise.resolve();

          await Promise.all([
            answerCallbackQuery(cq.id, `🔨 Diubah ke Sedang Dikerjakan oleh ${linked.full_name}`),
            updateRowById('work_orders', wo.id, { status: 'Dikerjakan' }),
            wo.report_id ? updateRowById(relTable, wo.report_id, { status: 'Dikerjakan' }).catch(() => {}) : Promise.resolve(),
            editTask,
            reporterNotify,
            sendToGroupTopic('wo', `🔨 <b>WO SEDANG DIKERJAKAN</b>\nJudul: ${escapeHtml(wo.title)}\nPetugas: <b>${escapeHtml(linked.full_name)}</b>\nWaktu Mulai: ${escapeHtml(startedAt)} WIB`)
          ]);
          return Response.json({ ok: true });
        }

        if (cmd === 'WO_DONE') {
          await setTgState(fromId, { step: 'WAIT_WO_AFTER_PHOTO', data: { woId: wo.id } });
          const dmRes = await sendTelegramRaw(fromId, `📸 <b>KONFIRMASI PEKERJAAN SELESAI</b>\nJudul: <b>${escapeHtml(wo.title)}</b>\n\nSilakan kirim <b>Foto After (Bukti Pekerjaan Selesai)</b> langsung di chat ini sekarang!`, null, [[{ text: '❌ Batal', callback_data: 'BOT_ACT:CANCEL' }]]);
          await answerCallbackQuery(cq.id, dmRes?.ok ? '📩 Cek chat pribadi Bot untuk kirim Foto After!' : '⚠️ Buka chat pribadi Bot & tekan Start dulu.');
          return Response.json({ ok: true });
        }
      }
      return Response.json({ ok: true });
    }

    const msg = update.message || update.edited_message;
    if (!msg) return Response.json({ ok: true });
    const chatId = msg.chat.id;
    const isPrivate = msg.chat.type === 'private';
    const threadId = msg.message_thread_id || null;
    const senderName = msg.from ? ([msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || msg.from.username || 'User') : 'User';

    const isImgDoc = msg.document && String(msg.document.mime_type || '').startsWith('image/');
    const incomingFileId = (msg.photo && msg.photo.length) ? msg.photo[msg.photo.length - 1].file_id : (isImgDoc ? msg.document.file_id : '');

    if (incomingFileId && isPrivate) {
      const state = await getTgState(chatId);
      const photoUrl = `/api/tg-photo?file_id=${encodeURIComponent(incomingFileId)}`;
      if (state?.step === 'WAIT_REPORT_PHOTO') {
        if (msg.media_group_id) await checkAndMarkDedup(`TG_MG_${msg.media_group_id}`, 120);
        await clearTgState(chatId);
        await finalizeBotDamageReport(chatId, state.data, photoUrl, originUrl);
        return Response.json({ ok: true });
      }
      if (state?.step === 'WAIT_WO_AFTER_PHOTO') {
        if (msg.media_group_id) await checkAndMarkDedup(`TG_MG_${msg.media_group_id}`, 120);
        const linked = await getTgLinkedUser(chatId);
        await clearTgState(chatId);
        await completeWoFromBot(chatId, state.data.woId, photoUrl, linked, originUrl);
        return Response.json({ ok: true });
      }
      if (msg.media_group_id && await checkAndMarkDedup(`TG_MG_${msg.media_group_id}`, 120)) {
        return Response.json({ ok: true });
      }
      const alreadyWarned = await checkAndMarkDedup(`TG_NOSESS_${chatId}`, 120);
      if (!alreadyWarned) {
        await sendTelegramRaw(chatId, '⚠️ Tidak ada sesi upload foto yang aktif. Klik <b>🔧 Buat Laporan</b> atau <b>✅ Pekerjaan Selesai</b> terlebih dahulu.', threadId, [[{ text: '🏠 Menu Utama', callback_data: 'BOT_ACT:MENU' }, { text: '🛑 Selesai', callback_data: 'BOT_ACT:END_SESSION' }]]);
      }
      return Response.json({ ok: true });
    }

    if (!msg.text) return Response.json({ ok: true });
    const text = String(msg.text || '').trim();

    if (text === '/batal' || text === '/cancel') {
      await clearTgState(chatId);
      await sendTelegramRaw(chatId, '❌ Proses dibatalkan.', threadId, [[{ text: '🏠 Menu Utama', callback_data: 'BOT_ACT:MENU' }]]);
      return Response.json({ ok: true });
    }

    if (text.startsWith('/start')) {
      try {
        await getDb().execute(`CREATE TABLE IF NOT EXISTS telegram_subscribers (
          chat_id TEXT PRIMARY KEY,
          username TEXT DEFAULT '',
          full_name TEXT DEFAULT '',
          role_label TEXT DEFAULT 'Petugas / Guru',
          is_active INTEGER DEFAULT 1,
          linked_at TEXT NOT NULL
        )`);
        await getDb().execute({
          sql: `INSERT INTO telegram_subscribers (chat_id, username, full_name, role_label, is_active, linked_at)
                VALUES (?, ?, ?, 'Tautan Tombol Start', 1, ?)
                ON CONFLICT(chat_id) DO UPDATE SET username = excluded.username, full_name = excluded.full_name, is_active = 1`,
          args: [String(chatId), msg.from?.username || '', senderName, new Date().toISOString()]
        });
      } catch (e) {}

      await clearTgState(chatId);
      const startCode = text.replace('/start', '').trim().toUpperCase();
      if (startCode.startsWith('AMB-')) {
        const reqs = await readTable('bhp_requisitions', 150);
        const reqRow = reqs.find((r) => String(r.req_code || '').toUpperCase() === startCode);
        if (reqRow) {
          await updateRowById('bhp_requisitions', reqRow.id, { requester_chat_id: String(chatId) });
          await sendTelegramRaw(chatId, `✅ <b>Notifikasi Aktif!</b>\nKode Pengambilan: <code>${escapeHtml(reqRow.req_code)}</code>\nStatus: <b>${escapeHtml(reqRow.status)}</b>`, threadId);
        } else {
          await sendTelegramRaw(chatId, `Kode pengambilan <b>${escapeHtml(startCode)}</b> tidak ditemukan.`, threadId);
        }
      } else if (startCode && startCode !== 'SARPRAS') {
        const res = await trackPublicTicket(startCode);
        if (res.found) {
          await sendTelegramRaw(chatId, `📌 <b>${escapeHtml(res.code)}</b>\nJudul: ${escapeHtml(res.title)}\nLokasi: ${escapeHtml(res.location)}\nStatus: <b>${escapeHtml(res.status)}</b>`, threadId);
        } else {
          await sendBotMainMenu(chatId, threadId);
        }
      } else {
        await sendBotMainMenu(chatId, threadId);
      }
      return Response.json({ ok: true });
    }

    if (text.startsWith('/cekid')) {
      const topicInfo = threadId ? `<code>${threadId}</code>` : '<i>(General / Bukan Topik)</i>';
      await sendTelegramRaw(
        chatId,
        `🆔 <b>INFO ID TELEGRAM</b>
• <b>Chat ID Grup / Chat:</b> <code>${chatId}</code>
• <b>Topic ID (Thread ID):</b> ${topicInfo}`,
        threadId
      );
      return Response.json({ ok: true });
    }

    if (text.startsWith('/menu')) {
      await clearTgState(chatId);
      await sendBotMainMenu(chatId, threadId);
      return Response.json({ ok: true });
    }

    if (text.startsWith('/lacak')) {
      const code = text.replace('/lacak', '').trim().toUpperCase();
      if (!code) {
        await sendTelegramRaw(chatId, 'Contoh: <code>/lacak SRP-261201-ABC12</code>', threadId);
      } else {
        const res = await trackPublicTicket(code);
        await sendTelegramRaw(chatId, res.found ? `📌 <b>${escapeHtml(res.code)}</b>\nJudul: ${escapeHtml(res.title)}\nStatus: <b>${escapeHtml(res.status)}</b>` : `❌ Kode <b>${escapeHtml(code)}</b> tidak ditemukan.`, threadId);
      }
      return Response.json({ ok: true });
    }

    if (isPrivate) {
      const state = await getTgState(chatId);
      if (state?.step === 'WAIT_LINK_USERNAME') {
        const profiles = await readTable('profiles');
        const found = profiles.find((p) => String(p.email || '').trim().toLowerCase() === text.toLowerCase());
        if (!found) {
          await sendTelegramRaw(chatId, `❌ Username <code>${escapeHtml(text)}</code> tidak ditemukan. Ketik ulang atau ketik /batal.`, threadId);
          return Response.json({ ok: true });
        }
        const linked = await linkTgUser(chatId, found);
        await clearTgState(chatId);
        await sendTelegramRaw(chatId, `✅ <b>Akun Berhasil Tertaut!</b>\nNama: <b>${escapeHtml(linked.full_name)}</b>`, threadId);
        await sendBotMainMenu(chatId, threadId);
        return Response.json({ ok: true });
      }

      if (state?.step === 'WAIT_ROOM_TITLE') {
        const dashIdx = text.indexOf('-');
        const roomPart = dashIdx !== -1 ? text.slice(0, dashIdx).trim() : '-';
        const titlePart = dashIdx !== -1 ? text.slice(dashIdx + 1).trim() : text;
        if (!titlePart) {
          await sendTelegramRaw(chatId, '⚠️ Keluhan belum terisi. Contoh: <code>Kamar 102 - Keran patah</code>', threadId);
          return Response.json({ ok: true });
        }
        state.step = 'WAIT_REPORT_PHOTO';
        state.data.room = roomPart || '-';
        state.data.title = titlePart;
        state.data.desc = titlePart;
        state.data.senderName = state.data.senderName || senderName;
        await setTgState(chatId, state);
        await sendTelegramRaw(chatId, '📷 Sekarang silakan kirim <b>Foto Kondisi Kerusakan</b> (1 foto), atau klik <b>Lewati Foto</b>:', threadId, [[{ text: '⏭️ Lewati Foto & Kirim Laporan', callback_data: 'BOT_ACT:SKIP_PHOTO' }], [{ text: '❌ Batal', callback_data: 'BOT_ACT:CANCEL' }]]);
        return Response.json({ ok: true });
      }

      if (state?.step === 'WAIT_TRACK_CODE') {
        await clearTgState(chatId);
        const res = await trackPublicTicket(text.toUpperCase());
        await sendTelegramRaw(chatId, res.found ? `📌 <b>${escapeHtml(res.code)}</b>\nJudul: ${escapeHtml(res.title)}\nStatus: <b>${escapeHtml(res.status)}</b>` : `❌ Kode <b>${escapeHtml(text.toUpperCase())}</b> tidak ditemukan.`, threadId, [[{ text: '🏠 Menu Utama', callback_data: 'BOT_ACT:MENU' }]]);
        return Response.json({ ok: true });
      }
    }

    return Response.json({ ok: true });
  } catch (err) {
    console.error('TG_ERR:', err);
    return Response.json({ ok: true });
  }
}
