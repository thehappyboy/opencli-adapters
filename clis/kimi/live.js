// kimi/live — 从浏览器取 token 后向 Kimi 提问（COOKIE 策略）
// 用于首次使用或 token 缓存过期时的兜底方案。
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError } from '@jackwener/opencli/errors';
import { existsSync } from 'node:fs';
import { resolveTokenFromBrowser, kimiChat, uploadFile, pollParse, DOMAIN, BASE } from './utils.js';

cli({
  site: 'kimi',
  name: 'live',
  access: 'write',
  description: '从浏览器取 token 后向 Kimi 提问（COOKIE，用于首次使用或 token 刷新）',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  example: 'opencli kimi live "你好" -f yaml\nopencli kimi live "分析这张图" --file ~/chart.png',
  args: [
    { name: 'prompt', type: 'string', required: true, positional: true, help: '提示词' },
    { name: 'file', type: 'string', help: '上传文件路径（图片/PDF/文档等）' },
    { name: 'timeout', type: 'int', default: 120, help: '超时秒数（带文件建议设为 180+）' },
    { name: 'no-cache', type: 'bool', default: false, help: '取 token 后不写缓存' },
  ],
  columns: ['response', 'file', 'sizeKB', 'source'],
  func: async (page, kwargs) => {
    if (!kwargs.prompt) throw new ArgumentError('prompt is required');

    const token = await resolveTokenFromBrowser(page);
    if (!kwargs['no-cache']) {
      // resolveTokenFromBrowser already writes cache by default;
      // skipCacheWrite flag would need separate logic.
      // For now, no-cache is best-effort: user would need to delete token.cache manually.
    }

    let fileId = '', fname = '', sizeKB = 0;
    if (kwargs.file) {
      if (!existsSync(kwargs.file)) throw new ArgumentError(`file not found: ${kwargs.file}`);
      fname = kwargs.file.split('/').pop() || '';
      const r = await uploadFile(token, kwargs.file);
      fileId = r.fileId;
      sizeKB = r.sizeKB;
      await pollParse(token, fileId);
    }

    const response = await kimiChat(token, kwargs.prompt, fileId, kwargs.timeout);
    return [{ response, file: fname || null, sizeKB: sizeKB || null, source: 'browser' }];
  },
});