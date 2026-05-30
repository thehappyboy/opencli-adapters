## Qwen API Adapter Notes

### 2026-05-30 by agent

Qwen adapter 基于 API 直调（非 DOM 模拟）。混合策略：STS + Chat 走 page.evaluate（浏览器自动带 HttpOnly cookie `qwen_session`），OSS 上传走 ali-oss SDK。

### 认证

- **HttpOnly cookie `qwen_session`**（不是 Bearer token），自动由同源 fetch 带起
- 首次访问 `chat.qwen.ai` 会通过 Set-Cookie 自动分配匿名 session
- 只有 `getstsToken` 需要浏览器 cookie 上下文，session/completion 理论上也可走 Node fetch（需提取 cookie）
- **当前 adapter 全部走 page.evaluate**，避免 Cookie 提取问题

### 关键端点

| 端点 | 方法 | 位置 |
|------|------|------|
| `/api/v2/files/getstsToken` | POST | page.evaluate（浏览器同源） |
| `/api/v2/chats/new` | POST | page.evaluate |
| `/api/v2/chat/completions?chat_id=xxx` | POST | page.evaluate（SSE） |

### OSS 上传

- **必须用 ali-oss SDK**（zero-token skill 内有安装）
- 原生 HMAC-SHA1 对 oss-accelerate 端点签名不匹配（加速端点会转换 URL 路径风格）
- SDK 路径：`~/.agents/skills/zero-token/node_modules/ali-oss`
- 大文件上传耗时较长，上传完成后需 `page.goto` 刷新页面身份，否则 CDP session 会报 "stale page"

### 已知问题

1. OSS 上传是 Node 侧操作，大文件（>500KB）上传可能导致 CDP 页面身份过期。当前方案：上传后 `page.goto` + wait 2s 刷新。
2. `thinking` 和 `response` 通过 SSE 的 `phase` 字段区分（`think`/`answer`），但关闭深度思考时所有内容都在 `answer` 里。
3. 依赖 ali-oss SDK。如果 zero-token skill 被删除，需要迁移 SDK 或改为 Node 侧原生 OSS 上传并修复签名问题。

### 文件结构

```
~/.opencli/clis/qwen/
├── utils.js    # STS → OSS → Chat 全流程
└── ask.js      # COOKIE 策略，--file / --think 参数
```