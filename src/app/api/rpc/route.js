export const dynamic = 'force-dynamic';

import {
  getDb,
  TABLE_COLUMNS,
  ensureDatabaseReady,
  readTable,
  insertRow,
  updateRowById,
  deleteRowById,
  saveMediaFile,
  appendAuditLog,
  autoAssignWorkerByBuilding,
  hashPassword,
  escapeHtml,
  uuid,
  wibNowLabel,
  SIX_OFFICIAL_AREAS,
  DEFAULT_UI_CONFIG
} from '@/lib/db';
import { getTelegramBotUsername, sendTelegramRaw, sendToGroupTopic, sendTelegramDocument, sendDocumentToGroupTopic, sendTelegramPhoto, sendPhotoToGroupTopic, sendMediaFileToGroupTopic, base64ObjToBuffer, getTgLinkedChatsByFilter } from '@/lib/telegram';
import { buildPurchaseRequisitionPdf, buildPickupListPdf, DEFAULT_SIGNATORIES } from '@/lib/pdfGenerator';

function sanitizeProfile(p) {
  return {
    id: p.id,
    email: p.email,
    full_name: p.full_name,
    role: p.role,
    is_wks_humsar: p.is_wks_humsar === true || String(p.is_wks_humsar).toUpperCase() === 'TRUE',
    is_active: !(p.is_active === false || String(p.is_active).toUpperCase() === 'FALSE'),
    is_locked: p.is_locked === true || String(p.is_locked).toUpperCase() === 'TRUE',
    created_at: p.created_at || ''
  };
}

function isWks(user) { return user.role === 'sarpras' && user.is_wks_humsar === true; }
function isSarprasField(user) { return user.role === 'sarpras' && user.is_wks_humsar === false; }
function isCleaningService(user) { return user.role === 'cleaning_service'; }
function isAdminOrDev(user) { return ['admin', 'developer', 'master_developer'].includes(user.role); }
function canOperateSarprasServer(user) { return isSarprasField(user) || isCleaningService(user) || isAdminOrDev(user); }

async function requireAuth(token) {
  if (!token) throw new Error('Sesi tidak valid. Silakan login kembali.');
  const profiles = await readTable('profiles');
  const user = profiles.find((p) => String(p.session_token) === String(token) && String(token) !== '');
  if (!user) throw new Error('Sesi berakhir. Silakan login ulang.');
  const prof = sanitizeProfile(user);
  if (prof.role !== 'master_developer') {
    if (prof.is_locked) throw new Error('Akun Anda sedang dikunci oleh Master Developer.');
    if (!prof.is_active) throw new Error('Akun Anda sedang dinonaktifkan.');
  }
  return prof;
}

async function getPublishedDesign() {
  let cfg = { ...DEFAULT_UI_CONFIG };
  try {
    const rows = await readTable('ui_configs');
    const pub = rows.find((r) => r.key === 'published');
    if (pub?.config_json) cfg = { ...cfg, ...JSON.parse(pub.config_json) };
  } catch (e) {}
  return cfg;
}

async function getDesignState() {
  const rows = await readTable('ui_configs');
  const pubRow = rows.find((r) => r.key === 'published');
  const draftRow = rows.find((r) => r.key === 'draft');
  const histRow = rows.find((r) => r.key === 'history');
  const published = pubRow?.config_json ? { ...DEFAULT_UI_CONFIG, ...JSON.parse(pubRow.config_json) } : { ...DEFAULT_UI_CONFIG };
  const draft = draftRow?.config_json ? { ...published, ...JSON.parse(draftRow.config_json) } : { ...published };
  let history = [];
  if (histRow?.config_json) { try { history = JSON.parse(histRow.config_json); } catch (e) {} }
  return { published, draft, history };
}

async function upsertUiConfigRow(keyName, dataObj, userName) {
  const db = getDb();
  await db.execute({
    sql: 'INSERT OR REPLACE INTO ui_configs (key, config_json, updated_at, updated_by) VALUES (?, ?, ?, ?)',
    args: [keyName, JSON.stringify(dataObj), new Date().toISOString(), userName || '']
  });
}

// Alias upsertUiConfig agar pemanggilan upsertUiConfig(...) di handlers berjalan mulus
const upsertUiConfig = upsertUiConfigRow;

async function notifyWksPjmTelegram(borrowingObj, originUrl = '', letterFileObj = null) {
  const objName = borrowingObj.booking_type === 'ruangan' ? borrowingObj.room_name : borrowingObj.facility_name;
  const baseOrigin = originUrl || process.env.NEXT_PUBLIC_APP_URL || '';
  const docLink = borrowingObj.letter_pdf_url
    ? (String(borrowingObj.letter_pdf_url).startsWith('http') ? borrowingObj.letter_pdf_url : `${baseOrigin}${borrowingObj.letter_pdf_url}`)
    : (baseOrigin ? `${baseOrigin}/app.html?lacak=${encodeURIComponent(borrowingObj.pjm_code)}` : '');
  const parsedFile = base64ObjToBuffer(letterFileObj);
  const msgHtml = `📋 <b>PENGAJUAN PEMINJAMAN (PJM)</b>\nKode: <code>${escapeHtml(borrowingObj.pjm_code)}</code>\nObjek: <b>${escapeHtml(objName || '-')}</b>\nGedung: ${escapeHtml(borrowingObj.building || '-')}\nTanggal: ${escapeHtml(borrowingObj.borrowing_date)} (${escapeHtml(borrowingObj.start_time)}–${escapeHtml(borrowingObj.end_time)})\nPemohon: <b>${escapeHtml(borrowingObj.borrower_name)}</b>\nKeperluan: ${escapeHtml(borrowingObj.purpose || '-')}\nStatus: <i>${escapeHtml(borrowingObj.status)}</i>` + (!parsedFile && docLink ? `\n📎 <a href="${escapeHtml(docLink)}">Buka Berkas Pengajuan</a>` : '');
  const kb = [];
  if (!parsedFile && docLink && docLink.startsWith('http')) {
    kb.push([{ text: '📄 Buka Berkas Pengajuan', url: docLink }]);
  }
  kb.push([
    { text: '✅ Setujui (WKS)', callback_data: `PJM_APP:${borrowingObj.id}` },
    { text: '❌ Tolak (WKS)', callback_data: `PJM_REJ:${borrowingObj.id}` }
  ]);
  const topicKey = borrowingObj.booking_type === 'ruangan' ? 'peminjaman_ruangan' : 'peminjaman_barang';
  if (parsedFile) {
    await sendMediaFileToGroupTopic(topicKey, letterFileObj, msgHtml, kb);
  } else {
    await sendToGroupTopic(topicKey, msgHtml, kb);
  }
  try {
    const wksChats = await getTgLinkedChatsByFilter((u) => u && u.is_wks_humsar === true);
    for (const c of wksChats) {
      const cap = `🔔 <b>NOTIFIKASI JAPRI WKS HUMSAR</b>\n\n${msgHtml}\n\nSilakan klik tombol di bawah untuk menyetujui atau menolak:`;
      if (parsedFile && String(parsedFile.mimeType).toLowerCase().startsWith('image/')) {
        await sendTelegramPhoto(c.chatId, parsedFile.buffer, parsedFile.fileName, parsedFile.mimeType, cap, null, kb);
      } else if (parsedFile) {
        await sendTelegramDocument(c.chatId, parsedFile.buffer, parsedFile.fileName, cap, null, kb);
      } else {
        await sendTelegramRaw(c.chatId, cap, null, kb);
      }
    }
  } catch (e) {}
}


function advanceInspectionDate(dateStr, freq) {
  const base = dateStr ? new Date(String(dateStr).slice(0, 10) + 'T00:00:00Z') : new Date();
  if (Number.isNaN(base.getTime())) return wibNowLabel('ymd-full');
  if (String(freq).toLowerCase().includes('2')) {
    base.setUTCDate(base.getUTCDate() + 14);
  } else {
    base.setUTCMonth(base.getUTCMonth() + 1);
  }
  return base.toISOString().slice(0, 10);
}

async function readScheduledInspections() {
  const cfgs = await readTable('ui_configs');
  const row = cfgs.find((c) => c.key === 'scheduled_inspections_v1');
  if (row?.config_json) {
    try {
      const parsed = JSON.parse(row.config_json);
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {}
  }
  return [];
}

async function sendInspectionAlertToTelegram(item) {
  const text = `🗓️ <b>PENGINGAT PEMERIKSAAN SARANA TERJADWAL</b>\nGedung: <b>${escapeHtml(item.building)}</b>\nZona / Ruang: ${escapeHtml(item.zone || 'Semua Ruangan')}\nKategori: <b>${escapeHtml(item.category)}</b>\nFrekuensi: ${escapeHtml(item.frequency)}\nJadwal: <code>${escapeHtml(item.next_date)}</code>\nPJ Lapangan: <b>${escapeHtml(item.pic_name || '-')}</b>${item.notes ? `\nCatatan: ${escapeHtml(item.notes)}` : ''}`;
  const kb = [[
    { text: '✅ Sudah Diperiksa (Aman)', callback_data: `INSP_DONE:${item.id}` },
    { text: '🔧 Ada Temuan Rusak', callback_data: `INSP_SRP:${item.id}` }
  ]];
  return sendToGroupTopic('penjadwalan', text, kb);
}

async function ensureAssetDisposalTable() {
  await getDb().execute(`
    CREATE TABLE IF NOT EXISTS asset_disposals (
      id TEXT PRIMARY KEY,
      disposal_code TEXT UNIQUE NOT NULL,
      batch_code TEXT DEFAULT '',
      item_id TEXT NOT NULL,
      item_code TEXT DEFAULT '',
      item_name TEXT NOT NULL,
      building TEXT DEFAULT '',
      room_name TEXT DEFAULT '',
      quantity REAL DEFAULT 1,
      unit TEXT DEFAULT 'Unit',
      reason TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      disposal_date TEXT DEFAULT '',
      status TEXT DEFAULT 'Menunggu Persetujuan WKS',
      requested_by TEXT DEFAULT '',
      approved_by TEXT DEFAULT '',
      approved_at TEXT DEFAULT '',
      created_at TEXT NOT NULL
    )
  `);
  try { await getDb().execute("ALTER TABLE asset_disposals ADD COLUMN batch_code TEXT DEFAULT ''"); } catch (e) {}
}

function buildUnifiedDirRooms(roomsRows, itemsRows) {
  const normStr = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
  const map = new Map();

  for (const rm of (roomsRows || [])) {
    const bld = normStr(rm.building || 'UMUM').toUpperCase();
    const nm = normStr(rm.name);
    if (!nm) continue;
    const key = `${bld}||${nm.toUpperCase()}`;
    if (!map.has(key)) {
      map.set(key, {
        id: String(rm.id || ''),
        name: nm,
        building: bld,
        floor: normStr(rm.floor || ''),
        capacity: Number(rm.capacity || 0),
        pic_room: normStr(rm.pic_room || ''),
        pic_photo_url: String(rm.pic_photo_url || '').trim(),
        description: normStr(rm.description || ''),
        created_at: rm.created_at || ''
      });
    } else {
      const cur = map.get(key);
      if (!cur.id && rm.id) cur.id = String(rm.id);
      if (!cur.pic_room && rm.pic_room) cur.pic_room = normStr(rm.pic_room);
      if (!cur.pic_photo_url && rm.pic_photo_url) cur.pic_photo_url = String(rm.pic_photo_url).trim();
      if (!cur.floor && rm.floor) cur.floor = normStr(rm.floor);
    }
  }

  const nameOnlyLookup = new Map();
  for (const [k, v] of map.entries()) {
    const upName = v.name.toUpperCase();
    if (!nameOnlyLookup.has(upName)) nameOnlyLookup.set(upName, k);
  }

  for (const it of (itemsRows || [])) {
    const nm = normStr(it.room_id);
    if (!nm) continue;
    const bld = normStr(it.building || 'UMUM').toUpperCase();
    let key = `${bld}||${nm.toUpperCase()}`;
    if (!map.has(key) && bld === 'UMUM' && nameOnlyLookup.has(nm.toUpperCase())) {
      key = nameOnlyLookup.get(nm.toUpperCase());
    }
    if (!map.has(key)) {
      const entry = {
        id: '',
        name: nm,
        building: bld,
        floor: '',
        capacity: 0,
        pic_room: normStr(it.pic_name || ''),
        pic_photo_url: '',
        description: '',
        created_at: it.created_at || ''
      };
      map.set(key, entry);
      if (!nameOnlyLookup.has(nm.toUpperCase())) nameOnlyLookup.set(nm.toUpperCase(), key);
    } else {
      const cur = map.get(key);
      if (!cur.pic_room && it.pic_name) cur.pic_room = normStr(it.pic_name);
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const cb = a.building.localeCompare(b.building);
    return cb !== 0 ? cb : a.name.localeCompare(b.name);
  });
}

function getCanonicalVercelOrigin(fallbackOrigin = '') {
  const prodHost = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  if (prodHost) return `https://${prodHost}`;
  const cleanFallback = String(fallbackOrigin || '').trim().replace(/\/+$/, '');
  if (cleanFallback && !cleanFallback.includes('s.id') && !cleanFallback.includes('script.google')) {
    return cleanFallback;
  }
  return 'https://sim-sarpras-absw-turso.vercel.app';
}

const handlers = {
  async getPublicPortalDataServer(originUrl) {
    const activeYearStr = String(wibNowLabel('ymd-full')).slice(0, 4);
    const isActiveYearRow = (row) => {
      const d = String(row?.created_at || row?.borrowing_date || '').slice(0, 4);
      return !d || d === activeYearStr;
    };
    const [rawReports, rawTasks, rawWos, rawBorrowings, rawRooms, items, teachers, design, botUsername] = await Promise.all([
      readTable('damage_reports'),
      readTable('operational_tasks'),
      readTable('work_orders'),
      readTable('borrowings'),
      readTable('rooms'),
      readTable('items'),
      readTable('teacher_contacts'),
      getPublishedDesign(),
      getTelegramBotUsername()
    ]);
    const reports = rawReports.filter(isActiveYearRow);
    const tasks = rawTasks.filter(isActiveYearRow);
    const wos = rawWos.filter(isActiveYearRow);
    const borrowings = rawBorrowings.filter(isActiveYearRow);
    const rooms = buildUnifiedDirRooms(rawRooms, items);
    const woByReport = {};
    wos.forEach((w) => { woByReport[String(w.report_id)] = w; });
    const uiCfgsPub = await readTable('ui_configs');
    const permRowPub = uiCfgsPub.find((x) => x.key === 'role_permissions_v1');
    let rolePermissionsPub = {};
    if (permRowPub?.config_json) { try { rolePermissionsPub = JSON.parse(permRowPub.config_json); } catch (e) {} }
    const sopRowPub = uiCfgsPub.find((x) => x.key === 'published_sops_v1');
    let publishedSopsPub = null;
    if (sopRowPub?.config_json) { try { publishedSopsPub = JSON.parse(sopRowPub.config_json); } catch (e) {} }
    const sigRowPub = uiCfgsPub.find((x) => x.key === 'published_signatories_v1');
    let publishedSigsPub = null;
    if (sigRowPub?.config_json) { try { publishedSigsPub = JSON.parse(sigRowPub.config_json); } catch (e) {} }
    return {
      productionOrigin: getCanonicalVercelOrigin(originUrl),
      design,
      publishedSops: Array.isArray(publishedSopsPub) ? publishedSopsPub : null,
      publishedSignatories: Array.isArray(publishedSigsPub) && publishedSigsPub.length ? publishedSigsPub : null,
      rolePermissions: rolePermissionsPub,
      botUsername,
      areas: SIX_OFFICIAL_AREAS,
      rooms: rooms.map((rm) => ({ id: rm.id, name: rm.name, building: rm.building, floor: rm.floor || '', pic_room: rm.pic_room || '', pic_photo_url: rm.pic_photo_url || '' })),
      teacherContacts: teachers.map((t) => ({ id: t.id, full_name: t.full_name, unit: t.unit, telegram_username: t.telegram_username })),
      reports: reports.slice(-30).reverse().map((r) => {
        const w = woByReport[String(r.id)] || {};
        return { id: r.id, tracking_code: r.tracking_code, building: r.building, room: r.room, report_title: r.report_title, assigned_to: w.assigned_to || autoAssignWorkerByBuilding(r.building), status: w.status || r.status, created_at: r.created_at };
      }),
      operationalTasks: tasks.slice(-30).reverse().map((t) => {
        const w = woByReport[String(t.id)] || {};
        return { id: t.id, task_code: t.task_code, building: t.building, room: t.room, task_title: t.task_title, assigned_to: w.assigned_to || autoAssignWorkerByBuilding(t.building), status: w.status || t.status, schedule_date: t.schedule_date || '', created_at: t.created_at };
      }),
      publicBorrowings: borrowings.filter((b) => !String(b.status || '').toUpperCase().includes('TOLAK')).map((b) => ({
        pjm_code: b.pjm_code, booking_type: b.booking_type || (b.room_name ? 'ruangan' : 'sarana'), borrower_name: b.borrower_name, building: b.building, room_name: b.room_name, facility_name: b.facility_name, borrowing_date: String(b.borrowing_date || '').slice(0, 10), return_date: String(b.return_date || b.borrowing_date || '').slice(0, 10), start_time: String(b.start_time || '07:00').slice(0, 5), end_time: String(b.end_time || '12:00').slice(0, 5), purpose: b.purpose, status: b.status
      })),
      publicStats: (() => {
        const bldCounts = {};
        const dmgCounts = {};
        const normDmg = (t) => {
          const s = String(t || '').toLowerCase();
          if (s.includes('ac') || s.includes('dingin') || s.includes('freon')) return 'Unit AC & Pendingin';
          if (s.includes('lampu') || s.includes('listrik') || s.includes('saklar') || s.includes('stopkontak') || s.includes('kabel')) return 'Kelistrikan & Lampu';
          if (s.includes('keran') || s.includes('air') || s.includes('kloset') || s.includes('toilet') || s.includes('pipa') || s.includes('bocor') || s.includes('wudhu')) return 'Sanitasi, Keran & Air';
          if (s.includes('pintu') || s.includes('jendela') || s.includes('kunci') || s.includes('engsel')) return 'Pintu, Jendela & Kunci';
          if (s.includes('meja') || s.includes('kursi') || s.includes('lemari') || s.includes('ranjang')) return 'Meubel (Meja/Kursi/Lemari)';
          if (s.includes('tv') || s.includes('proyektor') || s.includes('sound') || s.includes('cctv') || s.includes('wifi') || s.includes('internet')) return 'Audio Visual & Jaringan';
          const clean = String(t || 'Lainnya').replace(/^\[.*?\]\s*/g, '').trim();
          return clean ? clean.slice(0, 32) : 'Sarana Umum';
        };
        reports.forEach((r) => {
          const b = String(r.building || 'LAINNYA').trim().toUpperCase();
          bldCounts[b] = (bldCounts[b] || 0) + 1;
          const cat = normDmg(r.report_title || r.description);
          dmgCounts[cat] = (dmgCounts[cat] || 0) + 1;
        });
        tasks.forEach((t) => {
          const b = String(t.building || 'LAINNYA').trim().toUpperCase();
          bldCounts[b] = (bldCounts[b] || 0) + 1;
        });
        const topBuildings = Object.entries(bldCounts).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 6);
        const topDamages = Object.entries(dmgCounts).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 6);
        return {
          srpTotal: reports.length,
          srpQueue: reports.filter((r) => !['selesai', 'ditolak'].includes(String(r.status).toLowerCase())).length,
          srpDone: reports.filter((r) => String(r.status).toLowerCase() === 'selesai').length,
          tgsTotal: tasks.length,
          tgsQueue: tasks.filter((t) => !['selesai', 'ditolak'].includes(String(t.status).toLowerCase())).length,
          tgsDone: tasks.filter((t) => String(t.status).toLowerCase() === 'selesai').length,
          pjmTotal: borrowings.length,
          pjmApproved: borrowings.filter((b) => String(b.status).toLowerCase().includes('setuju')).length,
          pjmPending: borrowings.filter((b) => { const st = String(b.status).toLowerCase(); return st.includes('menunggu') || st.includes('pemeriksaan'); }).length,
          topBuildings,
          topDamages
        };
      })()
    };
  },

  async trackPublicTicketServer(rawCode) {
    const rawStr = String(rawCode || '').trim();
    const code = rawStr.toUpperCase();
    if (!code) return { found: false };
    const [reports, tasks, wos, borrowings, items, rooms] = await Promise.all([
      readTable('damage_reports'), readTable('operational_tasks'), readTable('work_orders'), readTable('borrowings'), readTable('items'), readTable('rooms')
    ]);
    if (code.startsWith('ROOM::')) {
      const parts = rawStr.split('::');
      const bldQ = String(parts[1] || '').trim().toUpperCase();
      const rmQ = String(parts[2] || '').trim().toUpperCase();
      const roomObj = rooms.find((r) => String(r.name || '').trim().toUpperCase() === rmQ && (!bldQ || bldQ === 'UMUM' || String(r.building || '').trim().toUpperCase() === bldQ));
      const roomItems = items.filter((it) => String(it.room_id || '').trim().toUpperCase() === rmQ && (!bldQ || bldQ === 'UMUM' || String(it.building || '').trim().toUpperCase() === bldQ));
      const totalUnits = roomItems.reduce((s, x) => s + Number(x.quantity || 0), 0);
      const baikUnits = roomItems.filter((x) => String(x.condition || 'Baik').toLowerCase() === 'baik').reduce((s, x) => s + Number(x.quantity || 0), 0);
      const rusakUnits = Math.max(0, totalUnits - baikUnits);
      const finalName = roomObj ? roomObj.name : (parts[2] || '-');
      const finalBld = (roomObj && roomObj.building) || parts[1] || (roomItems[0] && roomItems[0].building) || '-';
      const finalPic = (roomObj && roomObj.pic_room) || (roomItems[0] && roomItems[0].pic_name) || '-';
      const finalPhoto = (roomObj && roomObj.pic_photo_url) || '';
      return {
        found: true,
        type: 'RUANGAN',
        code: finalName,
        room_name: finalName,
        building: finalBld,
        floor: (roomObj && roomObj.floor) || '',
        pic_room: finalPic,
        pic_photo_url: finalPhoto,
        total_items: roomItems.length,
        total_units: totalUnits,
        baik_units: baikUnits,
        rusak_units: rusakUnits,
        title: `Inventaris Ruangan: ${finalName}`,
        location: finalBld,
        reporter: `PJ Ruangan: ${finalPic}`,
        assigned_to: `${roomItems.length} Jenis Barang (${totalUnits} Unit)`,
        status: 'Data Inventaris Aktif',
        created_at: new Date().toISOString(),
        roomItems: roomItems.map((it) => ({
          code: it.code || '-',
          name: it.name || '-',
          brand: it.brand || '-',
          quantity: Number(it.quantity || 0),
          unit: it.unit || 'Unit',
          condition: it.condition || 'Baik'
        }))
      };
    }
    const rep = reports.find((r) => String(r.tracking_code).toUpperCase().includes(code));
    if (rep) {
      const wo = wos.find((w) => String(w.report_id) === String(rep.id)) || {};
      return { found: true, type: 'SRP', code: rep.tracking_code, title: rep.report_title, location: `${rep.building} · ${rep.room}`, reporter: rep.reporter_name, assigned_to: wo.assigned_to || autoAssignWorkerByBuilding(rep.building), status: wo.status || rep.status, created_at: rep.created_at };
    }
    const tsk = tasks.find((t) => String(t.task_code).toUpperCase().includes(code));
    if (tsk) {
      const wo = wos.find((w) => String(w.report_id) === String(tsk.id)) || {};
      return { found: true, type: 'TGS', code: tsk.task_code, title: tsk.task_title, location: `${tsk.building} · ${tsk.room}`, reporter: tsk.requester_name, assigned_to: wo.assigned_to || autoAssignWorkerByBuilding(tsk.building), status: wo.status || tsk.status, created_at: tsk.created_at };
    }
    const pjm = borrowings.find((b) => String(b.pjm_code).toUpperCase() === code);
    if (pjm) {
      return { found: true, type: 'PJM', code: pjm.pjm_code, title: pjm.room_name ? `Booking Ruangan: ${pjm.room_name}` : pjm.facility_name, location: `${pjm.building || '-'} (${pjm.borrowing_date})`, reporter: pjm.borrower_name, assigned_to: pjm.approved_by || 'Menunggu Verifikasi', status: pjm.status, created_at: pjm.created_at };
    }
    if (code.startsWith('K3-')) {
      try {
        const k3Res = await getDb().execute({ sql: 'SELECT * FROM k3_tickets WHERE UPPER(k3_code) = ? LIMIT 1', args: [code] });
        if (k3Res.rows.length) {
          const k3 = k3Res.rows[0];
          return { found: true, type: 'K3', code: k3.k3_code, title: `[${k3.k3_category}] ${k3.title}`, location: `${k3.building} · ${k3.room}`, reporter: k3.reporter_name, assigned_to: k3.assigned_cs || 'Tim CS', status: k3.status, created_at: k3.created_at };
        }
      } catch (e) {}
    }
    const asset = items.find((it) => String(it.code).toUpperCase() === code);
    if (asset) {
      const rm = rooms.find((r) => String(r.id) === String(asset.room_id));
      return { found: true, type: 'ASET', code: asset.code, title: asset.name, location: `${asset.building || '-'} · ${rm ? rm.name : asset.room_id || '-'}`, reporter: `PIC: ${asset.pic_name || 'Sarpras'}`, assigned_to: `Kondisi: ${asset.condition || 'Baik'}`, status: 'Terdaftar di Inventaris', created_at: asset.created_at };
    }
    return { found: false };
  },

  async submitPublicDamageReportServer(payload, originUrl) {
    const reporterName = String(payload.reporter_name || '').trim();
    const building = String(payload.building || '').trim();
    const room = String(payload.room || '').trim();
    const title = String(payload.report_title || '').trim();
    const desc = String(payload.description || '').trim();
    if (!reporterName || !building || !room || !title || !desc) throw new Error('Lengkapi semua kolom wajib.');

    const uploadedLinks = [];
    for (const f of (Array.isArray(payload.photos) ? payload.photos.slice(0, 5) : [])) {
      const url = await saveMediaFile(f, 'LAPORAN');
      if (url) uploadedLinks.push(`${originUrl}${url}`);
    }
    const id = uuid();
    const srpCode = `SRP-${wibNowLabel('ymd')}-${id.slice(0, 5).toUpperCase()}`;
    const woId = uuid();
    const now = new Date().toISOString();
    const worker = autoAssignWorkerByBuilding(building);

    await insertRow('damage_reports', { id, tracking_code: srpCode, reporter_name: reporterName, building, room, report_title: title, description: desc, status: 'Diterima', photos_json: JSON.stringify(uploadedLinks), reporter_chat_id: '', created_at: now });
    await insertRow('work_orders', { id, report_id: id, title: `[SRP] ${title}`, assigned_to: worker, instructions: desc, status: 'Diterima', completion_photo_url: '', created_by: reporterName, created_at: now, completed_at: '', wo_category: 'SRP' });
    await appendAuditLog('', 'create_damage_report', 'damage_reports', id, { source: 'public', tracking_code: srpCode });
    const srpPhotos = Array.isArray(payload.photos) ? payload.photos.slice(0, 5).filter((p) => p && p.base64) : [];
    const srpCaption = `🔧 <b>LAPORAN KERUSAKAN BARU (SRP)</b>\nKode: <code>${escapeHtml(srpCode)}</code>\nGedung: <b>${escapeHtml(building)}</b> (${escapeHtml(room)})\nJudul: ${escapeHtml(title)}\nPelapor: ${escapeHtml(reporterName)}\nPetugas Gedung: <b>${escapeHtml(worker)}</b>`;
    const srpKb = [[{ text: '▶️ Kerjakan', callback_data: `WO_WIP:${woId}` }, { text: '✅ Pekerjaan Selesai', callback_data: `WO_DONE:${woId}` }]];
    if (srpPhotos.length) {
      await sendMediaFileToGroupTopic('wo', srpPhotos[0], srpCaption, srpKb);
      for (let pi = 1; pi < srpPhotos.length; pi++) {
        await sendMediaFileToGroupTopic('wo', srpPhotos[pi], `📷 Foto lampiran ${pi + 1} (<code>${escapeHtml(srpCode)}</code>)`);
      }
    } else {
      await sendToGroupTopic('wo', srpCaption, srpKb);
    }
    return { success: true, tracking_code: srpCode, assigned_to: worker, bot_username: await getTelegramBotUsername() };
  },

  async submitPublicOperationalTaskServer(payload) {
    const reqName = String(payload.requester_name || '').trim();
    const building = String(payload.building || '').trim();
    const room = String(payload.room || '-').trim();
    const title = String(payload.task_title || '').trim();
    const desc = String(payload.description || '').trim();
    const cat = String(payload.service_category || 'Dukungan Acara').trim();
    if (!reqName || !building || !title) throw new Error('Nama pemohon, gedung, dan judul kegiatan wajib diisi.');

    const id = uuid();
    const tgsCode = `TGS-${wibNowLabel('ymd')}-${id.slice(0, 5).toUpperCase()}`;
    const woId = uuid();
    const now = new Date().toISOString();
    const worker = autoAssignWorkerByBuilding(building);

    await insertRow('operational_tasks', { id, task_code: tgsCode, requester_name: reqName, service_category: cat, building, room, task_type: cat, task_title: title, description: desc, schedule_date: payload.schedule_date || '', photos_json: '[]', status: 'Diterima', work_order_id: woId, reporter_chat_id: '', created_at: now });
    await insertRow('work_orders', { id: woId, report_id: id, title: `[TGS] ${title}`, assigned_to: worker, instructions: desc, status: 'Diterima', completion_photo_url: '', created_by: reqName, created_at: now, completed_at: '', wo_category: 'TGS' });
    await appendAuditLog('', 'create_operational_task', 'operational_tasks', id, { task_code: tgsCode });
    const tgsFiles = [
      ...(Array.isArray(payload.photos) ? payload.photos : []),
      ...(payload.attachment ? [payload.attachment] : []),
      ...(payload.file ? [payload.file] : [])
    ].filter((f) => f && f.base64);
    const tgsCaption = `🛠️ <b>PELAYANAN OPERASIONAL BARU (TGS)</b>\nKode: <code>${escapeHtml(tgsCode)}</code>\nKategori: ${escapeHtml(cat)}\nGedung: <b>${escapeHtml(building)}</b> (${escapeHtml(room)})\nKegiatan: ${escapeHtml(title)}\nPemohon: ${escapeHtml(reqName)}\nPetugas: <b>${escapeHtml(worker)}</b>`;
    const tgsKb = [[{ text: '▶️ Kerjakan', callback_data: `WO_WIP:${woId}` }, { text: '✅ Pekerjaan Selesai', callback_data: `WO_DONE:${woId}` }]];
    if (tgsFiles.length) {
      await sendMediaFileToGroupTopic('wo', tgsFiles[0], tgsCaption, tgsKb);
    } else {
      await sendToGroupTopic('wo', tgsCaption, tgsKb);
    }
    return { success: true, task_code: tgsCode, assigned_to: worker, bot_username: await getTelegramBotUsername() };
  },

  async requestUrgentBorrowingServer(payload, originUrl) {
    const borrowerName = String(payload.borrower_name || '').trim();
    const bType = payload.booking_type === 'sarana' ? 'sarana' : 'ruangan';
    if (!borrowerName) throw new Error('Pilih Nama Peminjam terlebih dahulu sebelum meminta izin mendadak.');
    const bDate = String(payload.borrowing_date || wibNowLabel('ymd-full')).slice(0, 10);
    const rDate = String(payload.return_date || bDate).slice(0, 10);
    const startT = String(payload.start_time || '07:15').slice(0, 5);
    const endT = String(payload.end_time || '08:00').slice(0, 5);
    const purpose = String(payload.purpose || '-').trim() || '-';
    const building = String(payload.building || '-').trim() || '-';
    const roomName = bType === 'ruangan' ? String(payload.room_name || '-').trim() : '';
    const facilityName = bType === 'sarana' ? String(payload.facility_name || '-').trim() : '';

    const token = `URG-${wibNowLabel('ymd')}-${uuid().slice(0, 6).toUpperCase()}`;
    const configs = await readTable('ui_configs');
    const existingRow = configs.find((c) => c.key === 'urgent_pjm_tokens_v1');
    let tokenMap = {};
    if (existingRow?.config_json) {
      try { tokenMap = JSON.parse(existingRow.config_json) || {}; } catch (e) { tokenMap = {}; }
    }
    // Silent limit: 1x per borrower per calendar month (YYYY-MM), without advertising quota
    const curMonth = wibNowLabel('ymd-full').slice(0, 7);
    const normBorrower = borrowerName.toUpperCase().replace(/\s+/g, ' ');
    const alreadyThisMonth = Object.values(tokenMap).find((t) => {
      if (!t || t.status === 'rejected') return false;
      const tMonth = String(t.created_at || t.borrowing_date || '').slice(0, 7);
      const tName = String(t.borrower_name || '').trim().toUpperCase().replace(/\s+/g, ' ');
      return tMonth === curMonth && tName === normBorrower;
    });
    if (alreadyThisMonth) {
      throw new Error('Permohonan mendadak Anda tidak dapat diproses otomatis. Silakan koordinasi langsung dengan Tim Sarpras / WKS HUMSAR.');
    }

    const borId = uuid();
    const pjmCode = `PJM-${wibNowLabel('ymd')}-${borId.slice(0, 5).toUpperCase()}`;
    const createdIso = new Date().toISOString();
    const urgentPurpose = `[MENDADAK] ${purpose}`;
    const bRow = {
      id: borId,
      pjm_code: pjmCode,
      borrower_name: borrowerName,
      building,
      room_name: roomName,
      facility_name: facilityName,
      borrowing_date: bDate,
      return_date: rDate,
      start_time: startT,
      end_time: endT,
      purpose: urgentPurpose,
      letter_pdf_url: '',
      status: 'Menunggu Izin (Mendadak)',
      approved_by: '',
      approved_at: '',
      reporter_chat_id: '',
      created_at: createdIso,
      booking_type: bType
    };
    await insertRow('borrowings', bRow);

    const entry = {
      token,
      borrowing_id: borId,
      pjm_code: pjmCode,
      status: 'pending',
      booking_type: bType,
      borrower_name: borrowerName,
      building,
      room_name: roomName,
      facility_name: facilityName,
      borrowing_date: bDate,
      return_date: rDate,
      start_time: startT,
      end_time: endT,
      purpose,
      approved_by: '',
      approved_at: '',
      created_at: createdIso,
      origin_url: String(originUrl || '').replace(/\/+$/, '')
    };
    tokenMap[token] = entry;
    const nowIso = new Date().toISOString();
    if (existingRow) {
      await updateRowById('ui_configs', 'urgent_pjm_tokens_v1', { config_json: JSON.stringify(tokenMap), updated_at: nowIso });
    } else {
      await insertRow('ui_configs', { id: uuid(), key: 'urgent_pjm_tokens_v1', config_json: JSON.stringify(tokenMap), updated_at: nowIso });
    }

    const baseOrigin = String(originUrl || 'https://verceltursoapp.vercel.app').replace(/\/+$/, '');
    const specialUrl = `${baseOrigin}/?urgent_pjm=${encodeURIComponent(token)}`;
    const topicKey = bType === 'ruangan' ? 'peminjaman_ruangan' : 'peminjaman_barang';
    const objLabel = bType === 'ruangan' ? (roomName || '-') : (facilityName || '-');
    const msgHtml =
      `⚡ <b>PERMOHONAN IZIN RESERVASI MENDADAK (&lt; H-3)</b>\n` +
      `Kode Izin: <code>${escapeHtml(token)}</code>\n` +
      `Pemohon: <b>${escapeHtml(borrowerName)}</b>\n` +
      `Gedung: <b>${escapeHtml(building)}</b>\n` +
      `Objek (${bType === 'ruangan' ? 'Ruangan' : 'Sarana'}): <b>${escapeHtml(objLabel)}</b>\n` +
      `Tanggal &amp; Jam: <b>${escapeHtml(bDate)} · ${escapeHtml(startT)}–${escapeHtml(endT)}</b>\n` +
      `Keperluan: <i>${escapeHtml(purpose)}</i>\n\n` +
      `Pengajuan ini kurang dari batas minimal <b>H-3</b>. Mohon konfirmasi Tim Sarpras untuk memberikan izin akses link &amp; QR reservasi khusus (1× pakai).`;
    const kb = [[
      { text: '✅ Setujui & Simpan', callback_data: `URG_APP:${token}` },
      { text: '❌ Tolak', callback_data: `URG_REJ:${token}` }
    ]];
    await sendToGroupTopic(topicKey, msgHtml, kb);
    return {
      success: true,
      token,
      special_url: specialUrl,
      status: 'pending',
      borrower_name: borrowerName,
      borrowing_date: bDate,
      start_time: startT,
      end_time: endT,
      bot_username: await getTelegramBotUsername()
    };
  },

  async getUrgentBorrowingTokenServer(token) {
    const cleanToken = String(token || '').trim().toUpperCase();
    if (!cleanToken) throw new Error('Kode izin mendadak tidak valid.');
    const configs = await readTable('ui_configs');
    const existingRow = configs.find((c) => c.key === 'urgent_pjm_tokens_v1');
    let tokenMap = {};
    if (existingRow?.config_json) {
      try { tokenMap = JSON.parse(existingRow.config_json) || {}; } catch (e) { tokenMap = {}; }
    }
    const entry = tokenMap[cleanToken];
    if (!entry) throw new Error('Link izin reservasi mendadak tidak ditemukan.');
    if (entry.status === 'pending') throw new Error('Izin reservasi mendadak masih menunggu persetujuan Tim Sarpras di Telegram.');
    if (entry.status === 'rejected') throw new Error('Permohonan izin reservasi mendadak ini telah ditolak oleh Tim Sarpras.');
    if (entry.status === 'used') throw new Error('Link reservasi khusus ini sudah pernah digunakan (berlaku 1× pakai).');
    return { success: true, entry };
  },

  async submitPublicBorrowingServer(payload, originUrl) {
    const borrowerName = String(payload.borrower_name || '').trim();
    const bType = payload.booking_type === 'sarana' ? 'sarana' : 'ruangan';
    if (!borrowerName) throw new Error('Nama peminjam wajib diisi.');
    const urgentToken = String(payload.urgent_token || '').trim().toUpperCase();
    let urgentApprovedBy = '';
    let urgentRowRef = null;
    let urgentMapRef = null;
    if (urgentToken) {
      const configs = await readTable('ui_configs');
      urgentRowRef = configs.find((c) => c.key === 'urgent_pjm_tokens_v1');
      if (urgentRowRef?.config_json) {
        try { urgentMapRef = JSON.parse(urgentRowRef.config_json) || {}; } catch (e) { urgentMapRef = {}; }
      }
      const entry = urgentMapRef && urgentMapRef[urgentToken];
      if (!entry || entry.status !== 'approved') {
        throw new Error('Link reservasi mendadak belum disetujui atau sudah digunakan.');
      }
      urgentApprovedBy = entry.approved_by || 'Tim Sarpras';
    } else {
      const todayStr = wibNowLabel('ymd-full');
      if (payload.borrowing_date) {
        const diffDays = Math.round((new Date(`${String(payload.borrowing_date).slice(0, 10)}T00:00:00`).getTime() - new Date(`${todayStr}T00:00:00`).getTime()) / 86400000);
        if (diffDays < 3) throw new Error('Pengajuan peminjaman paling lambat H-3. Untuk tanggal mendadak, klik tombol "Ajukan Izin Reservasi Mendadak".');
      }
    }
    const startT = String(payload.start_time || '07:00').slice(0, 5);
    const endT = String(payload.end_time || '12:00').slice(0, 5);
    if (bType === 'ruangan' && payload.room_name && payload.borrowing_date) {
      const bors = await readTable('borrowings');
      const conflict = bors.find((b) => !String(b.status || '').toUpperCase().includes('TOLAK') && String(b.room_name || '').trim().toUpperCase() === String(payload.room_name).trim().toUpperCase() && String(b.borrowing_date || '').slice(0, 10) === String(payload.borrowing_date).slice(0, 10) && !(endT <= String(b.start_time || '00:00').slice(0, 5) || startT >= String(b.end_time || '23:59').slice(0, 5)));
      if (conflict) throw new Error(`Jadwal bentrok dengan ${conflict.pjm_code}!`);
    }
    let letterPdfUrl = '';
    if (payload.letter_file?.base64) {
      const url = await saveMediaFile(payload.letter_file, 'SURAT_PINJAM');
      if (url) letterPdfUrl = `${originUrl}${url}`;
    }
    const id = uuid();
    const pjmCode = `PJM-${wibNowLabel('ymd')}-${id.slice(0, 5).toUpperCase()}`;
    const bRow = { id, pjm_code: pjmCode, borrower_name: borrowerName, building: payload.building || '-', room_name: bType === 'ruangan' ? (payload.room_name || '-') : '', facility_name: bType === 'sarana' ? (payload.facility_name || '-') : '', borrowing_date: payload.borrowing_date || '', return_date: payload.return_date || payload.borrowing_date || '', start_time: startT, end_time: endT, purpose: payload.purpose || '-', letter_pdf_url: letterPdfUrl, status: 'Pemeriksaan Admin', approved_by: '', approved_at: '', reporter_chat_id: '', created_at: new Date().toISOString(), booking_type: bType };
    if (urgentToken) {
      bRow.purpose = `[MENDADAK • Izin: ${urgentApprovedBy}] ${bRow.purpose}`;
    }
    await insertRow('borrowings', bRow);
    if (urgentToken && urgentRowRef && urgentMapRef && urgentMapRef[urgentToken]) {
      urgentMapRef[urgentToken].status = 'used';
      urgentMapRef[urgentToken].used_pjm_code = pjmCode;
      urgentMapRef[urgentToken].used_at = new Date().toISOString();
      await updateRowById('ui_configs', 'urgent_pjm_tokens_v1', { config_json: JSON.stringify(urgentMapRef), updated_at: new Date().toISOString() });
    }
    await notifyWksPjmTelegram(bRow, originUrl, payload.letter_file || null);
    return { success: true, pjm_code: pjmCode, urgent_used: Boolean(urgentToken), bot_username: await getTelegramBotUsername() };
  },

  async loginServer(email, password) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const profiles = await readTable('profiles');
    const found = profiles.find((p) => String(p.email || '').trim().toLowerCase() === cleanEmail);
    if (!found) throw new Error('Email / username tidak terdaftar.');
    if (String(found.password_hash) !== hashPassword(password) && String(found.password_hash) !== String(password)) throw new Error('Password salah.');
    const prof = sanitizeProfile(found);
    if (prof.role !== 'master_developer') {
      if (prof.is_locked) throw new Error('Akun Anda sedang dikunci.');
      if (!prof.is_active) throw new Error('Akun Anda sedang dinonaktifkan.');
    }
    const token = `${uuid()}-${Date.now()}`;
    const updated = await updateRowById('profiles', found.id, { session_token: token });
    await appendAuditLog(found.id, 'user_login', 'profiles', found.id, { title: found.full_name, role: found.role });
    return { token, profile: sanitizeProfile(updated) };
  },

  async logoutServer(token) {
    const profiles = await readTable('profiles');
    const found = profiles.find((p) => String(p.session_token) === String(token));
    if (found) await updateRowById('profiles', found.id, { session_token: '' });
    return { success: true };
  },

  async getAllSystemDataServer(token, originUrl) {
    const user = await requireAuth(token);
    const activeYearStr = String(wibNowLabel('ymd-full')).slice(0, 4);
    const isActiveYearRow = (row) => {
      const d = String(row?.created_at || row?.borrowing_date || '').slice(0, 4);
      return !d || d === activeYearStr;
    };
    const [botUsername, profiles, teacherContacts, rawDamageReports, rawOperationalTasks, rawWorkOrders, workOrderNotes, workOrderPhotos, workOrderApprovals, rawBorrowings, items, stockTransactions, stockOpnames, bhpRequisitions, maintenance, categories, rooms, rawLogs, designState, uiConfigs] = await Promise.all([
      getTelegramBotUsername(), readTable('profiles'), readTable('teacher_contacts'), readTable('damage_reports'), readTable('operational_tasks'), readTable('work_orders'), readTable('work_order_notes'), readTable('work_order_photos'), readTable('work_order_approvals'), readTable('borrowings'), readTable('items'), readTable('stock_transactions'), readTable('stock_opname'), readTable('bhp_requisitions'), readTable('maintenance'), readTable('categories'), readTable('rooms'), readTable('activity_logs', 40), getDesignState(), readTable('ui_configs')
    ]);
    const damageReports = rawDamageReports.filter(isActiveYearRow);
    const operationalTasks = rawOperationalTasks.filter(isActiveYearRow);
    const workOrders = rawWorkOrders.filter(isActiveYearRow);
    const borrowings = rawBorrowings.filter(isActiveYearRow);
    const getCfg = (k, defVal) => {
      const r = uiConfigs.find((x) => x.key === k);
      if (!r?.config_json) return defVal;
      try { return JSON.parse(r.config_json); } catch (e) { return defVal; }
    };
    return {
      productionOrigin: getCanonicalVercelOrigin(originUrl),
      currentUser: user,
      botUsername,
      areas: SIX_OFFICIAL_AREAS,
      spreadsheetUrl: '',
      profiles: profiles.map(sanitizeProfile),
      teacherContacts,
      damageReports: damageReports.reverse(),
      operationalTasks: operationalTasks.reverse(),
      workOrders: workOrders.reverse(),
      workOrderNotes,
      workOrderPhotos,
      workOrderApprovals: workOrderApprovals.reverse(),
      borrowings: borrowings.reverse(),
      items: items.reverse(),
      stockTransactions,
      stockOpnames: stockOpnames.reverse(),
      bhpRequisitions: bhpRequisitions.reverse(),
      maintenance: maintenance.reverse(),
      categories,
      rooms: buildUnifiedDirRooms(rooms, items),
      activityLogs: rawLogs.reverse().map((l) => {
        let details = {}; try { details = JSON.parse(l.details_json || '{}'); } catch (e) {}
        return { id: l.id, user_id: l.user_id, action: l.action, table_name: l.table_name, record_id: l.record_id, details, created_at: l.created_at };
      }),
      assetDisposals: await (async () => { await ensureAssetDisposalTable(); const r = await getDb().execute('SELECT * FROM asset_disposals ORDER BY created_at DESC LIMIT 200'); return r.rows.map((x) => ({ ...x })); })(),
      scheduledInspections: getCfg('scheduled_inspections_v1', []),
      auditSarana: getCfg('audit_sarana_data', {}),
      rolePermissions: getCfg('role_permissions_v1', {}),
      publishedSops: getCfg('published_sops_v1', null),
      publishedSignatories: getCfg('published_signatories_v1', null),
      designState
    };
  },

  async sendWoQueueAlertServer(token) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isWks(user)) throw new Error('Hanya Admin / Pimpinan yang dapat mengirim alert antrean WO ke grup.');
    const [wos, reps, tasks] = await Promise.all([
      readTable('work_orders'),
      readTable('damage_reports'),
      readTable('operational_tasks')
    ]);
    const srcMap = {};
    reps.forEach((r) => { srcMap[String(r.id)] = { code: r.tracking_code, loc: `${r.building} (${r.room})` }; });
    tasks.forEach((t) => { srcMap[String(t.id)] = { code: t.task_code, loc: `${t.building} (${t.room})` }; });

    const active = wos.filter((w) => !['selesai', 'ditutup', 'ditolak'].includes(String(w.status || '').toLowerCase()));
    if (!active.length) throw new Error('Tidak ada antrean WO aktif saat ini.');

    const lines = active.slice(0, 15).map((w, idx) => {
      const s = srcMap[String(w.report_id)] || {};
      return `${idx + 1}. <code>${escapeHtml(s.code || '-')}</code> <b>${escapeHtml(w.title)}</b>
   📍 ${escapeHtml(s.loc || '-')} | 👷 ${escapeHtml(w.assigned_to || '-')} | <i>${escapeHtml(w.status)}</i>`;
    }).join('\n');

    const extraNote = active.length > 15 ? `\n...dan ${active.length - 15} antrean WO lainnya.` : '';
    const msg = `🚨 <b>PENGINGAT ANTREAN WORK ORDER AKTIF (${active.length} WO)</b>\nDiingatkan oleh: <b>${escapeHtml(user.full_name)}</b>\n\n${lines}${extraNote}\n\nMohon tim lapangan segera menindaklanjuti &amp; update status beserta foto bukti selesai.`;
    await sendToGroupTopic('wo', msg);
    await appendAuditLog(user.id, 'send_wo_queue_alert', 'work_orders', 'QUEUE_ALERT', { active_count: active.length });
    return { success: true, count: active.length };
  },

  async importHistoricalWoBatchServer(token, rows) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    const db = getDb();
    let importedCount = 0;

    const parseYmd = (rawD) => {
      if (!rawD) return wibNowLabel('ymd-full');
      if (typeof rawD === 'number' && rawD > 20000) {
        // Excel serial date
        const d = new Date(Math.round((rawD - 25569) * 86400 * 1000));
        if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
      }
      const s = String(rawD).trim();
      const isoM = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      if (isoM) return `${isoM[1]}-${isoM[2].padStart(2, '0')}-${isoM[3].padStart(2, '0')}`;
      const idM = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
      if (idM) return `${idM[3]}-${idM[2].padStart(2, '0')}-${idM[1].padStart(2, '0')}`;
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
      return wibNowLabel('ymd-full');
    };

    for (let i = 0; i < (rows || []).length; i++) {
      const r = rows[i] || {};
      const title = String(r.title || '').trim();
      if (!title) continue;
      const ymd = parseYmd(r.date);
      const yymmdd = ymd.replace(/-/g, '').slice(2, 8);
      const catRaw = String(r.category || 'SRP').toUpperCase();
      const isTgs = catRaw.includes('TGS') || catRaw.includes('OPERASIONAL') || catRaw.includes('TUGAS');
      const prefix = isTgs ? 'TGS' : 'SRP';
      const seqStr = String(i + 1).padStart(3, '0') + uuid().slice(0, 2).toUpperCase();
      const autoCode = `${prefix}-${yymmdd}-${seqStr}`;
      const srcId = uuid();
      const woId = uuid();
      const createdIso = `${ymd}T08:00:00.000Z`;
      const building = String(r.building || 'GEDUNG SEKOLAH PUTRA').trim().toUpperCase();
      const room = String(r.room || '-').trim();
      const reporter = String(r.reporter || 'Rekap Historis').trim();
      const worker = String(r.assigned_to || autoAssignWorkerByBuilding(building)).trim();
      const stRaw = String(r.status || 'Selesai').trim();
      const statusNorm = /tolak/i.test(stRaw) ? 'Ditolak' : (/kerja|proses|sparepart/i.test(stRaw) ? 'Dikerjakan/Menunggu Sparepart' : (/terima|antre/i.test(stRaw) ? 'Diterima' : 'Selesai'));

      if (isTgs) {
        await insertRow('operational_tasks', {
          id: srcId, task_code: autoCode, requester_name: reporter, service_category: 'Operasional',
          building, room, task_type: 'Operasional', task_title: title, description: r.notes || title,
          schedule_date: ymd, photos_json: '[]', status: statusNorm, work_order_id: woId, reporter_chat_id: '', created_at: createdIso
        });
      } else {
        await insertRow('damage_reports', {
          id: srcId, tracking_code: autoCode, reporter_name: reporter, building, room,
          report_title: title, description: r.notes || title, status: statusNorm, photos_json: '[]', reporter_chat_id: '', created_at: createdIso
        });
      }
      await insertRow('work_orders', {
        id: woId, report_id: srcId, title: `[${prefix}] ${title}`, assigned_to: worker,
        instructions: r.notes || title, status: statusNorm, completion_photo_url: '',
        created_by: reporter, created_at: createdIso, completed_at: statusNorm === 'Selesai' ? createdIso : '', wo_category: prefix
      });
      importedCount++;
    }
    await appendAuditLog(user.id, 'import_historical_wo', 'work_orders', 'BATCH_IMPORT', { importedCount });
    return { success: true, importedCount };
  },

  async updateDamageReportStatusServer(token, reportId, newStatus, contextLabel) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const updated = await updateRowById('damage_reports', reportId, { status: newStatus });
    await appendAuditLog(user.id, 'update_damage_report_status', 'damage_reports', reportId, { title: updated.report_title, new_status: newStatus, executed_as: contextLabel || user.role });
    return { success: true };
  },

  async updateOperationalTaskStatusServer(token, taskId, newStatus, contextLabel) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const updated = await updateRowById('operational_tasks', taskId, { status: newStatus });
    await appendAuditLog(user.id, 'update_operational_task_status', 'operational_tasks', taskId, { title: updated.task_title, new_status: newStatus, executed_as: contextLabel || user.role });
    return { success: true };
  },

  async createWorkOrderServer(token, payload, contextLabel) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const id = uuid();
    await insertRow('work_orders', { id, report_id: String(payload.report_id || ''), title: String(payload.title || '').trim(), assigned_to: String(payload.assigned_to || ''), instructions: String(payload.instructions || '').trim(), status: 'Ditugaskan', completion_photo_url: '', created_by: user.id, created_at: new Date().toISOString(), completed_at: '', wo_category: payload.wo_category || 'SRP' });
    if (payload.report_id) { try { await updateRowById('damage_reports', payload.report_id, { status: 'Ditugaskan' }); } catch (e) {} }
    await appendAuditLog(user.id, 'create_work_order', 'work_orders', id, { title: payload.title, executed_as: contextLabel || user.role });
    return { success: true };
  },

  async assignWorkOrderServer(token, woId, assignedTo, contextLabel) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    const updated = await updateRowById('work_orders', woId, { assigned_to: String(assignedTo || '').trim() });
    await appendAuditLog(user.id, 'assign_work_order', 'work_orders', woId, { title: updated.title, assigned_to: updated.assigned_to, executed_as: contextLabel || user.role });
    return { success: true };
  },

  async updateWorkOrderStatusServer(token, woId, newStatus, reportId, photoObj, contextLabel, originUrl) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const patch = { status: newStatus };
    if (newStatus === 'Selesai') {
      patch.completed_at = new Date().toISOString();
      if (photoObj?.base64) {
        const url = await saveMediaFile(photoObj, 'WO_SELESAI');
        if (url) patch.completion_photo_url = `${originUrl}${url}`;
      }
    }
    const updated = await updateRowById('work_orders', woId, patch);
    if (reportId) {
      try { await updateRowById(updated.wo_category === 'TGS' ? 'operational_tasks' : 'damage_reports', reportId, { status: newStatus }); } catch (e) {}
    }
    await appendAuditLog(user.id, 'update_work_order_status', 'work_orders', woId, { title: updated.title, new_status: newStatus, executed_as: contextLabel || user.role });
    const woMsg = `🔄 <b>UPDATE WORK ORDER</b>\nJudul: ${escapeHtml(updated.title)}\nStatus Baru: <b>${escapeHtml(newStatus)}</b>\nOleh: ${escapeHtml(user.full_name)}`;
    if (newStatus === 'Selesai' && photoObj?.base64) {
      await sendMediaFileToGroupTopic('wo', photoObj, woMsg);
    } else {
      await sendToGroupTopic('wo', woMsg);
    }
    return { success: true };
  },

  async escalateWoToYayasanServer(token, woId, reasonNote) {
    const user = await requireAuth(token);
    if (isWks(user)) throw new Error('WKS HUMSAR bersifat read-only.');
    const wos = await readTable('work_orders');
    const wo = wos.find((w) => String(w.id) === String(woId));
    if (!wo) throw new Error('Work Order tidak ditemukan.');
    const reason = String(reasonNote || '').trim() || 'Memerlukan penanganan teknis lanjutan Tim Sarpras Yayasan.';
    await updateRowById('work_orders', woId, { status: 'Lanjutan Yayasan' });
    await insertRow('work_order_notes', { id: uuid(), work_order_id: woId, note: `[ESKALASI YAYASAN] ${reason}`, created_by: user.full_name, created_at: new Date().toISOString() });
    await sendToGroupTopic('wo', `🏛️ <b>WO LANJUTAN KE YAYASAN</b>\n• <b>Pekerjaan:</b> ${escapeHtml(wo.title)}\n• <b>Keterangan:</b> ${escapeHtml(reason)}\n• <b>Diajukan oleh:</b> ${escapeHtml(user.full_name)}`);
    return { success: true };
  },

  async addWorkOrderNoteServer(token, woId, noteText, contextLabel) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    await insertRow('work_order_notes', { id: uuid(), work_order_id: woId, note: String(noteText || '').trim(), created_by: user.id, created_at: new Date().toISOString() });
    return { success: true };
  },

  async getMonthlyWoRecapServer(token, ymStr) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isWks(user)) throw new Error('Akses ditolak.');
    const activeYearStr = String(wibNowLabel('ymd-full')).slice(0, 4);
    const rawYm = String(ymStr || 'ALL').trim();
    const isAll = !rawYm || rawYm.toUpperCase() === 'ALL';
    const targetYm = isAll ? activeYearStr : rawYm.slice(0, 7);
    const [reps, tasks, wos] = await Promise.all([readTable('damage_reports'), readTable('operational_tasks'), readTable('work_orders')]);
    const srcMap = {};
    reps.forEach((r) => { srcMap[String(r.id)] = { code: r.tracking_code, reporter: r.reporter_name, location: `${r.building} — ${r.room}` }; });
    tasks.forEach((t) => { srcMap[String(t.id)] = { code: t.task_code, reporter: t.requester_name, location: `${t.building} — ${t.room}` }; });
    const filtered = wos.filter((w) => {
      const ca = String(w.created_at || '');
      if (isAll) return !ca || ca.slice(0, 4) === activeYearStr;
      return ca.slice(0, 7) === targetYm;
    }).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    let selesai = 0, pakYudi = 0, pakBimo = 0;
    const rows = filtered.map((w) => {
      const st = String(w.status || '');
      if (['selesai', 'ditutup'].includes(st.toLowerCase())) selesai++;
      const pic = String(w.assigned_to || '');
      if (pic.toUpperCase().includes('YUDI')) pakYudi++;
      if (pic.toUpperCase().includes('BIMO')) pakBimo++;
      const src = srcMap[String(w.report_id)] || {};
      return { date: String(w.created_at || '').slice(0, 10), ticketCode: src.code || '-', category: w.wo_category || 'WO', title: w.title, reporter: src.reporter || w.created_by || '-', location: src.location || '-', assignedTo: pic || '-', status: st };
    });
    return { summary: { total: rows.length, selesai, pakYudi, pakBimo }, rows, mode: isAll ? 'ALL' : targetYm };
  },

  async updateBorrowingStatusServer(token, borrowingId, nextStatus, contextLabel, originUrl) {
    const user = await requireAuth(token);
    const patch = { status: nextStatus };
    if (nextStatus === 'Disetujui' || nextStatus === 'Ditolak') {
      if (!isWks(user) && user.role !== 'master_developer') throw new Error('Hanya WKS Humsar yang dapat menyetujui.');
      patch.approved_by = user.full_name;
      patch.approved_at = new Date().toISOString();
    }
    const updated = await updateRowById('borrowings', borrowingId, patch);
    if (nextStatus === 'Menunggu Persetujuan WKS') {
      await notifyWksPjmTelegram(updated, originUrl);
    } else if (nextStatus === 'Disetujui' || nextStatus === 'Ditolak') {
      try {
        const topicKey = (updated && updated.booking_type === 'ruangan') ? 'peminjaman_ruangan' : 'peminjaman_barang';
        const statusIcon = nextStatus === 'Disetujui' ? '✅' : '❌';
        const statusMsg = `${statusIcon} <b>STATUS PEMINJAMAN: ${escapeHtml(nextStatus.toUpperCase())}</b>\n` +
          `Kode: <code>${escapeHtml((updated && updated.pjm_code) || borrowingId)}</code>\n` +
          `Gedung: ${escapeHtml((updated && updated.building) || '-')}\n` +
          `Tanggal: ${escapeHtml((updated && updated.borrowing_date) || '-')} (${escapeHtml((updated && updated.start_time) || '-')}–${escapeHtml((updated && updated.end_time) || '-')})\n` +
          `Pemohon: <b>${escapeHtml((updated && updated.borrower_name) || '-')}</b>\n` +
          `Keperluan: ${escapeHtml((updated && updated.purpose) || '-')}\n` +
          `Diproses oleh: <b>${escapeHtml(user.full_name || user.role)}</b> (${escapeHtml(wibNowLabel('display'))})`;
        await sendToGroupTopic(topicKey, statusMsg);
      } catch (tgErr) {
        console.error('TG borrowing status notify error:', tgErr);
      }
    }
    await appendAuditLog(user.id, 'update_borrowing_status', 'borrowings', borrowingId, { new_status: nextStatus, executed_as: contextLabel || user.role });
    return { success: true };
  },

  async saveItemServer(token, editId, payload) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isSarprasField(user)) throw new Error('Akses ditolak.');
    const now = new Date().toISOString();
    if (editId) await updateRowById('items', editId, payload);
    else await insertRow('items', { id: uuid(), ...payload, created_at: now });

    const rName = String(payload.room_id || '').trim().replace(/\s+/g, ' ');
    const rBld = String(payload.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase();
    if (rName) {
      const existingRooms = await readTable('rooms');
      const found = existingRooms.find((rm) =>
        String(rm.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase() === rBld &&
        String(rm.name || '').trim().replace(/\s+/g, ' ').toUpperCase() === rName.toUpperCase()
      );
      if (!found) {
        await insertRow('rooms', {
          id: uuid(),
          name: rName,
          building: rBld,
          floor: '',
          capacity: 0,
          pic_room: String(payload.pic_name || '').trim(),
          pic_photo_url: '',
          description: '',
          created_at: now
        });
      }
    }
    return { success: true };
  },

  async importItemsBatchServer(token, itemsArray) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isSarprasField(user)) throw new Error('Akses ditolak.');
    const db = getDb();
    const existingItems = await readTable('items');
    const seenKeys = new Set(existingItems.map((e) => `${String(e.code || '').trim().toUpperCase()}||${String(e.building || '').trim().toUpperCase()}||${String(e.room_id || '').trim().toUpperCase()}||${String(e.name || '').trim().toUpperCase()}`));
    const now = new Date().toISOString();
    const itemCols = TABLE_COLUMNS.items;
    const txCols = TABLE_COLUMNS.stock_transactions;
    const itemPh = itemCols.map(() => '?').join(', ');
    const txPh = txCols.map(() => '?').join(', ');
    const stmts = [];
    let count = 0;
    for (const it of (itemsArray || [])) {
      const dedupKey = `${String(it.code || '').trim().toUpperCase()}||${String(it.building || '').trim().toUpperCase()}||${String(it.room_id || '').trim().toUpperCase()}||${String(it.name || '').trim().toUpperCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      const itemId = uuid();
      const qtyNum = Number(it.quantity || 0);
      const itemRow = { id: itemId, code: it.code || `INV-${Date.now().toString().slice(-6)}`, name: it.name || '-', category_id: it.category_id || '', room_id: it.room_id || '', building: it.building || '', brand: it.brand || '', model_type: it.model_type || '', serial_number: it.serial_number || '', specification: it.specification || '', quantity: qtyNum, unit: it.unit || 'Unit', condition: it.condition || 'Baik', minimum_stock: Number(it.minimum_stock || 0), purchase_price: Number(it.purchase_price || 0), purchase_date: it.purchase_date || '', funding_source: it.funding_source || '', supplier: it.supplier || '', warranty_until: '', pic_name: it.pic_name || '', asset_tag: it.asset_tag || '', description: it.description || '', created_at: now };
      stmts.push({
        sql: `INSERT INTO items (${itemCols.join(', ')}) VALUES (${itemPh})`,
        args: itemCols.map((c) => itemRow[c] ?? '')
      });
      if (it.create_initial_fifo_batch && qtyNum > 0) {
        const txRow = { id: uuid(), item_id: itemId, module_type: it.module_type || 'chemical', transaction_type: 'in', batch_code: it.batch_code || 'BATCH-AWAL', expired_date: it.expired_date || '', quantity: qtyNum, remaining_batch_qty: qtyNum, approval_status: 'Disetujui / Selesai', notes: 'Stok awal Import', created_by: user.id, created_at: now };
        stmts.push({
          sql: `INSERT INTO stock_transactions (${txCols.join(', ')}) VALUES (${txPh})`,
          args: txCols.map((c) => txRow[c] ?? '')
        });
      }
      count++;
    }
    // Auto-sync unique rooms from imported items into rooms table (zero duplicates)
    const existingRooms = await readTable('rooms');
    const seenRoomKeys = new Set(
      existingRooms.map((rm) => `${String(rm.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase()}||${String(rm.name || '').trim().replace(/\s+/g, ' ').toUpperCase()}`)
    );
    const roomCols = TABLE_COLUMNS.rooms;
    const roomPh = roomCols.map(() => '?').join(', ');
    for (const it of (itemsArray || [])) {
      const rName = String(it.room_id || '').trim().replace(/\s+/g, ' ');
      if (!rName) continue;
      const rBld = String(it.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase();
      const rKey = `${rBld}||${rName.toUpperCase()}`;
      if (seenRoomKeys.has(rKey)) continue;
      seenRoomKeys.add(rKey);
      const rRow = {
        id: uuid(),
        name: rName,
        building: rBld,
        floor: '',
        capacity: 0,
        pic_room: String(it.pic_name || '').trim(),
        pic_photo_url: '',
        description: '',
        created_at: now
      };
      stmts.push({
        sql: `INSERT INTO rooms (${roomCols.join(', ')}) VALUES (${roomPh})`,
        args: roomCols.map((c) => rRow[c] ?? '')
      });
    }

    for (let i = 0; i < stmts.length; i += 100) {
      await db.batch(stmts.slice(i, i + 100), 'write');
    }
    return { success: true, importedCount: count };
  },

  async clearAllItemsServer(token, moduleMode) {
    const user = await requireAuth(token);
    if (!['admin', 'master_developer'].includes(user.role)) throw new Error('Akses ditolak.');
    const db = getDb();
    if (!moduleMode) {
      await db.execute('DELETE FROM items');
      return { success: true };
    }
    const [catsArr, items] = await Promise.all([readTable('categories'), readTable('items')]);
    const cats = {}; catsArr.forEach((c) => { cats[c.id] = String(c.name || '').toLowerCase(); });
    const toDelete = [];
    for (const it of items) {
      const tag = String(it.model_type || '').toUpperCase();
      const cname = cats[it.category_id] || '';
      const isChem = tag === 'BHP_CHEMICAL' || cname.includes('chemical') || cname.includes('bhp') || cname.includes('kebersihan');
      const isSpare = tag === 'FIFO_SPAREPART' || cname.includes('sparepart') || cname.includes('teknis');
      if ((moduleMode === 'chemical' && isChem) || (moduleMode === 'sparepart' && isSpare) || (moduleMode === 'inventaris' && !isChem && !isSpare)) {
        toDelete.push(String(it.id));
      }
    }
    for (let i = 0; i < toDelete.length; i += 100) {
      const chunk = toDelete.slice(i, i + 100);
      await db.batch(chunk.map((id) => ({ sql: 'DELETE FROM items WHERE id = ?', args: [id] })), 'write');
    }
    return { success: true, removedCount: toDelete.length };
  },

  async deduplicateItemsServer(token, moduleMode) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    const db = getDb();
    const [catsArr, items] = await Promise.all([readTable('categories'), readTable('items')]);
    const cats = {}; catsArr.forEach((c) => { cats[c.id] = String(c.name || '').toLowerCase(); });
    const seen = new Set();
    const toDelete = [];
    for (const it of items) {
      if (moduleMode) {
        const tag = String(it.model_type || '').toUpperCase();
        const cname = cats[it.category_id] || '';
        const isChem = tag === 'BHP_CHEMICAL' || cname.includes('chemical') || cname.includes('bhp') || cname.includes('kebersihan');
        const isSpare = tag === 'FIFO_SPAREPART' || cname.includes('sparepart') || cname.includes('teknis');
        const matches = (moduleMode === 'chemical' && isChem) || (moduleMode === 'sparepart' && isSpare) || (moduleMode === 'inventaris' && !isChem && !isSpare);
        if (!matches) continue;
      }
      const k = `${String(it.code || '').trim().toUpperCase()}||${String(it.building || '').trim().toUpperCase()}||${String(it.room_id || '').trim().toUpperCase()}||${String(it.name || '').trim().toUpperCase()}`;
      if (seen.has(k)) {
        toDelete.push(String(it.id));
      } else {
        seen.add(k);
      }
    }
    for (let i = 0; i < toDelete.length; i += 100) {
      const chunk = toDelete.slice(i, i + 100);
      await db.batch(chunk.map((id) => ({ sql: 'DELETE FROM items WHERE id = ?', args: [id] })), 'write');
    }
    return { success: true, removedCount: toDelete.length };
  },

  async deleteItemServer(token, itemId) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    await deleteRowById('items', itemId);
    return { success: true };
  },

  async resetModuleStockToZeroServer(token, moduleMode) {
    const user = await requireAuth(token);
    if (!['admin', 'master_developer'].includes(user.role)) throw new Error('Akses ditolak.');
    const [catsArr, items] = await Promise.all([readTable('categories'), readTable('items')]);
    const cats = {}; catsArr.forEach((c) => { cats[c.id] = String(c.name || '').toLowerCase(); });
    let affected = 0;
    for (const it of items) {
      const tag = String(it.model_type || '').toUpperCase();
      const cname = cats[it.category_id] || '';
      const isChem = tag === 'BHP_CHEMICAL' || cname.includes('chemical') || cname.includes('bhp') || cname.includes('kebersihan');
      const isSpare = tag === 'FIFO_SPAREPART' || cname.includes('sparepart') || cname.includes('teknis');
      if ((moduleMode === 'chemical' && isChem) || (moduleMode === 'sparepart' && isSpare) || (moduleMode === 'inventaris' && !isChem && !isSpare)) {
        await updateRowById('items', it.id, { quantity: 0 });
        affected++;
      }
    }
    return { success: true, affected };
  },

  async generateAutoProcurementServer(token, moduleMode, sendTelegram) {
    const user = await requireAuth(token);
    if (!['admin', 'master_developer'].includes(user.role)) throw new Error('Akses ditolak.');
    const [catsArr, items] = await Promise.all([readTable('categories'), readTable('items')]);
    const cats = {}; catsArr.forEach((c) => { cats[c.id] = String(c.name || '').toLowerCase(); });
    const lowList = [];
    for (const it of items) {
      const tag = String(it.model_type || '').toUpperCase();
      const cname = cats[it.category_id] || '';
      const isChem = tag === 'BHP_CHEMICAL' || cname.includes('chemical') || cname.includes('bhp') || cname.includes('kebersihan');
      const isSpare = tag === 'FIFO_SPAREPART' || cname.includes('sparepart') || cname.includes('teknis');
      if ((moduleMode === 'chemical' && isChem) || (moduleMode === 'sparepart' && isSpare)) {
        const q = Number(it.quantity || 0), min = Number(it.minimum_stock || 0);
        if (q <= min) lowList.push({ code: it.code, name: it.name, unit: it.unit, currentQty: q, minStock: min, neededQty: Math.max(1, (min * 2) - q) });
      }
    }
    if (sendTelegram && lowList.length) {
      const lines = lowList.slice(0, 15).map((x, i) => `${i + 1}. ${escapeHtml(x.name)} (Sisa ${x.currentQty}, Ajuan +${x.neededQty} ${escapeHtml(x.unit)})`).join('\n');
      await sendToGroupTopic('wo', `🛒 <b>AJUAN PENGADAAN OTOMATIS (${moduleMode.toUpperCase()})</b>\n${lines}`);
    }
    return { success: true, items: lowList };
  },

  async importRoomsBatchServer(token, roomsArray) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    const db = getDb();
    const existing = await readTable('rooms');
    const existingByKey = new Map();
    for (const r of existing) {
      const k = `${String(r.building || '').trim().toUpperCase()}||${String(r.name || '').trim().toUpperCase()}`;
      if (!existingByKey.has(k)) existingByKey.set(k, r);
    }
    const roomCols = TABLE_COLUMNS.rooms;
    const roomPh = roomCols.map(() => '?').join(', ');
    const stmts = [];
    let count = 0;
    let updatedPic = 0;
    const now = new Date().toISOString();
    for (const rm of (roomsArray || [])) {
      if (!rm.building || !rm.name) continue;
      const bldClean = String(rm.building || '').trim().replace(/\s+/g, ' ').toUpperCase();
      const nmClean = String(rm.name || '').trim().replace(/\s+/g, ' ');
      const picClean = String(rm.pic_room || '').trim();
      const key = `${bldClean}||${nmClean.toUpperCase()}`;
      if (existingByKey.has(key)) {
        const ex = existingByKey.get(key);
        if (picClean && String(ex.pic_room || '').trim() !== picClean) {
          stmts.push({
            sql: 'UPDATE rooms SET pic_room = ? WHERE id = ?',
            args: [picClean, ex.id]
          });
          ex.pic_room = picClean;
          updatedPic++;
        }
        continue;
      }
      existingByKey.set(key, { id: uuid(), building: bldClean, name: nmClean, pic_room: picClean });
      const row = { id: uuid(), name: nmClean, building: bldClean, floor: String(rm.floor || '').trim(), capacity: Number(rm.capacity || 0), pic_room: picClean, description: '', created_at: now };
      stmts.push({
        sql: `INSERT INTO rooms (${roomCols.join(', ')}) VALUES (${roomPh})`,
        args: roomCols.map((c) => row[c] ?? '')
      });
      count++;
    }
    for (let i = 0; i < stmts.length; i += 100) {
      await db.batch(stmts.slice(i, i + 100), 'write');
    }
    return { success: true, count, updatedPic };
  },

  async batchAssignRoomPicServer(token, assignments, maxPerPerson = 4) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const cap = Math.max(1, Math.min(10, Number(maxPerPerson || 4)));
    const list = Array.isArray(assignments) ? assignments : [];
    const counts = new Map();
    for (const a of list) {
      const pic = String(a?.pic_room || '').trim();
      if (!pic) continue;
      const k = pic.toLowerCase();
      const next = (counts.get(k) || 0) + 1;
      counts.set(k, next);
      if (next > cap) {
        throw new Error(`Batas maksimal ${cap} ruangan/kamar per musyrif/wali terlampaui untuk "${pic}" (terpilih ${next} ruangan).`);
      }
    }

    const db = getDb();
    const rooms = await readTable('rooms');
    const byId = new Map(rooms.map((r) => [String(r.id), r]));
    const byKey = new Map(rooms.map((r) => [`${String(r.building || '').trim().toUpperCase()}||${String(r.name || '').trim().toUpperCase()}`, r]));
    const stmts = [];
    const now = new Date().toISOString();

    for (const a of list) {
      const pic = String(a?.pic_room || '').trim();
      const bld = String(a?.building || '').trim().replace(/\s+/g, ' ').toUpperCase();
      const nm = String(a?.name || '').trim().replace(/\s+/g, ' ');
      const target = (a?.id && byId.get(String(a.id))) || (bld && nm ? byKey.get(`${bld}||${nm.toUpperCase()}`) : null);
      if (target) {
        stmts.push({
          sql: 'UPDATE rooms SET pic_room = ? WHERE id = ?',
          args: [pic, target.id]
        });
      } else if (bld && nm) {
        const newId = uuid();
        stmts.push({
          sql: `INSERT INTO rooms (id, name, building, floor, capacity, pic_room, pic_photo_url, description, created_at) VALUES (?, ?, ?, ?, 0, ?, '', '', ?)`,
          args: [newId, nm, bld, String(a?.floor || '').trim(), pic, now]
        });
      }
    }

    for (let i = 0; i < stmts.length; i += 100) {
      await db.batch(stmts.slice(i, i + 100), 'write');
    }
    return { success: true, updated: stmts.length, maxPerPerson: cap };
  },

  async deleteRoomServer(token, roomId) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    await deleteRowById('rooms', roomId);
    return { success: true };
  },

  async createDirRoomServer(token, payload) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const building = String(payload.building || '').trim().replace(/\s+/g, ' ').toUpperCase();
    const name = String(payload.name || '').trim().replace(/\s+/g, ' ');
    const floor = String(payload.floor || '').trim();
    const picRoom = String(payload.pic_room || '').trim();
    if (!building || !name) throw new Error('Gedung / Area dan Nama Ruangan wajib diisi.');

    const [rooms, items] = await Promise.all([readTable('rooms'), readTable('items')]);
    const unified = buildUnifiedDirRooms(rooms, items);
    const exists = unified.find((r) => r.building === building && r.name.toUpperCase() === name.toUpperCase());
    if (exists) {
      throw new Error(`Ruangan "${name}" di ${building} sudah ada di Databank DIR & Inventaris (tidak boleh ganda).`);
    }

    const row = {
      id: uuid(),
      name,
      building,
      floor,
      capacity: 0,
      pic_room: picRoom,
      pic_photo_url: '',
      description: '',
      created_at: new Date().toISOString()
    };
    await insertRow('rooms', row);
    await appendAuditLog(user.id, 'create_dir_room', 'rooms', row.id, { building, name, floor });
    return { success: true, room: row };
  },

  async renameDirRoomServer(token, payload) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const oldBuilding = String(payload.old_building || '').trim().replace(/\s+/g, ' ').toUpperCase();
    const oldName = String(payload.old_name || '').trim().replace(/\s+/g, ' ');
    const newBuilding = String(payload.new_building || oldBuilding).trim().replace(/\s+/g, ' ').toUpperCase();
    const newName = String(payload.new_name || '').trim().replace(/\s+/g, ' ');
    const newFloor = String(payload.new_floor ?? '').trim();
    if (!oldName || !newName || !newBuilding) throw new Error('Nama ruangan lama, nama baru, dan gedung wajib diisi.');

    const db = getDb();
    const [rooms, items] = await Promise.all([readTable('rooms'), readTable('items')]);

    const isSameKey = oldBuilding === newBuilding && oldName.toUpperCase() === newName.toUpperCase();
    if (!isSameKey) {
      const unified = buildUnifiedDirRooms(rooms, items);
      const conflict = unified.find((r) => r.building === newBuilding && r.name.toUpperCase() === newName.toUpperCase());
      if (conflict) {
        throw new Error(`Nama ruangan "${newName}" di ${newBuilding} sudah terdaftar. Gunakan nama lain agar tidak ganda.`);
      }
    }

    const matchingRooms = rooms.filter((r) =>
      (payload.room_id && String(r.id) === String(payload.room_id)) ||
      (String(r.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase() === oldBuilding &&
       String(r.name || '').trim().replace(/\s+/g, ' ').toUpperCase() === oldName.toUpperCase())
    );

    let savedId = '';
    if (matchingRooms.length > 0) {
      const primary = matchingRooms[0];
      savedId = String(primary.id);
      await updateRowById('rooms', primary.id, {
        name: newName,
        building: newBuilding,
        floor: newFloor
      });
      for (let i = 1; i < matchingRooms.length; i++) {
        await deleteRowById('rooms', matchingRooms[i].id);
      }
    } else {
      savedId = uuid();
      await insertRow('rooms', {
        id: savedId,
        name: newName,
        building: newBuilding,
        floor: newFloor,
        capacity: 0,
        pic_room: '',
        pic_photo_url: '',
        description: '',
        created_at: new Date().toISOString()
      });
    }

    let updatedItemsCount = 0;
    for (const it of items) {
      const itBld = String(it.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase();
      const itRm = String(it.room_id || '').trim().replace(/\s+/g, ' ').toUpperCase();
      if (itRm === oldName.toUpperCase() && (!oldBuilding || oldBuilding === 'UMUM' || itBld === oldBuilding)) {
        await updateRowById('items', it.id, { room_id: newName, building: newBuilding });
        updatedItemsCount++;
      }
    }

    try {
      await db.execute({
        sql: `UPDATE sejati_room_checklists SET room_name = ?, building = ? WHERE UPPER(TRIM(room_name)) = ? AND UPPER(TRIM(building)) = ?`,
        args: [newName, newBuilding, oldName.toUpperCase(), oldBuilding]
      });
    } catch (e) {}

    await appendAuditLog(user.id, 'rename_dir_room', 'rooms', savedId, {
      from: `${oldBuilding} - ${oldName}`,
      to: `${newBuilding} - ${newName}`,
      updated_items: updatedItemsCount
    });

    return { success: true, updatedItemsCount, building: newBuilding, name: newName };
  },

  async deleteDirRoomServer(token, payload) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Hanya Admin Sarpras atau Developer yang dapat menghapus ruangan.');
    const building = String(payload.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase();
    const name = String(payload.name || '').trim().replace(/\s+/g, ' ');
    const itemAction = String(payload.item_action || 'unassign');
    if (!name) throw new Error('Nama ruangan wajib diisi.');

    const db = getDb();
    const [rooms, items] = await Promise.all([readTable('rooms'), readTable('items')]);

    for (const rm of rooms) {
      const rBld = String(rm.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase();
      const rNm = String(rm.name || '').trim().replace(/\s+/g, ' ').toUpperCase();
      if ((payload.room_id && String(rm.id) === String(payload.room_id)) || (rBld === building && rNm === name.toUpperCase())) {
        await deleteRowById('rooms', rm.id);
      }
    }

    let affectedItems = 0;
    for (const it of items) {
      const itBld = String(it.building || 'UMUM').trim().replace(/\s+/g, ' ').toUpperCase();
      const itRm = String(it.room_id || '').trim().replace(/\s+/g, ' ').toUpperCase();
      if (itRm === name.toUpperCase() && (!building || building === 'UMUM' || itBld === building)) {
        if (itemAction === 'delete_items') {
          await deleteRowById('items', it.id);
        } else {
          await updateRowById('items', it.id, { room_id: '' });
        }
        affectedItems++;
      }
    }

    try {
      await db.execute({
        sql: `DELETE FROM sejati_room_checklists WHERE UPPER(TRIM(room_name)) = ? AND UPPER(TRIM(building)) = ? AND status_ruangan = 'Belum Dicek'`,
        args: [name.toUpperCase(), building]
      });
    } catch (e) {}

    await appendAuditLog(user.id, 'delete_dir_room', 'rooms', name, { building, name, itemAction, affectedItems });
    return { success: true, affectedItems };
  },

  async deduplicateRoomsServer(token) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    const db = getDb();
    const [rooms, items] = await Promise.all([readTable('rooms'), readTable('items')]);
    const normStr = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');

    const seen = new Map();
    const toDelete = [];
    let updatedCount = 0;

    for (const rm of rooms) {
      const bld = normStr(rm.building || 'UMUM').toUpperCase();
      const nm = normStr(rm.name);
      if (!nm) {
        toDelete.push(String(rm.id));
        continue;
      }
      const key = `${bld}||${nm.toUpperCase()}`;
      if (!seen.has(key)) {
        seen.set(key, { ...rm, building: bld, name: nm });
        if (rm.building !== bld || rm.name !== nm) {
          await updateRowById('rooms', rm.id, { building: bld, name: nm });
          updatedCount++;
        }
      } else {
        const keep = seen.get(key);
        const patch = {};
        if (!keep.pic_room && rm.pic_room) { patch.pic_room = normStr(rm.pic_room); keep.pic_room = patch.pic_room; }
        if (!keep.pic_photo_url && rm.pic_photo_url) { patch.pic_photo_url = String(rm.pic_photo_url).trim(); keep.pic_photo_url = patch.pic_photo_url; }
        if (!keep.floor && rm.floor) { patch.floor = normStr(rm.floor); keep.floor = patch.floor; }
        if (Object.keys(patch).length) {
          await updateRowById('rooms', keep.id, patch);
          updatedCount++;
        }
        toDelete.push(String(rm.id));
      }
    }

    for (let i = 0; i < toDelete.length; i += 100) {
      const chunk = toDelete.slice(i, i + 100);
      await db.batch(chunk.map((id) => ({ sql: 'DELETE FROM rooms WHERE id = ?', args: [id] })), 'write');
    }

    let syncedFromItems = 0;
    const now = new Date().toISOString();
    for (const it of items) {
      const nm = normStr(it.room_id);
      if (!nm) continue;
      const bld = normStr(it.building || 'UMUM').toUpperCase();
      const key = `${bld}||${nm.toUpperCase()}`;
      if (!seen.has(key)) {
        const newRow = {
          id: uuid(),
          name: nm,
          building: bld,
          floor: '',
          capacity: 0,
          pic_room: normStr(it.pic_name || ''),
          pic_photo_url: '',
          description: '',
          created_at: now
        };
        await insertRow('rooms', newRow);
        seen.set(key, newRow);
        syncedFromItems++;
      }
    }

    return {
      success: true,
      removedDuplicates: toDelete.length,
      syncedFromItems,
      totalUniqueRooms: seen.size
    };
  },

  async saveRoomPicAndPhotoServer(token, payload, originUrl) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const roomName = String(payload.name || '').trim();
    const building = String(payload.building || 'UMUM').trim().toUpperCase();
    if (!roomName) throw new Error('Nama ruangan wajib diisi.');

    let picPhotoUrl = String(payload.pic_photo_url || '').trim();
    if (payload.photo_file?.base64) {
      const savedPath = await saveMediaFile(payload.photo_file, 'PJ_RUANGAN');
      if (savedPath) picPhotoUrl = `${originUrl}${savedPath}`;
    }
    const picRoom = String(payload.pic_room || '').trim();

    const [rooms, items] = await Promise.all([readTable('rooms'), readTable('items')]);
    const existing = rooms.find((r) =>
      (payload.room_id && String(r.id) === String(payload.room_id)) ||
      (String(r.name || '').trim().toUpperCase() === roomName.toUpperCase() &&
       String(r.building || '').trim().toUpperCase() === building)
    );

    let savedRoom = null;
    if (existing) {
      savedRoom = await updateRowById('rooms', existing.id, {
        pic_room: picRoom,
        pic_photo_url: picPhotoUrl
      });
    } else {
      savedRoom = await insertRow('rooms', {
        id: uuid(),
        name: roomName,
        building,
        floor: String(payload.floor || '').trim(),
        capacity: 0,
        pic_room: picRoom,
        pic_photo_url: picPhotoUrl,
        description: '',
        created_at: new Date().toISOString()
      });
    }

    // Sinkronkan juga pic_name pada item-item di ruangan ini jika pic_room diisi
    if (picRoom) {
      for (const it of items) {
        if (
          String(it.room_id || '').trim().toUpperCase() === roomName.toUpperCase() &&
          (!building || building === 'UMUM' || String(it.building || '').trim().toUpperCase() === building)
        ) {
          await updateRowById('items', it.id, { pic_name: picRoom });
        }
      }
    }

    await appendAuditLog(user.id, 'update_room_pic', 'rooms', savedRoom.id, {
      room: roomName,
      building,
      pic_room: picRoom,
      has_photo: Boolean(picPhotoUrl)
    });

    return {
      success: true,
      room: savedRoom,
      pic_room: picRoom,
      pic_photo_url: picPhotoUrl
    };
  },

  async submitCsMultiPickupServer(token, payload, originUrl) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const area = String(payload.area || '').trim();
    const notes = String(payload.notes || '').trim();
    const modType = String(payload.module_type || '').toLowerCase() === 'sparepart' ? 'sparepart' : 'chemical';
    const isSparepart = modType === 'sparepart';
    const reqCategory = isSparepart ? 'pickup_sparepart' : 'pickup_cs';
    const initialApprovalStatus = isSparepart ? 'Menunggu Persetujuan WKS' : 'Menunggu Persetujuan Admin';
    const reqItems = Array.isArray(payload.items) ? payload.items : [];
    if (!area || !reqItems.length) throw new Error('Area dan minimal 1 barang wajib diisi.');

    const [allItems, allTxs] = await Promise.all([readTable('items'), readTable('stock_transactions')]);
    const itemMap = {}; allItems.forEach((it) => { itemMap[String(it.id)] = it; });

    const reqCode = `AMB-${wibNowLabel('ymd')}-${uuid().slice(0, 5).toUpperCase()}`;
    const now = new Date().toISOString();
    const txIds = [], savedList = [];

    for (const r of reqItems) {
      const target = itemMap[String(r.item_id)];
      const numQty = Number(r.qty || 0);
      if (!target || numQty <= 0 || numQty > Number(target.quantity || 0)) throw new Error(`Stok ${target?.name || 'barang'} tidak mencukupi.`);
      const batches = allTxs.filter((t) => String(t.item_id) === String(target.id) && t.transaction_type === 'in' && Number(t.remaining_batch_qty || 0) > 0);
      let toDeduct = numQty;
      const deducted = [];
      for (const b of batches) {
        if (toDeduct <= 0) break;
        const avail = Number(b.remaining_batch_qty || 0);
        const take = Math.min(avail, toDeduct);
        await updateRowById('stock_transactions', b.id, { remaining_batch_qty: avail - take });
        deducted.push(`${b.batch_code || 'Batch'} (-${take})`);
        toDeduct -= take;
      }
      const txId = uuid();
      await insertRow('stock_transactions', { id: txId, item_id: target.id, module_type: modType, transaction_type: 'out', batch_code: deducted.join(', ') || reqCode, expired_date: '', quantity: numQty, remaining_batch_qty: 0, approval_status: initialApprovalStatus, notes: `[${reqCode}] [${area}] ${notes}`, created_by: user.id, created_at: now });
      target.quantity = Number(target.quantity || 0) - numQty;
      await updateRowById('items', target.id, { quantity: target.quantity });
      txIds.push(txId);
      savedList.push({ item_id: target.id, name: target.name, qty: numQty, unit: target.unit || 'Unit', price: Number(target.purchase_price || 0) });
    }

    let pdfUrl = '';
    let pdfData = null;
    if (isSparepart) {
      const uiCfgsNow = await readTable('ui_configs');
      const sigCfgRow = uiCfgsNow.find((x) => x.key === 'published_signatories_v1');
      let activeSigs = DEFAULT_SIGNATORIES;
      if (sigCfgRow?.config_json) {
        try {
          const parsedSigs = JSON.parse(sigCfgRow.config_json);
          if (Array.isArray(parsedSigs) && parsedSigs.length) activeSigs = parsedSigs;
        } catch (e) {}
      }
      pdfData = buildPickupListPdf({
        reqCode,
        moduleType: 'sparepart',
        dateStr: wibNowLabel('ymd-full'),
        requesterName: user.full_name,
        area,
        notes,
        items: savedList,
        statusLabel: initialApprovalStatus,
        signatories: Array.isArray(payload.signatories) && payload.signatories.length ? payload.signatories : activeSigs
      });
      const savedMedia = await saveMediaFile({
        name: pdfData.filename,
        type: 'application/pdf',
        base64: pdfData.base64
      }, 'PICKUP_SPR');
      if (savedMedia) pdfUrl = `${originUrl}${savedMedia}`;
    }

    await insertRow('bhp_requisitions', {
      id: uuid(),
      req_code: reqCode,
      category: reqCategory,
      month_label: wibNowLabel('datetime'),
      cash_in: 0,
      total_expense: savedList.length,
      items_json: JSON.stringify({ area, notes, items: savedList, tx_ids: txIds, pdf_url: pdfUrl }),
      status: initialApprovalStatus,
      requester_chat_id: '',
      created_by: user.full_name,
      created_at: now
    });

    const listText = savedList.map((x, i) => `${i + 1}. ${escapeHtml(x.name)} — <b>${x.qty} ${escapeHtml(x.unit)}</b>`).join('\n');
    if (isSparepart) {
      const captionHtml = `🔩 <b>PENGAJUAN PENGAMBILAN SUKU CADANG (FIFO)</b>\nKode: <code>${escapeHtml(reqCode)}</code>\nTim Lapangan: <b>${escapeHtml(user.full_name)}</b>\nArea: ${escapeHtml(area)}\n\n${listText}\n\nWajib diketahui &amp; disetujui <b>WKS HUMSAR</b> terlebih dahulu:`;
      const kbWks = [[{ text: '✅ Setujui (WKS)', callback_data: `BHP_APP:${reqCode}` }, { text: '❌ Tolak (WKS)', callback_data: `BHP_REJ:${reqCode}` }]];
      if (pdfData?.buffer) {
        await sendDocumentToGroupTopic('wo', pdfData.buffer, pdfData.filename, captionHtml, kbWks);
        try {
          const wksChats = await getTgLinkedChatsByFilter((u) => u && u.is_wks_humsar === true);
          for (const c of wksChats) {
            await sendTelegramDocument(c.chatId, pdfData.buffer, pdfData.filename, `🔔 <b>PERSETUJUAN WKS — PENGAMBILAN SUKU CADANG</b>\n\n${captionHtml}`, null, kbWks);
          }
        } catch (e) {}
      } else {
        await sendToGroupTopic('wo', captionHtml, kbWks);
      }
    } else {
      await sendToGroupTopic(
        'pengambilan_kebersihan',
        `🧹 <b>PENGAJUAN PENGAMBILAN BAHAN &amp; ALAT KEBERSIHAN</b>\nKode: <code>${escapeHtml(reqCode)}</code>\nPemohon CS: <b>${escapeHtml(user.full_name)}</b>\nArea: ${escapeHtml(area)}\n\n${listText}\n\nStok tersedia — Admin dapat langsung menyetujui:`,
        [[{ text: '✅ Setujui (Admin)', callback_data: `BHP_APP:${reqCode}` }, { text: '❌ Tolak', callback_data: `BHP_REJ:${reqCode}` }]]
      );
    }
    return { success: true, req_code: reqCode, status: initialApprovalStatus, pdf_url: pdfUrl, items: savedList, bot_username: await getTelegramBotUsername() };
  },

  async updatePickupRequestStatusServer(token, reqCode, actionCode) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isWks(user)) throw new Error('Akses ditolak.');
    const reqs = await readTable('bhp_requisitions');
    const reqRow = reqs.find((r) => String(r.req_code).toUpperCase() === String(reqCode).toUpperCase());
    if (!reqRow) throw new Error('Data pengajuan tidak ditemukan.');
    const isSparePickup = reqRow.category === 'pickup_sparepart';
    if (isSparePickup && (actionCode === 'APPROVE' || actionCode === 'REJECT') && !isWks(user) && user.role !== 'master_developer') {
      throw new Error('Pengambilan suku cadang wajib disetujui/ditolak oleh WKS HUMSAR terlebih dahulu.');
    }
    const mapSt = {
      APPROVE: isSparePickup ? 'Disetujui WKS' : 'Disetujui Admin',
      REJECT: 'Ditolak',
      READY: 'Barang Siap Diambil',
      DONE: 'Selesai Diambil'
    };
    const nextStatus = mapSt[actionCode] || reqRow.status;
    let meta = {};
    try { meta = JSON.parse(reqRow.items_json || '{}'); } catch (e) {}
    const txIds = Array.isArray(meta.tx_ids) ? meta.tx_ids : [];
    const itemsList = Array.isArray(meta.items) ? meta.items : [];
    if (actionCode === 'REJECT' && reqRow.status !== 'Ditolak') {
      const items = await readTable('items');
      for (const it of itemsList) {
        const cur = items.find((x) => String(x.id) === String(it.item_id));
        if (cur) await updateRowById('items', cur.id, { quantity: Number(cur.quantity || 0) + Number(it.qty || 0) });
      }
      for (const tid of txIds) { try { await updateRowById('stock_transactions', tid, { approval_status: 'Ditolak' }); } catch (e) {} }
    } else if (actionCode === 'APPROVE') {
      for (const tid of txIds) { try { await updateRowById('stock_transactions', tid, { approval_status: nextStatus }); } catch (e) {} }
    }
    await updateRowById('bhp_requisitions', reqRow.id, { status: nextStatus });
    return { success: true, status: nextStatus };
  },

  async submitPurchaseRequisitionPdfServer(token, payload, originUrl) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user) && !isWks(user)) throw new Error('Akses ditolak.');
    const modType = String(payload.module_type || '').toLowerCase() === 'sparepart' ? 'sparepart' : 'chemical';
    const isChem = modType === 'chemical';
    const notes = String(payload.notes || '').trim();
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const cleanItems = rawItems.map((r) => {
      const ket = String(r.ket || '').trim();
      const qty = Number(r.qty || 0);
      const harga = Number(r.harga || 0);
      const unit = String(r.unit || 'Pcs').trim() || 'Pcs';
      const linkUrl = String(r.link_url || '').trim();
      const storeName = String(r.store_name || '').trim();
      const buyMethod = String(r.buy_method || (linkUrl ? 'Online' : 'Offline')).trim() === 'Online' ? 'Online' : 'Offline';
      if (!ket || qty <= 0) return null;
      return { ket, qty, unit, harga, subtotal: qty * harga, buy_method: buyMethod, link_url: linkUrl, store_name: storeName };
    }).filter(Boolean);

    if (!cleanItems.length) throw new Error('Isi minimal 1 barang dengan jumlah > 0 untuk diajukan.');

    const prefix = isChem ? 'AJU-CHM' : 'AJU-SPR';
    const reqCode = `${prefix}-${wibNowLabel('ymd')}-${uuid().slice(0, 5).toUpperCase()}`;
    const dateStr = wibNowLabel('ymd-full');
    const now = new Date().toISOString();
    const statusLabel = 'Menunggu Persetujuan WKS';

    let activeSigs = DEFAULT_SIGNATORIES;
    if (Array.isArray(payload.signatories) && payload.signatories.length) {
      activeSigs = payload.signatories;
    } else {
      const uiCfgsNow = await readTable('ui_configs');
      const sigCfgRow = uiCfgsNow.find((x) => x.key === 'published_signatories_v1');
      if (sigCfgRow?.config_json) {
        try {
          const parsedSigs = JSON.parse(sigCfgRow.config_json);
          if (Array.isArray(parsedSigs) && parsedSigs.length) activeSigs = parsedSigs;
        } catch (e) {}
      }
    }

    const pdfData = buildPurchaseRequisitionPdf({
      reqCode,
      moduleType: modType,
      dateStr,
      requesterName: user.full_name,
      notes,
      items: cleanItems,
      statusLabel,
      signatories: activeSigs
    });

    const savedMedia = await saveMediaFile({
      name: pdfData.filename,
      type: 'application/pdf',
      base64: pdfData.base64
    }, 'AJUAN_BHP_PDF');
    const pdfUrl = savedMedia ? `${originUrl}${savedMedia}` : '';

    await insertRow('bhp_requisitions', {
      id: uuid(),
      req_code: reqCode,
      category: isChem ? 'purchase_chemical' : 'purchase_sparepart',
      month_label: wibNowLabel('datetime'),
      cash_in: 0,
      total_expense: pdfData.grandTotal,
      items_json: JSON.stringify({
        module_type: modType,
        notes,
        items: cleanItems,
        pdf_url: pdfUrl,
        pdf_filename: pdfData.filename
      }),
      status: statusLabel,
      requester_chat_id: '',
      created_by: user.full_name,
      created_at: now
    });

    const formatRp = (n) => 'Rp ' + Math.round(Number(n || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const summaryLines = cleanItems.slice(0, 12).map((x, i) => {
      const via = x.buy_method === 'Online'
        ? `🌐 Online${x.link_url ? ` (${escapeHtml(x.link_url)})` : ''}`
        : `🏪 Offline${x.store_name ? ` — Toko: <b>${escapeHtml(x.store_name)}</b>` : ''}`;
      return `${i + 1}. <b>${escapeHtml(x.ket)}</b> (${x.qty} ${escapeHtml(x.unit)} × ${formatRp(x.harga)} = <b>${formatRp(x.subtotal)}</b>)\n    ${via}`;
    }).join('\n');

    const titleBanner = isChem
      ? '🧹 <b>PENGAJUAN PENGADAAN BAHAN &amp; ALAT KEBERSIHAN</b>'
      : '🔩 <b>PENGAJUAN PENGADAAN SUKU CADANG (SPAREPART)</b>';

    const captionHtml = `${titleBanner}\nNo. Ajuan: <code>${escapeHtml(reqCode)}</code>\nPengaju: <b>${escapeHtml(user.full_name)}</b>\nTotal Anggaran: <b>${formatRp(pdfData.grandTotal)}</b>\n\n${summaryLines}\n\n📎 <i>File PDF terlampir di atas. Mohon persetujuan WKS HUMSAR:</i>`;

    const kbWks = [[
      { text: '✅ Setujui Pengajuan (WKS)', callback_data: `PUR_APP:${reqCode}` },
      { text: '❌ Tolak (WKS)', callback_data: `PUR_REJ:${reqCode}` }
    ]];

    const groupTopic = isChem ? 'pengambilan_kebersihan' : 'wo';
    await sendDocumentToGroupTopic(groupTopic, pdfData.buffer, pdfData.filename, captionHtml, kbWks);

    try {
      const wksChats = await getTgLinkedChatsByFilter((u) => u && u.is_wks_humsar === true);
      for (const c of wksChats) {
        await sendTelegramDocument(
          c.chatId,
          pdfData.buffer,
          pdfData.filename,
          `🔔 <b>PERSETUJUAN WKS HUMSAR</b>\n\n${captionHtml}`,
          null,
          kbWks
        );
      }
    } catch (e) {}

    await appendAuditLog(user.id, 'submit_purchase_requisition_pdf', 'bhp_requisitions', reqCode, {
      module_type: modType,
      total: pdfData.grandTotal,
      count: cleanItems.length
    });

    return {
      success: true,
      req_code: reqCode,
      pdf_url: pdfUrl,
      pdf_filename: pdfData.filename,
      total: pdfData.grandTotal
    };
  },

  async decidePurchaseRequisitionServer(token, reqCode, decision) {
    const user = await requireAuth(token);
    if (!isWks(user) && user.role !== 'master_developer') {
      throw new Error('Hanya WKS HUMSAR atau Master Developer yang berhak menyetujui/menolak pengajuan pengadaan ini.');
    }
    const reqs = await readTable('bhp_requisitions');
    const target = reqs.find((r) => String(r.req_code).toUpperCase() === String(reqCode).toUpperCase());
    if (!target) throw new Error('Data pengajuan tidak ditemukan.');
    const nextSt = decision === 'Disetujui' ? 'Disetujui WKS' : 'Ditolak WKS';
    let meta = {};
    try { meta = JSON.parse(target.items_json || '{}'); } catch (e) {}
    meta.approved_by = user.full_name;
    meta.approved_at = new Date().toISOString();
    await updateRowById('bhp_requisitions', target.id, {
      status: nextSt,
      items_json: JSON.stringify(meta)
    });
    const topic = target.category === 'purchase_chemical' ? 'pengambilan_kebersihan' : 'wo';
    await sendToGroupTopic(
      topic,
      `${decision === 'Disetujui' ? '✅' : '❌'} <b>UPDATE PENGAJUAN PENGADAAN (${escapeHtml(target.req_code)})</b>\nStatus: <b>${escapeHtml(nextSt)}</b> oleh <b>${escapeHtml(user.full_name)}</b>.`
    );
    return { success: true, status: nextSt };
  },

  async processFifoTransactionServer(token, payload) {
    const user = await requireAuth(token);
    if (isWks(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const items = await readTable('items');
    const target = items.find((i) => String(i.id) === String(payload.item_id));
    if (!target) throw new Error('Item tidak ditemukan.');
    const numQty = Number(payload.quantity || 0);
    if (numQty <= 0) throw new Error('Jumlah harus > 0.');
    const curQty = Number(target.quantity || 0);
    const nextQty = payload.transaction_type === 'in' ? curQty + numQty : curQty - numQty;
    if (nextQty < 0) throw new Error('Stok tidak mencukupi.');
    await insertRow('stock_transactions', { id: uuid(), item_id: target.id, module_type: payload.module_type || 'chemical', transaction_type: payload.transaction_type, batch_code: payload.batch_code || `BCH-${wibNowLabel('ymd')}`, expired_date: payload.expired_date || '', quantity: numQty, remaining_batch_qty: payload.transaction_type === 'in' ? numQty : 0, approval_status: 'Disetujui / Selesai', notes: payload.notes || '', created_by: user.id, created_at: new Date().toISOString() });
    await updateRowById('items', target.id, { quantity: nextQty });
    return { success: true };
  },

  async approveStockTransactionServer(token, txId, nextApproval) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isWks(user)) throw new Error('Akses ditolak.');
    await updateRowById('stock_transactions', txId, { approval_status: nextApproval });
    return { success: true };
  },

  async submitStockOpnameBatchServer(token, moduleType, opnameRows, autoAdjust) {
    const user = await requireAuth(token);
    if (isWks(user) || isCleaningService(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const items = await readTable('items');
    const itemMap = {}; items.forEach((it) => { itemMap[String(it.id)] = it; });
    const now = new Date().toISOString(), today = wibNowLabel('ymd-full'), opCode = `SO-${wibNowLabel('hm')}`;
    let count = 0;
    for (const r of (opnameRows || [])) {
      const it = itemMap[String(r.item_id)];
      if (!it) continue;
      const sysQty = Number(it.quantity || 0), physQty = Number(r.physical_qty);
      if (isNaN(physQty) || physQty < 0) continue;
      const diff = physQty - sysQty;
      await insertRow('stock_opname', { id: uuid(), opname_code: opCode, opname_date: today, module_type: moduleType, item_id: it.id, item_code: it.code, item_name: it.name, system_qty: sysQty, physical_qty: physQty, difference_qty: diff, notes: String(r.notes || '').trim(), adjusted: autoAdjust ? 'YA' : 'TIDAK', created_by: user.id, created_at: now });
      if (autoAdjust && diff !== 0) await updateRowById('items', it.id, { quantity: physQty });
      count++;
    }
    return { success: true, opname_code: opCode, count };
  },


  async submitAssetDisposalBatchServer(token, itemsPayload, originUrl) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user) && !isWks(user)) throw new Error('Akses ditolak.');
    await ensureAssetDisposalTable();
    const list = Array.isArray(itemsPayload) ? itemsPayload : [itemsPayload];
    if (!list.length) throw new Error('Pilih minimal 1 barang untuk diajukan afkir.');
    const items = await readTable('items');
    const batchCode = `AFK-${wibNowLabel('ymd')}-${uuid().slice(0, 5).toUpperCase()}`;
    const now = new Date().toISOString();
    const createdRows = [];

    for (let i = 0; i < list.length; i++) {
      const p = list[i] || {};
      const target = items.find((it) => String(it.id) === String(p.item_id));
      if (!target) throw new Error(`Data aset baris #${i + 1} tidak ditemukan.`);
      const qtyVal = Number(p.quantity || 0);
      if (qtyVal <= 0 || qtyVal > Number(target.quantity || 0)) {
        throw new Error(`Jumlah afkir "${target.name}" melebihi sisa stok (${target.quantity}).`);
      }
      const id = uuid();
      const itemDispCode = list.length === 1 ? batchCode : `${batchCode}-${String(i + 1).padStart(2, '0')}`;
      const dDate = String(p.disposal_date || wibNowLabel('ymd-full')).slice(0, 10);
      await getDb().execute({
        sql: `INSERT INTO asset_disposals
              (id, disposal_code, batch_code, item_id, item_code, item_name, building, room_name, quantity, unit, reason, notes, disposal_date, status, requested_by, approved_by, approved_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Menunggu Persetujuan WKS', ?, '', '', ?)`,
        args: [
          id, itemDispCode, batchCode, target.id, target.code || '', target.name || '',
          target.building || '', target.room_id || '', qtyVal, target.unit || 'Unit',
          String(p.reason || '').trim(), String(p.notes || '').trim(),
          dDate, user.full_name, now
        ]
      });
      createdRows.push({
        id,
        disposal_code: itemDispCode,
        batch_code: batchCode,
        item_name: target.name,
        item_code: target.code || '-',
        building: target.building || '-',
        room_name: target.room_id || '-',
        quantity: qtyVal,
        unit: target.unit || 'Unit',
        reason: p.reason || '-'
      });
    }

    await appendAuditLog(user.id, 'submit_asset_disposal_batch', 'asset_disposals', batchCode, { batch_code: batchCode, count: createdRows.length });

    const baseOrigin = originUrl || process.env.NEXT_PUBLIC_APP_URL || '';
    const suratUrl = baseOrigin ? `${baseOrigin}/app.html?surat_afkir=${encodeURIComponent(batchCode)}` : '';
    const summaryLines = createdRows.slice(0, 10).map((r, idx) =>
      `${idx + 1}. <b>${escapeHtml(r.item_name)}</b> (${r.quantity} ${escapeHtml(r.unit)}) — ${escapeHtml(r.room_name)}`
    ).join('\n');

    const msgHtml = `🗑️ <b>PENGAJUAN PERUCATAN / AFKIR SARANA</b>\nNo. Berita Acara: <code>${escapeHtml(batchCode)}</code>\nTotal Item: <b>${createdRows.length} jenis barang</b>\nDiajukan oleh: <b>${escapeHtml(user.full_name)}</b>\n\n<b>Rincian Barang:</b>\n${summaryLines}` +
      (suratUrl ? `\n\n📄 <a href="${escapeHtml(suratUrl)}">Buka Surat Berita Acara Afkir</a>` : '');

    const kb = [];
    if (suratUrl && suratUrl.startsWith('http')) {
      kb.push([{ text: '📄 Buka Berkas Surat Afkir', url: suratUrl }]);
    }
    kb.push([
      { text: '✅ Setujui Semua (WKS)', callback_data: `AFK_APP:${batchCode}` },
      { text: '❌ Tolak (WKS)', callback_data: `AFK_REJ:${batchCode}` }
    ]);

    await sendToGroupTopic('wo', msgHtml, kb);
    try {
      const wksChats = await getTgLinkedChatsByFilter((u) => u && u.is_wks_humsar === true);
      for (const c of wksChats) {
        await sendTelegramRaw(c.chatId, `🔔 <b>PERSETUJUAN WKS — PERUCATAN / AFKIR SARANA</b>\n\n${msgHtml}\n\nSilakan buka berkas lalu klik Setujui atau Tolak:`, null, kb);
      }
    } catch (e) {}

    return { success: true, batch_code: batchCode, items: createdRows };
  },

  async submitAssetDisposalServer(token, payload, originUrl) {
    const res = await handlers.submitAssetDisposalBatchServer(token, [payload], originUrl);
    return { success: true, disposal_code: res.batch_code };
  },

  async decideAssetDisposalServer(token, disposalOrBatchId, decision) {
    const user = await requireAuth(token);
    if (!isWks(user) && user.role !== 'master_developer') {
      throw new Error('Hanya WKS HUMSAR atau Master Developer yang berhak menyetujui/menolak perucatan sarana.');
    }
    await ensureAssetDisposalTable();
    const res = await getDb().execute({
      sql: 'SELECT * FROM asset_disposals WHERE id = ? OR batch_code = ? OR disposal_code = ?',
      args: [String(disposalOrBatchId), String(disposalOrBatchId), String(disposalOrBatchId)]
    });
    if (!res.rows.length) throw new Error('Data pengajuan afkir tidak ditemukan.');
    const pendingRows = res.rows.filter((r) => String(r.status) === 'Menunggu Persetujuan WKS');
    if (!pendingRows.length) throw new Error('Pengajuan ini sudah diproses sebelumnya.');

    const nextSt = decision === 'Disetujui' ? 'Disetujui' : 'Ditolak';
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
      await getDb().execute({
        sql: 'UPDATE asset_disposals SET status = ?, approved_by = ?, approved_at = ? WHERE id = ?',
        args: [nextSt, user.full_name, now, String(row.id)]
      });
    }

    await appendAuditLog(user.id, 'decide_asset_disposal', 'asset_disposals', String(disposalOrBatchId), { decision: nextSt, count: pendingRows.length, decided_by: user.full_name });
    return { success: true, status: nextSt, count: pendingRows.length };
  },

  async getPublicAfkirLetterServer(batchOrCode) {
    await ensureAssetDisposalTable();
    const q = String(batchOrCode || '').trim();
    if (!q) return { found: false };
    const res = await getDb().execute({
      sql: 'SELECT * FROM asset_disposals WHERE batch_code = ? OR disposal_code = ? ORDER BY disposal_code ASC',
      args: [q, q]
    });
    if (!res.rows.length) return { found: false };
    return { found: true, rows: res.rows.map((r) => ({ ...r })) };
  },

  async saveScheduledInspectionServer(token, payload) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user) && !isWks(user)) throw new Error('Akses ditolak.');
    const list = await readScheduledInspections();
    const id = payload.id || uuid();
    const entry = {
      id,
      building: String(payload.building || '').trim(),
      zone: String(payload.zone || 'Semua Ruangan').trim(),
      category: String(payload.category || '').trim(),
      frequency: String(payload.frequency || 'Bulanan').trim(),
      next_date: String(payload.next_date || wibNowLabel('ymd-full')).slice(0, 10),
      pic_name: String(payload.pic_name || autoAssignWorkerByBuilding(payload.building)).trim(),
      notes: String(payload.notes || '').trim(),
      last_checked_at: payload.last_checked_at || '',
      last_checked_by: payload.last_checked_by || '',
      created_at: payload.created_at || new Date().toISOString()
    };
    const idx = list.findIndex((x) => String(x.id) === String(id));
    if (idx >= 0) list[idx] = Object.assign({}, list[idx], entry);
    else list.unshift(entry);
    await upsertUiConfig('scheduled_inspections_v1', list, user.full_name);
    return { success: true, item: entry };
  },

  async deleteScheduledInspectionServer(token, schedId) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isSarprasField(user)) throw new Error('Akses ditolak.');
    const list = (await readScheduledInspections()).filter((x) => String(x.id) !== String(schedId));
    await upsertUiConfig('scheduled_inspections_v1', list, user.full_name);
    return { success: true };
  },

  async seedDefaultInspectionsServer(token) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const list = await readScheduledInspections();
    const today = wibNowLabel('ymd-full');
    const presets = [
      { building: 'GEDUNG SEKOLAH PUTRA', zone: 'Semua Ruang Kelas & Koridor', category: 'Kelistrikan & Pencahayaan', frequency: '2 Mingguan', notes: 'Cek lampu, stopkontak, terminal listrik, dan panel' },
      { building: 'GEDUNG SEKOLAH PUTRI', zone: 'Semua Ruang Kelas & Koridor', category: 'Kelistrikan & Pencahayaan', frequency: '2 Mingguan', notes: 'Cek lampu, stopkontak, terminal listrik, dan panel' },
      { building: 'GEDUNG ASRAMA PUTRA', zone: 'Toilet & Kamar Mandi Santri', category: 'Sanitasi & Air', frequency: '2 Mingguan', notes: 'Cek keran, kloset, shower, dan kelancaran saluran' },
      { building: 'GEDUNG ASRAMA PUTRI', zone: 'Toilet & Kamar Mandi Santri', category: 'Sanitasi & Air', frequency: '2 Mingguan', notes: 'Cek keran, kloset, shower, dan kelancaran saluran' },
      { building: 'MASJID ANNAJAH (SMA PUTRA)', zone: 'Area Wudu & Audio Masjid', category: 'Sanitasi & Air', frequency: '2 Mingguan', notes: 'Cek keran wudu, drainase, dan perangkat sound system' },
      { building: 'MASJID FATIMAH (SMA PUTRI)', zone: 'Area Wudu & Audio Masjid', category: 'Sanitasi & Air', frequency: '2 Mingguan', notes: 'Cek keran wudu, drainase, dan perangkat sound system' },
      { building: 'GEDUNG SEKOLAH PUTRA', zone: 'Seluruh Ruangan Ber-AC & Lab', category: 'Utilitas (AC / TV / Proyektor / CCTV)', frequency: 'Bulanan', notes: 'Cek suhu AC, Smart TV, proyektor, dan kamera CCTV' },
      { building: 'GEDUNG SEKOLAH PUTRI', zone: 'Seluruh Ruangan Ber-AC & Lab', category: 'Utilitas (AC / TV / Proyektor / CCTV)', frequency: 'Bulanan', notes: 'Cek suhu AC, Smart TV, proyektor, dan kamera CCTV' },
      { building: 'GEDUNG ASRAMA PUTRA', zone: 'Kamar Santri & Ruang Musyrif', category: 'Meubel & Pintu/Jendela', frequency: 'Bulanan', notes: 'Cek kunci pintu, jendela, ranjang, dan lemari santri' },
      { building: 'GEDUNG ASRAMA PUTRI', zone: 'Kamar Santri & Ruang Musyrif', category: 'Meubel & Pintu/Jendela', frequency: 'Bulanan', notes: 'Cek kunci pintu, jendela, ranjang, dan lemari santri' }
    ];
    let added = 0;
    for (const p of presets) {
      const exists = list.some((x) => x.building === p.building && x.category === p.category && x.frequency === p.frequency);
      if (!exists) {
        list.push({
          id: uuid(),
          building: p.building,
          zone: p.zone,
          category: p.category,
          frequency: p.frequency,
          next_date: today,
          pic_name: autoAssignWorkerByBuilding(p.building),
          notes: p.notes,
          last_checked_at: '',
          last_checked_by: '',
          created_at: new Date().toISOString()
        });
        added++;
      }
    }
    await upsertUiConfig('scheduled_inspections_v1', list, user.full_name);
    return { success: true, added };
  },

  async sendInspectionAlertServer(token, schedIdOrAll) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user) && !isWks(user)) throw new Error('Akses ditolak.');
    const list = await readScheduledInspections();
    const today = wibNowLabel('ymd-full');
    const targets = schedIdOrAll === 'DUE'
      ? list.filter((x) => String(x.next_date || '') <= today)
      : list.filter((x) => String(x.id) === String(schedIdOrAll));
    if (!targets.length) throw new Error(schedIdOrAll === 'DUE' ? 'Tidak ada jadwal pemeriksaan yang jatuh tempo hari ini.' : 'Jadwal tidak ditemukan.');
    for (const item of targets) {
      await sendInspectionAlertToTelegram(item);
    }
    return { success: true, sentCount: targets.length };
  },

  async completeInspectionServer(token, schedId) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    const list = await readScheduledInspections();
    const idx = list.findIndex((x) => String(x.id) === String(schedId));
    if (idx === -1) throw new Error('Jadwal tidak ditemukan.');
    const nextDate = advanceInspectionDate(list[idx].next_date || wibNowLabel('ymd-full'), list[idx].frequency);
    list[idx].last_checked_at = new Date().toISOString();
    list[idx].last_checked_by = user.full_name;
    list[idx].next_date = nextDate;
    await upsertUiConfig('scheduled_inspections_v1', list, user.full_name);
    return { success: true, next_date: nextDate };
  },

  async createMaintenanceServer(token, payload, _ctx, originUrl) {
    const user = await requireAuth(token);
    if (isWks(user) || isCleaningService(user) || !canOperateSarprasServer(user)) throw new Error('Akses ditolak.');
    let photoUrl = '';
    if (payload.photo?.base64) {
      const url = await saveMediaFile(payload.photo, 'AC_MAINT');
      if (url) photoUrl = `${originUrl}${url}`;
    }
    const st = payload.status || 'Terjadwal';
    await insertRow('maintenance', { id: uuid(), item_id: payload.item_id || '', unit_name: String(payload.unit_name || '').trim(), location_name: String(payload.location_name || '').trim(), maint_type: String(payload.maint_type || 'Preventive').trim(), report_title: String(payload.report_title || '').trim(), description: String(payload.description || '').trim(), status: st, cost: Number(payload.cost || 0), next_schedule: String(payload.next_schedule || '').trim(), photo_url: photoUrl, reported_by: user.full_name, created_at: new Date().toISOString(), completed_at: st === 'Selesai' ? new Date().toISOString() : '' });
    return { success: true, photo_url: photoUrl };
  },

  async fetchRowsFromGoogleSheetLinkServer(token, sheetUrl, tabName) {
    await requireAuth(token);
    const m = String(sheetUrl || '').match(/\/d\/([a-zA-Z0-9_-]+)/);
    const fileId = m ? m[1] : '';
    if (!fileId) throw new Error('Link Google Sheets tidak valid.');
    let csvUrl = `https://docs.google.com/spreadsheets/d/${fileId}/gviz/tq?tqx=out:csv`;
    if (tabName) csvUrl += `&sheet=${encodeURIComponent(String(tabName).trim())}`;
    const res = await fetch(csvUrl);
    if (!res.ok) throw new Error('Gagal membaca Google Sheets. Pastikan aksesnya "Siapa saja yang memiliki link dapat melihat".');
    const csvText = await res.text();
    const parseCsv = (text) => {
      const rows = [];
      let row = [], cur = '', inQ = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQ) {
          if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') inQ = false;
          else cur += ch;
        } else {
          if (ch === '"') inQ = true;
          else if (ch === ',') { row.push(cur); cur = ''; }
          else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            row.push(cur); rows.push(row); row = []; cur = '';
          } else cur += ch;
        }
      }
      if (cur.length || row.length) { row.push(cur); rows.push(row); }
      return rows;
    };
    const matrix = parseCsv(csvText);
    if (matrix.length < 2) return { spreadsheetTitle: 'Google Sheets', rows: [] };
    const headers = matrix[0].map((h) => String(h || '').trim());
    const out = [];
    for (let r = 1; r < matrix.length; r++) {
      const obj = {};
      let hasVal = false;
      for (let c = 0; c < headers.length; c++) {
        const val = matrix[r][c] ?? '';
        if (String(val).trim() !== '') hasVal = true;
        if (headers[c]) obj[headers[c]] = val;
      }
      if (hasVal) out.push(obj);
    }
    return { spreadsheetTitle: tabName || 'Google Sheets', rows: out };
  },

  async importTeachersBatchServer(token, rows) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    const existing = await readTable('teacher_contacts');
    const byName = {}; existing.forEach((e) => { byName[String(e.full_name || '').trim().toLowerCase()] = e; });
    let added = 0, updated = 0;
    for (const r of (rows || [])) {
      const name = String(r.full_name || '').trim();
      if (!name) continue;
      const tg = String(r.telegram_username || '').trim().replace(/^@+/, '');
      const prev = byName[name.toLowerCase()];
      if (prev) { await updateRowById('teacher_contacts', prev.id, { telegram_username: tg || prev.telegram_username, unit: r.unit || prev.unit }); updated++; }
      else { await insertRow('teacher_contacts', { id: uuid(), full_name: name, telegram_username: tg, telegram_chat_id: '', unit: r.unit || 'SMAIT ABSW', created_at: new Date().toISOString() }); added++; }
    }
    return { success: true, added, updated };
  },

  async deleteTeacherContactServer(token, teacherId) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    await deleteRowById('teacher_contacts', teacherId);
    return { success: true };
  },

  async saveAuditSaranaServer(token, auditPayload) {
    const user = await requireAuth(token);
    if (!canOperateSarprasServer(user) && !isWks(user)) throw new Error('Akses ditolak.');
    await upsertUiConfig('audit_sarana_data', auditPayload || {}, user.full_name);
    await appendAuditLog(user.id, 'save_audit_sarana', 'ui_configs', 'audit_sarana_data', { updated_by: user.full_name });
    return { success: true };
  },

  async saveRolePermissionsServer(token, permPayload) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Hanya Master Developer yang dapat mengatur hak akses akun.');
    await upsertUiConfig('role_permissions_v1', permPayload || {}, user.full_name);
    await appendAuditLog(user.id, 'save_role_permissions', 'ui_configs', 'role_permissions_v1', { updated_by: user.full_name });
    return { success: true };
  },

  async uploadThemeBackgroundServer(token, fileObj, originUrl) {
    const user = await requireAuth(token);
    if (!['master_developer', 'developer'].includes(user.role)) throw new Error('Akses ditolak.');
    if (!fileObj?.base64) throw new Error('File gambar tidak valid.');
    const url = await saveMediaFile(fileObj, 'THEME_BG');
    return { success: true, url: `${originUrl}${url}` };
  },

  async uploadSopPdfServer(token, fileObj, originUrl) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Akses ditolak.');
    if (!fileObj?.base64) throw new Error('File PDF tidak valid.');
    const url = await saveMediaFile(fileObj, 'SOP_PDF');
    return { success: true, url: `${originUrl}${url}` };
  },

  async savePublishedSopsServer(token, sopsArray) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Hanya Admin atau Developer yang dapat menyimpan & mempublikasikan SOP.');
    const cleanList = (Array.isArray(sopsArray) ? sopsArray : []).map((s, idx) => ({
      id: String(s.id || `sop-${Date.now()}-${idx}`),
      category: String(s.category || 'Umum').trim(),
      docNumber: String(s.docNumber || '').trim(),
      title: String(s.title || '').trim(),
      summary: String(s.summary || '').trim(),
      pdfUrl: String(s.pdfUrl || '').trim(),
      updatedAt: new Date().toISOString(),
      updatedBy: user.full_name
    })).filter((s) => s.title);
    await upsertUiConfigRow('published_sops_v1', cleanList, user.full_name);
    await appendAuditLog(user.id, 'publish_sops', 'ui_configs', 'published_sops_v1', { count: cleanList.length, published_by: user.full_name });
    return { success: true, count: cleanList.length, sops: cleanList };
  },

  async savePublishedSignatoriesServer(token, sigsArray) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user)) throw new Error('Hanya Admin atau Developer yang dapat menyimpan & mempublikasikan pengaturan penanda tangan berkas.');
    const cleanSigs = (Array.isArray(sigsArray) ? sigsArray : []).map((s, idx) => ({
      id: String(s.id || `sig-${Date.now()}-${idx}`),
      headerLabel: String(s.headerLabel || 'Mengetahui,').trim(),
      roleTitle: String(s.roleTitle || '').trim(),
      fullNameWithTitle: String(s.fullNameWithTitle || '').trim(),
      showLocationDate: Boolean(s.showLocationDate)
    }));
    if (!cleanSigs.length) throw new Error('Minimal harus ada 1 kolom penanda tangan.');
    await upsertUiConfigRow('published_signatories_v1', cleanSigs, user.full_name);
    await appendAuditLog(user.id, 'publish_signatories', 'ui_configs', 'published_signatories_v1', { count: cleanSigs.length, published_by: user.full_name });
    return { success: true, count: cleanSigs.length, signatories: cleanSigs };
  },

  async saveUiDraftServer(token, draftObj) {
    const user = await requireAuth(token);
    if (!['master_developer', 'developer'].includes(user.role)) throw new Error('Akses ditolak.');
    await upsertUiConfigRow('draft', draftObj, user.full_name);
    return { success: true };
  },

  async publishUiDesignServer(token, newDesignObj) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Akses ditolak.');
    const state = await getDesignState();
    const history = Array.isArray(state.history) ? state.history : [];
    history.unshift({ ...state.published, archivedAt: new Date().toISOString() });
    const nextPublished = { ...DEFAULT_UI_CONFIG, ...newDesignObj, publishedAt: new Date().toISOString(), publishedBy: user.full_name };
    await upsertUiConfigRow('history', history.slice(0, 15), user.full_name);
    await upsertUiConfigRow('published', nextPublished, user.full_name);
    await upsertUiConfigRow('draft', nextPublished, user.full_name);
    return { success: true };
  },

  async rollbackUiDesignServer(token, historyIndex) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Akses ditolak.');
    const state = await getDesignState();
    const targetVer = state.history?.[Number(historyIndex)];
    if (!targetVer) throw new Error('Versi tidak ditemukan.');
    await upsertUiConfigRow('published', targetVer, user.full_name);
    await upsertUiConfigRow('draft', targetVer, user.full_name);
    return { success: true };
  },

  async createUserAccountServer(token, payload) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Akses ditolak.');
    const email = String(payload.email || '').trim().toLowerCase();
    const profiles = await readTable('profiles');
    if (profiles.some((p) => String(p.email).toLowerCase() === email)) throw new Error('Username sudah terdaftar.');
    const isWksRole = payload.role_code === 'wks_humsar';
    await insertRow('profiles', { id: uuid(), email, password_hash: hashPassword(payload.password), full_name: String(payload.full_name || '').trim(), role: isWksRole ? 'sarpras' : (payload.role_code || 'sarpras'), is_wks_humsar: isWksRole ? 'true' : 'false', is_active: 'true', is_locked: 'false', session_token: '', force_logout_at: '', created_at: new Date().toISOString() });
    return { success: true };
  },

  async updateAccountCredentialsServer(token, targetId, payload) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Akses ditolak.');
    const patch = {};
    if (payload.email) patch.email = String(payload.email).trim().toLowerCase();
    if (payload.new_password) patch.password_hash = hashPassword(payload.new_password);
    await updateRowById('profiles', targetId, patch);
    return { success: true };
  },

  async deleteUserAccountServer(token, targetId) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Hanya Master Developer yang berhak menghapus akun.');
    if (String(targetId) === String(user.id)) throw new Error('Tidak dapat menghapus akun yang sedang Anda gunakan login.');
    const profiles = await readTable('profiles');
    const target = profiles.find((p) => String(p.id) === String(targetId));
    if (!target) throw new Error('Akun tidak ditemukan.');
    if (target.role === 'master_developer') {
      const masterCount = profiles.filter((p) => p.role === 'master_developer').length;
      if (masterCount <= 1) throw new Error('Minimal harus tersisa 1 akun Master Developer.');
    }
    await deleteRowById('profiles', targetId);
    await appendAuditLog(user.id, 'delete_user_account', 'profiles', targetId, {
      deleted_email: target.email,
      deleted_name: target.full_name,
      deleted_role: target.role
    });
    return { success: true };
  },

  async toggleLockUserServer(token, targetId, lockState) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Akses ditolak.');
    await updateRowById('profiles', targetId, { is_locked: lockState ? 'true' : 'false' });
    return { success: true };
  },

  async forceLogoutUserServer(token, targetId) {
    const user = await requireAuth(token);
    if (user.role !== 'master_developer') throw new Error('Akses ditolak.');
    await updateRowById('profiles', targetId, { session_token: '', force_logout_at: new Date().toISOString() });
    return { success: true };
  },

  async archiveYearDataServer(token, targetYear) {
    const user = await requireAuth(token);
    if (!['master_developer', 'admin'].includes(user.role)) throw new Error('Akses ditolak.');
    const yearStr = String(targetYear || wibNowLabel('ymd-full')).slice(0, 4);
    if (!/^\d{4}$/.test(yearStr)) throw new Error('Tahun arsip tidak valid.');
    const db = getDb();
    const matchYear = (row) => String(row?.created_at || row?.borrowing_date || '').slice(0, 4) === yearStr;

    const [reps, tasks, wos, woNotes, borrowings] = await Promise.all([
      readTable('damage_reports'), readTable('operational_tasks'), readTable('work_orders'), readTable('work_order_notes'), readTable('borrowings')
    ]);
    let k3Rows = [];
    try { k3Rows = await readTable('k3_tickets'); } catch (e) {}
    let sejatiRows = [];
    try { sejatiRows = await readTable('sejati_inspections'); } catch (e) {}

    const yReps = reps.filter(matchYear);
    const yTasks = tasks.filter(matchYear);
    const yWos = wos.filter(matchYear);
    const yBorrowings = borrowings.filter(matchYear);
    const yK3 = k3Rows.filter(matchYear);
    const ySejati = sejatiRows.filter(matchYear);
    const woIds = new Set(yWos.map((w) => String(w.id)));
    const yWoNotes = woNotes.filter((n) => woIds.has(String(n.work_order_id)) || matchYear(n));

    const byMonth = {};
    for (let m = 1; m <= 12; m++) byMonth[String(m).padStart(2, '0')] = { reports: 0, tasks: 0, woTotal: 0, woDone: 0, borrowings: 0, k3: 0 };
    const byBuilding = {};
    const byWorker = {};
    let woDone = 0;

    yReps.forEach((r) => {
      const mm = String(r.created_at || '').slice(5, 7);
      if (byMonth[mm]) byMonth[mm].reports++;
      const b = String(r.building || 'Lainnya');
      byBuilding[b] = (byBuilding[b] || 0) + 1;
    });
    yTasks.forEach((t) => {
      const mm = String(t.created_at || '').slice(5, 7);
      if (byMonth[mm]) byMonth[mm].tasks++;
      const b = String(t.building || 'Lainnya');
      byBuilding[b] = (byBuilding[b] || 0) + 1;
    });
    yWos.forEach((w) => {
      const mm = String(w.created_at || '').slice(5, 7);
      const isDone = ['selesai', 'ditutup'].includes(String(w.status || '').toLowerCase());
      if (isDone) woDone++;
      if (byMonth[mm]) {
        byMonth[mm].woTotal++;
        if (isDone) byMonth[mm].woDone++;
      }
      const p = String(w.assigned_to || 'Lainnya').trim();
      byWorker[p] = (byWorker[p] || 0) + 1;
    });
    yBorrowings.forEach((b) => {
      const mm = String(b.created_at || b.borrowing_date || '').slice(5, 7);
      if (byMonth[mm]) byMonth[mm].borrowings++;
    });
    yK3.forEach((k) => {
      const mm = String(k.created_at || '').slice(5, 7);
      if (byMonth[mm]) byMonth[mm].k3++;
    });

    const archivePayload = {
      schemaVersion: 'SIM_SARPRAS_ARCHIVE_V1',
      year: yearStr,
      archivedAt: new Date().toISOString(),
      archivedBy: user.full_name || user.email,
      telemetry: {
        totalReports: yReps.length,
        totalTasks: yTasks.length,
        totalWo: yWos.length,
        woDone,
        woPending: Math.max(0, yWos.length - woDone),
        completionPct: yWos.length ? Math.round((woDone / yWos.length) * 100) : 0,
        totalBorrowings: yBorrowings.length,
        totalK3: yK3.length,
        totalSejati: ySejati.length,
        byMonth,
        byBuilding,
        byWorker
      },
      data: {
        damage_reports: yReps,
        operational_tasks: yTasks,
        work_orders: yWos,
        work_order_notes: yWoNotes,
        borrowings: yBorrowings,
        k3_tickets: yK3,
        sejati_inspections: ySejati
      }
    };

    await upsertUiConfig(`annual_archive_${yearStr}`, archivePayload, user.full_name || 'Master');

    const delIds = async (table, list) => {
      for (const row of list) {
        if (row.id) await db.execute({ sql: `DELETE FROM ${table} WHERE id = ?`, args: [row.id] });
      }
    };
    await delIds('damage_reports', yReps);
    await delIds('operational_tasks', yTasks);
    await delIds('work_orders', yWos);
    await delIds('work_order_notes', yWoNotes);
    await delIds('borrowings', yBorrowings);
    if (yK3.length) await delIds('k3_tickets', yK3);
    if (ySejati.length) await delIds('sejati_inspections', ySejati);

    await appendAuditLog(user.id, 'archive_year_data', 'annual_archive', yearStr, { totalWo: yWos.length, totalReports: yReps.length });
    return { success: true, year: yearStr, archivePayload };
  },

  async getAnnualArchiveListServer(token) {
    const user = await requireAuth(token);
    if (!isAdminOrDev(user) && !isWks(user)) throw new Error('Akses ditolak.');
    const cfgs = await readTable('ui_configs');
    const archives = cfgs
      .filter((c) => String(c.key || '').startsWith('annual_archive_'))
      .map((c) => {
        try { return JSON.parse(c.config_json); } catch (e) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => String(b.year || '').localeCompare(String(a.year || '')));
    return { archives };
  },

  async resetAllUploadedDataServer(token, targets) {
    const user = await requireAuth(token);
    if (!['master_developer', 'admin'].includes(user.role)) throw new Error('Akses ditolak.');
    const opts = targets || {};
    const db = getDb();
    const tables = [];
    if (opts.items) tables.push('items', 'stock_transactions', 'stock_opname');
    if (opts.rooms) tables.push('rooms');
    if (opts.teachers) tables.push('teacher_contacts');
    if (opts.maintenance) tables.push('maintenance');
    if (opts.wo) tables.push('damage_reports', 'operational_tasks', 'work_orders', 'work_order_notes', 'borrowings');
    for (const t of tables) await db.execute(`DELETE FROM ${t}`);
    return { ok: true, clearedSheets: tables.length, clearedRows: 0 };
  }
};

export async function POST(req) {
  try {
    await ensureDatabaseReady();
    const originUrl = new URL(req.url).origin;
    const { fn, args = [] } = await req.json();
    if (!fn || typeof handlers[fn] !== 'function') {
      return Response.json({ error: `Fungsi tidak ditemukan: ${fn}` }, { status: 400 });
    }
    const result = await handlers[fn](...args, originUrl);
    return Response.json({ result });
  } catch (err) {
    return Response.json({ error: err?.message || String(err) }, { status: 400 });
  }
}
