// deepseek/ask — 向 DeepSeek 提问（API 直调，PoW 解算 + SSE 流）
// 支持 fast / expert / vision 三种模式，支持文件上传
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError } from '@jackwener/opencli/errors';
import { existsSync, statSync } from 'node:fs';
import {
  DOMAIN, resolveToken, askDeepseek, visionDeepseek,
} from './utils.js';

cli({
  site: 'deepseek',
  name: 'ask',
  access: 'write',
  description: '向 DeepSeek 提问（PoW API 直调，支持文件/图片分析，自动缓存 token）',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  example: 'opencli deepseek ask "你好" -f yaml\nopencli deepseek ask "分析这张图" --model vision --file ~/photo.png -f json',
  args: [
    { name: 'prompt', type: 'string', required: true, positional: true, help: '提示词' },
    { name: 'timeout', type: 'int', default: 120, help: '超时秒数' },
    { name: 'model', type: 'string', default: 'expert', help: '模型：fast / expert / vision', choices: ['fast', 'expert', 'vision'] },
    { name: 'think', type: 'bool', default: false, help: '启用深度思考' },
    { name: 'search', type: 'bool', default: false, help: '启用联网搜索' },
    { name: 'file', type: 'string', help: '上传文件路径（图片/PDF/文档等）' },
    { name: 'no-cache', type: 'bool', default: false, help: '忽略 token 缓存' },
  ],
  columns: ['thinking', 'response', 'source', 'file', 'sizeKB', 'model'],
  func: async (page, kwargs) => {
    if (!kwargs.prompt) throw new ArgumentError('prompt is required');
    const modelType = kwargs.model || 'expert';
    if (!['fast', 'expert', 'vision'].includes(modelType)) {
      throw new ArgumentError(`model must be fast/expert/vision, got "${modelType}"`);
    }

    const { token, source } = await resolveToken(page, !!kwargs['no-cache']);

    let result;
    if (kwargs.file) {
      if (!existsSync(kwargs.file)) throw new ArgumentError(`file not found: ${kwargs.file}`);
      result = await visionDeepseek(token, kwargs.file, kwargs.prompt, modelType, kwargs.timeout, {
        think: !!kwargs.think,
        search: !!kwargs.search,
      });
    } else {
      result = await askDeepseek(token, kwargs.prompt, modelType, kwargs.timeout, {
        think: !!kwargs.think,
        search: !!kwargs.search,
      });
    }

    return [{
      thinking: result.thinking,
      response: result.response,
      source,
      file: result.file || null,
      sizeKB: result.sizeKB || null,
      model: modelType,
    }];
  },
});