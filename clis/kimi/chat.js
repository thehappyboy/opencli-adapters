// kimi/chat — 连续对话（客户端维护上下文历史）
// 每一轮把之前对话文本拼入 prompt，让 Kimi 感知上下文
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError } from '@jackwener/opencli/errors';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { AuthRequiredError } from '@jackwener/opencli/errors';
import { readCachedToken, kimiChat, uploadFile, pollParse, DOMAIN } from './utils.js';
import { homedir } from 'node:os';

const SESSION_DIR = `${homedir()}/.opencli/sites/kimi/sessions`;

function sessionPath(name) {
  return `${SESSION_DIR}/${name.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
}

function listSessions() {
  try {
    mkdirSync(SESSION_DIR, { recursive: true });
    const files = readdirSync(SESSION_DIR).filter(f => f.endsWith('.json'));
    return files.map(f => {
      try {
        const data = JSON.parse(readFileSync(`${SESSION_DIR}/${f}`, 'utf-8'));
        return { name: data.name, turns: data.turns?.length || 0, updated: data.updated };
      } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

function loadSession(name) {
  try {
    const path = sessionPath(name);
    if (!existsSync(path)) return { name, turns: [], created: new Date().toISOString(), updated: new Date().toISOString() };
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch { return { name, turns: [], created: new Date().toISOString(), updated: new Date().toISOString() }; }
}

function saveSession(session) {
  try {
    mkdirSync(SESSION_DIR, { recursive: true });
    session.updated = new Date().toISOString();
    writeFileSync(sessionPath(session.name), JSON.stringify(session, null, 2), 'utf-8');
  } catch { /* best effort */ }
}

function formatHistory(turns, maxPairs) {
  if (!turns.length) return '';
  const recent = turns.slice(-maxPairs * 2);
  const lines = [];
  for (const t of recent) {
    const role = t.role === 'user' ? '用户' : '你';
    lines.push(`${role}：${t.content}`);
  }
  return lines.join('\n\n') + '\n\n';
}

cli({
  site: 'kimi',
  name: 'chat',
  access: 'write',
  description: '向 Kimi 连续对话（客户端维护上下文历史，支持文件上传和多轮追问）',
  domain: DOMAIN,
  strategy: Strategy.PUBLIC,
  browser: false,
  example: 'opencli kimi chat "你好"\nopencli kimi chat "刚才说的能详细点吗" --session work\nopencli kimi chat --list',
  args: [
    { name: 'prompt', type: 'string', positional: true, help: '提示词（不传则只显示会话记录）' },
    { name: 'session', type: 'string', default: 'default', help: '会话名称' },
    { name: 'new', type: 'bool', default: false, help: '开始新会话' },
    { name: 'list', type: 'bool', default: false, help: '列出所有会话' },
    { name: 'context', type: 'int', default: 5, help: '携带的历史轮数（0=无历史）' },
    { name: 'file', type: 'string', help: '上传文件路径' },
    { name: 'timeout', type: 'int', default: 120, help: '超时秒数' },
  ],
  columns: ['response', 'source', 'turn', 'file', 'sizeKB'],
  func: async (kwargs) => {
    if (kwargs.list) {
      const sessions = listSessions();
      if (!sessions.length) return [{ response: '（暂无会话记录）', source: '', turn: 0, file: null, sizeKB: null }];
      return sessions.map(s => ({
        response: `会话「${s.name}」${s.turns} 轮 | 最后更新 ${(s.updated || '').slice(0, 19) || '?'}`,
        source: '',
        turn: s.turns,
        file: null,
        sizeKB: null,
      }));
    }

    if (!kwargs.prompt) throw new ArgumentError('prompt is required');

    // Token
    const cached = readCachedToken();
    if (!cached || !cached.valid) {
      throw new AuthRequiredError(DOMAIN, 'Token 缓存过期。请先运行: opencli kimi login');
    }
    const token = cached.token;

    // Session
    const sessionName = kwargs.session || 'default';
    const maxPairs = Math.max(0, Math.min(20, Number(kwargs.context) || 5));
    let session;
    if (kwargs['new']) {
      session = { name: sessionName, turns: [], created: new Date().toISOString(), updated: new Date().toISOString() };
    } else {
      session = loadSession(sessionName);
    }

    // File upload
    let fileId = '', fname = '', sizeKB = 0;
    if (kwargs.file) {
      if (!existsSync(kwargs.file)) throw new ArgumentError(`file not found: ${kwargs.file}`);
      fname = kwargs.file.split('/').pop() || '';
      const r = await uploadFile(token, kwargs.file);
      fileId = r.fileId;
      sizeKB = r.sizeKB;
      await pollParse(token, fileId);
    }

    // Build prompt with history
    let finalPrompt = kwargs.prompt;
    if (session.turns.length > 0 && maxPairs > 0) {
      finalPrompt = `以下是之前的对话：\n\n${formatHistory(session.turns, maxPairs)}新的提问：${kwargs.prompt}`;
    }

    const response = await kimiChat(token, finalPrompt, fileId, kwargs.timeout);

    session.turns.push({ role: 'user', content: kwargs.prompt });
    session.turns.push({ role: 'assistant', content: response });
    saveSession(session);

    return [{
      response,
      source: 'cache',
      turn: Math.ceil(session.turns.length / 2),
      file: fname || null,
      sizeKB: sizeKB || null,
    }];
  },
});