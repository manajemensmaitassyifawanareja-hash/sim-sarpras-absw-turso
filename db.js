import { createClient } from '@libsql/client';
import crypto from 'crypto';

let _client = null;
let _dbReady = false;

export function getDb() {
  if (!_client) {
    const url = process.env.TURSO_DATABASE_URL;
    const authToken = process.env.TURSO_AUTH_TOKEN;
    if (!url) throw new Error('TURSO_DATABASE_URL belum diatur.');
    _client = createClient({ url, authToken });
  }
  return _client;
}

export const SIX_OFFICIAL_AREAS = [
  'GEDUNG SEKOLAH PUTRA',
  'GEDUNG SEKOLAH PUTRI',
  'GEDUNG ASRAMA PUTRA',
  'GEDUNG ASRAMA PUTRI',
  'MASJID ANNAJAH (SMA PUTRA)',
  'MASJID FATIMAH (SMA PUTRI)'
];

export const DEFAULT_LOGO_IDS = {
  yayasan: '1MhkOTAW0UThx6XQrg5jZaUr9rg4EGkn4',
  sekolah: '1SoO0jemSqQP8jLNLETHu3LsXI4X6VLfB',
  garuda: '1FcaA7RbC-heK_CsqitTbVIVGNabmtEpf'
};

export const DEFAULT_UI_CONFIG = {
  version: 'v2.0.0-turso',
  appName: 'SIM SARPRAS DIGITAL',
  unitName: 'SARPRAS ABSW',
  schoolName: 'SMAIT As-Syifa Boarding School Wanareja – Subang',
  primaryDark: '#064e3b',
  primary: '#15803d',
  background: '#f1f5f9',
  card: '#ffffff',
  border: '#e2e8f0',
  cardRadius: 14,
  btnRadius: 10,
  tableDensity: 'normal',
  logoYayasanUrl: 'https://lh3.googleusercontent.com/d/' + DEFAULT_LOGO_IDS.yayasan + '=w300',
  logoSekolahUrl: 'https://lh3.googleusercontent.com/d/' + DEFAULT_LOGO_IDS.sekolah + '=w300',
  logoGarudaUrl: 'https://lh3.googleusercontent.com/d/' + DEFAULT_LOGO_IDS.garuda + '=w300',
  publicBgMode: 'gradient',
  publicBgValue: 'linear-gradient(135deg, #f8fafc 0%, #eff6ff 100%)',
  internalBgMode: 'gradient',
  internalBgValue: 'linear-gradient(135deg, #f8fafc 0%, #f0fdf4 100%)',
  loginBgMode: 'gradient',
  loginBgValue: 'linear-gradient(135deg, #0f172a 0%, #1e293b 52%, #14532d 100%)',
  loginBgImageUrl: '',
  publicHeaderGradient: 'linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #14532d 100%)',
  customIcons: {
    m0: '📊', m1: '🛠️', m2: '📦', m3: '🧹', m4: '🔩', m5: '❄️',
    m6: '📄', m7: '⚙️', m8: '📈', m9: '📋', m10: '🧹', m11: '✈️',
    p_dash: '📊', p_wo: '📝', p_pjm: '📅', p_sejati: '🧹', p_lacak: '🔍', p_sop: '📘'
  }
};

export const TABLE_COLUMNS = {
  profiles: ['id', 'email', 'password_hash', 'full_name', 'role', 'is_wks_humsar', 'is_active', 'is_locked', 'session_token', 'force_logout_at', 'created_at'],
  teacher_contacts: ['id', 'full_name', 'telegram_username', 'telegram_chat_id', 'unit', 'created_at'],
  damage_reports: ['id', 'tracking_code', 'reporter_name', 'building', 'room', 'report_title', 'description', 'status', 'photos_json', 'reporter_chat_id', 'created_at'],
  operational_tasks: ['id', 'task_code', 'requester_name', 'service_category', 'building', 'room', 'task_type', 'task_title', 'description', 'schedule_date', 'photos_json', 'status', 'work_order_id', 'reporter_chat_id', 'created_at'],
  work_orders: ['id', 'report_id', 'title', 'assigned_to', 'instructions', 'status', 'completion_photo_url', 'created_by', 'created_at', 'completed_at', 'wo_category'],
  work_order_notes: ['id', 'work_order_id', 'note', 'created_by', 'created_at'],
  work_order_photos: ['id', 'work_order_id', 'storage_path', 'photo_stage', 'caption', 'uploaded_by', 'created_at'],
  work_order_approvals: ['id', 'work_order_id', 'decision', 'note', 'decided_by', 'decided_at'],
  borrowings: ['id', 'pjm_code', 'borrower_name', 'building', 'room_name', 'facility_name', 'borrowing_date', 'return_date', 'start_time', 'end_time', 'purpose', 'letter_pdf_url', 'status', 'approved_by', 'approved_at', 'reporter_chat_id', 'created_at', 'booking_type'],
  items: ['id', 'code', 'name', 'category_id', 'room_id', 'building', 'brand', 'model_type', 'serial_number', 'specification', 'quantity', 'unit', 'condition', 'minimum_stock', 'purchase_price', 'purchase_date', 'funding_source', 'supplier', 'warranty_until', 'pic_name', 'asset_tag', 'description', 'created_at'],
  stock_transactions: ['id', 'item_id', 'module_type', 'transaction_type', 'batch_code', 'expired_date', 'quantity', 'remaining_batch_qty', 'approval_status', 'notes', 'created_by', 'created_at'],
  stock_opname: ['id', 'opname_code', 'opname_date', 'module_type', 'item_id', 'item_code', 'item_name', 'system_qty', 'physical_qty', 'difference_qty', 'notes', 'adjusted', 'created_by', 'created_at'],
  bhp_requisitions: ['id', 'req_code', 'category', 'month_label', 'cash_in', 'total_expense', 'items_json', 'status', 'requester_chat_id', 'created_by', 'created_at'],
  maintenance: ['id', 'item_id', 'unit_name', 'location_name', 'maint_type', 'report_title', 'description', 'status', 'cost', 'next_schedule', 'photo_url', 'reported_by', 'created_at', 'completed_at'],
  categories: ['id', 'name', 'created_at'],
  rooms: ['id', 'name', 'building', 'floor', 'capacity', 'pic_room', 'pic_photo_url', 'description', 'created_at'],
  activity_logs: ['id', 'user_id', 'action', 'table_name', 'record_id', 'details_json', 'created_at'],
  ui_configs: ['key', 'config_json', 'updated_at', 'updated_by']
};

export function hashPassword(plain) {
  const salt = process.env.PASSWORD_SALT || 'SIM_SARPRAS_ABSW_SALT_2026';
  return crypto.createHash('sha256').update(salt + '::' + String(plain)).digest('hex');
}

export function uuid() {
  return crypto.randomUUID();
}

export function wibNowLabel(fmt = 'ymd') {
  const now = new Date(Date.now() + 7 * 3600 * 1000);
  const y = String(now.getUTCFullYear()).slice(-2);
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  if (fmt === 'ym') return `${now.getUTCFullYear()}-${m}`;
  if (fmt === 'ymd-full') return `${now.getUTCFullYear()}-${m}-${d}`;
  if (fmt === 'hm') return `${y}${m}${d}-${hh}${mm}`;
  if (fmt === 'datetime') return `${now.getUTCFullYear()}-${m}-${d} ${hh}:${mm}`;
  return `${y}${m}${d}`;
}

export async function ensureDatabaseReady() {
  if (_dbReady) return;
  const db = getDb();

  const stmts = Object.entries(TABLE_COLUMNS).map(([tbl, cols]) => {
    const pk = tbl === 'ui_configs' ? 'key' : 'id';
    const colDefs = cols.map((c) => {
      if (c === pk) return `${c} TEXT PRIMARY KEY`;
      if (['quantity', 'minimum_stock', 'purchase_price', 'cost', 'capacity', 'remaining_batch_qty', 'system_qty', 'physical_qty', 'difference_qty', 'cash_in', 'total_expense'].includes(c)) {
        return `${c} REAL DEFAULT 0`;
      }
      return `${c} TEXT DEFAULT ''`;
    }).join(', ');
    return `CREATE TABLE IF NOT EXISTS ${tbl} (${colDefs})`;
  });

  stmts.push(
    `CREATE TABLE IF NOT EXISTS tg_states (chat_id TEXT PRIMARY KEY, state_json TEXT, updated_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS tg_users (chat_id TEXT PRIMARY KEY, user_json TEXT, updated_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS tg_dedup (key TEXT PRIMARY KEY, expires_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS media_files (id TEXT PRIMARY KEY, name TEXT, mime_type TEXT, data_base64 TEXT, created_at TEXT)`
  );

  await db.batch(stmts, 'write');
  try { await db.execute("ALTER TABLE rooms ADD COLUMN pic_photo_url TEXT DEFAULT ''"); } catch (e) {}

  const profRes = await db.execute('SELECT COUNT(*) as cnt FROM profiles');
  if (Number(profRes.rows[0]?.cnt || 0) === 0) {
    const now = new Date().toISOString();
    const defaults = [
      { email: 'bimo9899', pass: 'bimo9899', name: 'BIMO ADI PRADANA (DEV)', role: 'master_developer', wks: 'false' },
      { email: 'master@sarpras.sch.id', pass: 'MasterSarpras2026!', name: 'Master Developer SARPRAS ABSW', role: 'master_developer', wks: 'false' },
      { email: 'wkssarpras26', pass: 'wkssarpras26', name: 'ANIS FAHRUROZI', role: 'sarpras', wks: 'true' },
      { email: 'adminvina26', pass: 'adminvina26', name: 'VINA CHANDRA GUSTINA', role: 'admin', wks: 'false' },
      { email: 'yudir26', pass: 'yudir26', name: 'YUDI RAHMAN', role: 'sarpras', wks: 'false' },
      { email: 'bimolapangan', pass: 'bimolapangan', name: 'BIMO ADI PRADANA', role: 'sarpras', wks: 'false' },
      { email: 'csabsw26', pass: 'csabsw26', name: 'TIM CLEANING SERVICE', role: 'cleaning_service', wks: 'false' }
    ];
    for (const acc of defaults) {
      await insertRow('profiles', {
        id: uuid(),
        email: acc.email,
        password_hash: hashPassword(acc.pass),
        full_name: acc.name,
        role: acc.role,
        is_wks_humsar: acc.wks,
        is_active: 'true',
        is_locked: 'false',
        session_token: '',
        force_logout_at: '',
        created_at: now
      });
    }
  }

  const catRes = await db.execute('SELECT COUNT(*) as cnt FROM categories');
  if (Number(catRes.rows[0]?.cnt || 0) === 0) {
    const now = new Date().toISOString();
    for (const name of ['Inventaris Aset', 'BHP / Chemical', 'Alat Kebersihan', 'Sparepart', 'Unit AC']) {
      await insertRow('categories', { id: uuid(), name, created_at: now });
    }
  }

  _dbReady = true;
}

export async function readTable(tableName, limitLast = 0) {
  const db = getDb();
  let sql = `SELECT * FROM ${tableName}`;
  if (limitLast > 0) {
    sql = `SELECT * FROM ${tableName} ORDER BY rowid DESC LIMIT ${Number(limitLast)}`;
  }
  const res = await db.execute(sql);
  const rows = res.rows.map((r) => ({ ...r }));
  return limitLast > 0 ? rows.reverse() : rows;
}

export async function insertRow(tableName, dataObj) {
  const db = getDb();
  const cols = TABLE_COLUMNS[tableName];
  if (!cols) throw new Error('Tabel tidak ditemukan: ' + tableName);
  const placeholders = cols.map(() => '?').join(', ');
  const args = cols.map((c) => {
    const v = dataObj[c];
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return v;
  });
  await db.execute({ sql: `INSERT INTO ${tableName} (${cols.join(', ')}) VALUES (${placeholders})`, args });
  return dataObj;
}

export async function updateRowById(tableName, idValue, patchObj) {
  const db = getDb();
  const pk = tableName === 'ui_configs' ? 'key' : 'id';
  const curRes = await db.execute({ sql: `SELECT * FROM ${tableName} WHERE ${pk} = ? LIMIT 1`, args: [String(idValue)] });
  if (!curRes.rows.length) throw new Error('Data tidak ditemukan.');
  const current = { ...curRes.rows[0] };
  const cols = TABLE_COLUMNS[tableName];
  const entries = Object.entries(patchObj).filter(([k]) => cols.includes(k) && k !== pk);
  if (entries.length) {
    const setClause = entries.map(([k]) => `${k} = ?`).join(', ');
    const args = entries.map(([, v]) => (typeof v === 'boolean' ? (v ? 'true' : 'false') : (v ?? '')));
    args.push(String(idValue));
    await db.execute({ sql: `UPDATE ${tableName} SET ${setClause} WHERE ${pk} = ?`, args });
  }
  return { ...current, ...patchObj };
}

export async function deleteRowById(tableName, idValue) {
  const db = getDb();
  const pk = tableName === 'ui_configs' ? 'key' : 'id';
  await db.execute({ sql: `DELETE FROM ${tableName} WHERE ${pk} = ?`, args: [String(idValue)] });
  return true;
}

export async function saveMediaFile(fileObj, prefix = 'FILE') {
  if (!fileObj || !fileObj.base64) return '';
  const db = getDb();
  const id = uuid();
  await db.execute({
    sql: `INSERT INTO media_files (id, name, mime_type, data_base64, created_at) VALUES (?, ?, ?, ?, ?)`,
    args: [id, `${prefix}_${Date.now()}_${fileObj.name || 'file'}`, fileObj.type || 'application/octet-stream', fileObj.base64, new Date().toISOString()]
  });
  return `/api/media/${id}`;
}

export async function appendAuditLog(userId, action, tableName, recordId, detailsObj) {
  try {
    await insertRow('activity_logs', {
      id: uuid(),
      user_id: userId || '',
      action,
      table_name: tableName,
      record_id: recordId || '',
      details_json: JSON.stringify(detailsObj || {}),
      created_at: new Date().toISOString()
    });
  } catch (e) {}
}

export function autoAssignWorkerByBuilding(buildingName) {
  const b = String(buildingName || '').toUpperCase();
  if (b.includes('MASJID')) return 'BIMO ADI PRADANA & YUDI RAHMAN';
  if (b.includes('ASRAMA')) return 'YUDI RAHMAN';
  return 'BIMO ADI PRADANA';
}

export function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
