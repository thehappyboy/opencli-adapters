// deepseek/utils — Shared utilities for DeepSeek API adapter
// 含 PoW 解算（WASM DeepSeekHashV1 / SHA256）、会话管理、文件上传
import { AuthRequiredError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import crypto from 'node:crypto';

export const DOMAIN = 'chat.deepseek.com';
export const BASE = 'https://chat.deepseek.com/';
export const SESSION_URL = 'https://chat.deepseek.com/api/v0/chat_session/create';
export const POW_URL = 'https://chat.deepseek.com/api/v0/chat/create_pow_challenge';
export const COMPLETION_URL = 'https://chat.deepseek.com/api/v0/chat/completion';
export const UPLOAD_URL = 'https://chat.deepseek.com/api/v0/file/upload_file';
export const FETCH_URL = 'https://chat.deepseek.com/api/v0/file/fetch_files';

export const MIME_MAP = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

const CACHE_DIR = `${homedir()}/.opencli/sites/deepseek`;
const CACHE_FILE = `${CACHE_DIR}/token.cache`;
const WASM_FILE = `${homedir()}/.agents/skills/zero-token/assets/deepseek_wasm.wasm`;

// ─── Token cache ───────────────────────────────────────

// DeepSeek token 不是标准 JWT（纯哈希串），无法解析过期时间
// 用文件创建时间判断缓存是否有效（默认 24 小时）
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function readCachedToken() {
  try {
    if (!existsSync(CACHE_FILE)) return null;
    // Actually let me just store timestamp in a companion file
    const tsFile = CACHE_FILE + '.ts';
    let ts = 0;
    try { ts = parseInt(readFileSync(tsFile, 'utf-8').trim(), 10) || 0; } catch {}
    const data = readFileSync(CACHE_FILE, 'utf-8').trim();
    if (!data) return null;
    const valid = (Date.now() - ts) < CACHE_TTL_MS;
    return { token: data, valid };
  } catch { return null; }
}

export function writeTokenCache(token) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(CACHE_FILE, token, 'utf-8');
    writeFileSync(CACHE_FILE + '.ts', String(Date.now()), 'utf-8');
  } catch { /* best effort */ }
}
// ─── Token extraction from browser ─────────────────────

export async function resolveToken(page, forceRefresh) {
  const cached = readCachedToken();
  if (!forceRefresh && cached && cached.valid) {
    return { token: cached.token, source: 'cache' };
  }
  await page.goto(BASE);
  await page.wait(3);
  const token = await page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('userToken')).value; } catch { return ''; }
  });
  if (!token) throw new AuthRequiredError(DOMAIN);
  writeTokenCache(token);
  return { token, source: 'browser' };
}

// ─── Helper headers ────────────────────────────────────

export function makeHeaders(token, extra = {}) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'x-client-platform': 'web',
    'x-client-version': '2.0.0',
    'x-app-version': '20241129.1',
    Referer: BASE,
    Origin: BASE.replace(/\/$/, ''),
    ...extra,
  };
}

// ─── PoW Solver ────────────────────────────────────────

let wasmInstance = null;

async function getWasm() {
  if (wasmInstance) return wasmInstance;
  let path = WASM_FILE;
  if (!existsSync(path)) path = '/tmp/deepseek_wasm.wasm';
  if (!existsSync(path)) throw new Error(`WASM not found at ${WASM_FILE}`);
  const buf = readFileSync(path);
  const { instance } = await WebAssembly.instantiate(buf, { wbg: {} });
  wasmInstance = instance;
  return instance;
}

export async function solvePow(challenge) {
  const { algorithm, challenge: target, salt, difficulty, expire_at } = challenge;

  // SHA256 PoW (fallback)
  if (algorithm === 'sha256') {
    const targetDiff = difficulty > 1000 ? Math.floor(Math.log2(difficulty)) : difficulty;
    let nonce = 0;
    while (true) {
      const hash = crypto.createHash('sha256').update(salt + target + nonce).digest('hex');
      let bits = 0;
      for (const c of hash) {
        const v = parseInt(c, 16);
        if (v === 0) bits += 4;
        else { bits += Math.clz32(v) - 28; break; }
      }
      if (bits >= targetDiff) return nonce;
      nonce++;
      if (nonce > 500000) throw new Error('SHA256 PoW timeout');
    }
  }

  // DeepSeekHashV1 (WASM)
  if (algorithm === 'DeepSeekHashV1') {
    const wasm = await getWasm();
    const { memory, __wbindgen_export_0: alloc, __wbindgen_add_to_stack_pointer: addStack, wasm_solve } = wasm.exports;
    const prefix = `${salt}_${expire_at}_`;
    const enc = (str) => {
      const buf = Buffer.from(str, 'utf8');
      const ptr = alloc(buf.length, 1);
      new Uint8Array(memory.buffer).set(buf, ptr);
      return [ptr, buf.length];
    };
    const [pC, lC] = enc(target);
    const [pP, lP] = enc(prefix);
    const rp = addStack(-16);
    wasm_solve(rp, pC, lC, pP, lP, difficulty);
    const view = new DataView(memory.buffer);
    const status = view.getInt32(rp, true);
    const answer = view.getFloat64(rp + 8, true);
    addStack(16);
    if (status === 0) throw new Error('WASM failed');
    return answer;
  }

  throw new Error(`Unknown PoW: ${algorithm}`);
}

export function powHeader(challenge, answer, targetPath) {
  return Buffer.from(JSON.stringify({ ...challenge, answer, target_path: targetPath })).toString('base64');
}

// ─── Session creation ──────────────────────────────────

export async function createSession(token, modelType) {
  const resp = await fetch(SESSION_URL, {
    method: 'POST',
    headers: makeHeaders(token),
    body: JSON.stringify({ agentId: 'chat', modelType }),
  });
  if (!resp.ok) throw new CommandExecutionError(`session HTTP ${resp.status}`);
  const data = await resp.json();
  const sessionId = data?.data?.biz_data?.chat_session?.id
    || data?.data?.biz_data?.id
    || data?.data?.id;
  if (!sessionId) throw new CommandExecutionError(`no session id: ${JSON.stringify(data).slice(0, 200)}`);
  return sessionId;
}

// ─── PoW + chat completion ─────────────────────────────

export async function deepseekChat(token, sessionId, prompt, modelType, fileIds, timeout = 120, options = {}) {
  const { think = false, search = false } = options;

  // Get PoW challenge
  const powResp = await fetch(POW_URL, {
    method: 'POST',
    headers: makeHeaders(token),
    body: JSON.stringify({ target_path: '/api/v0/chat/completion' }),
  });
  if (!powResp.ok) throw new CommandExecutionError(`PoW HTTP ${powResp.status}`);
  const powData = await powResp.json();
  const challenge = powData?.data?.biz_data?.challenge
    || powData?.data?.challenge
    || powData?.challenge;
  if (!challenge) throw new CommandExecutionError('No PoW challenge');

  const answer = await solvePow(challenge);
  const pw = powHeader(challenge, answer, '/api/v0/chat/completion');

  // Chat completion
  const body = JSON.stringify({
    chat_session_id: sessionId,
    parent_message_id: null,
    model_type: modelType,
    prompt,
    ref_file_ids: fileIds || [],
    thinking_enabled: think,
    search_enabled: search,
  });

  let resp;
  try {
    resp = await fetch(COMPLETION_URL, {
      method: 'POST',
      headers: makeHeaders(token, { 'x-ds-pow-response': pw, 'Content-Type': 'application/json' }),
      body,
      signal: AbortSignal.timeout(timeout * 1000),
    });
  } catch (err) {
    throw new CommandExecutionError(`deepseek chat network: ${err.message}`);
  }
  if (!resp.ok) throw new CommandExecutionError(`deepseek chat HTTP ${resp.status}`);

  // Parse SSE
  const raw = await resp.text();
  if (!raw) throw new EmptyResultError('deepseek', 'empty response');

  let text = '', thinking = '';
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    try {
      const d = JSON.parse(line.slice(6));
      if (d.v === 'FINISHED' || d.v === '[DONE]') break;
      if (typeof d.v === 'object' && d.v?.response?.fragments) {
        for (const f of d.v.response.fragments) {
          if (f.type?.toLowerCase().includes('think')) thinking += f.content || '';
          else text += f.content || '';
        }
        continue;
      }
      if (typeof d.v === 'string' && d.v) {
        if (d.type?.toLowerCase().includes('think') || d.p?.includes('reasoning')) thinking += d.v;
        else text += d.v;
      }
    } catch { /* skip malformed */ }
  }
  const output = text || thinking;
  if (!output) throw new EmptyResultError('deepseek', 'no content in SSE response');
  return { thinking: thinking.trim(), response: text.trim() };
}

// ─── File upload pipeline ──────────────────────────────

export async function uploadFile(token, filePath) {
  const buf = readFileSync(filePath);
  const fname = filePath.split('/').pop() || 'file';
  const ext = (fname.split('.').pop() || '').toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';

  // PoW for upload
  const powResp = await fetch(POW_URL, {
    method: 'POST',
    headers: makeHeaders(token),
    body: JSON.stringify({ target_path: '/api/v0/file/upload_file' }),
  });
  if (!powResp.ok) throw new CommandExecutionError(`upload PoW HTTP ${powResp.status}`);
  const powData = await powResp.json();
  const challenge = powData?.data?.biz_data?.challenge
    || powData?.data?.challenge
    || powData?.challenge;
  if (!challenge) throw new CommandExecutionError('No upload PoW challenge');
  const answer = await solvePow(challenge);
  const pw = powHeader(challenge, answer, '/api/v0/file/upload_file');

  // Upload via FormData
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mime }), fname);

  let resp;
  try {
    resp = await fetch(UPLOAD_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-ds-pow-response': pw,
        'x-file-size': String(buf.length),
      },
      body: fd,
    });
  } catch (err) {
    throw new CommandExecutionError(`deepseek upload network: ${err.message}`);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new CommandExecutionError(`deepseek upload HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }
  const data = await resp.json();
  const fileId = data?.data?.biz_data?.id || data?.data?.id;
  if (!fileId) throw new CommandExecutionError(`no file id: ${JSON.stringify(data).slice(0, 200)}`);
  return { fileId, fname, sizeKB: Math.round(buf.length / 1024) };
}

export async function pollFile(token, fileId) {
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const resp = await fetch(`${FETCH_URL}?file_ids=${fileId}`, {
        method: 'GET',
        headers: makeHeaders(token),
      });
      if (!resp.ok) continue;
      const data = await resp.json();
      const status = data?.data?.biz_data?.files?.[0]?.status;
      if (status === 'SUCCESS') return;
      if (status === 'FAILED') throw new CommandExecutionError('deepseek file processing failed');
    } catch (err) {
      if (err instanceof CommandExecutionError) throw err;
    }
  }
  throw new CommandExecutionError('deepseek file poll timeout (60s)');
}

// ─── Conversation pipeline ─────────────────────────────

export async function askDeepseek(token, prompt, modelType, timeout, options) {
  const sessionId = await createSession(token, modelType);
  return deepseekChat(token, sessionId, prompt, modelType, [], timeout, options);
}

export async function visionDeepseek(token, filePath, prompt, modelType, timeout, options) {
  const { fileId, fname, sizeKB } = await uploadFile(token, filePath);
  await pollFile(token, fileId);
  const sessionId = await createSession(token, modelType);
  const result = await deepseekChat(token, sessionId, prompt, modelType, [fileId], timeout, options);
  return { ...result, file: fname, sizeKB };
}