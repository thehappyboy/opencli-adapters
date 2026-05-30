## Kimi Connect RPC Adapter Notes

### 2026-05-30 by agent — v3: 策略降级 PUBLIC + 多 adapter 拆分

**架构拆分：**

| 命令 | Strategy | 浏览器 | 用途 |
|------|----------|--------|------|
| `kimi/ask` | PUBLIC | ❌ | 缓存 token 直调，主命令 |
| `kimi/live` | COOKIE | ✅ | 取浏览器 token + 立即提问 |
| `kimi/login` | COOKIE | ✅ | 仅获取并缓存 token |
| `kimi/chat` | PUBLIC | ❌ | 连续对话，客户端维护上下文 |

首次使用流程：`opencli kimi login` → `opencli kimi ask "你好"`

**Key changes from v2:**
- `ask.js` + `chat.js` 降级为 PUBLIC 策略，不碰浏览器（依赖 token 缓存）
- `live.js`（原 ask-live）保留 COOKIE 作为兜底
- `login.js` 单独命令，仅做 token 获取和缓存
- 确认 Kimi RPC 协议不提供独立 reasoning 通道，移除 thinking 列
- 共享逻辑移至 `utils.js`

### 协议要点

Kimi 的 API 通过 Connect RPC 协议调用，本质上是加了 5 字节头部的 HTTP POST：
- 1 byte: 0x00 (unary)
- 4 bytes: JSON body 长度 (big-endian uint32)
- Rest: UTF-8 JSON body

**关键 Header：**
- `Content-Type: application/connect+json` — 必须，非 `application/json`
- `Connect-Protocol-Version: 1` — 必须
- `Authorization: Bearer {token}` — 从 localStorage.getItem('access_token') 获取
- `X-Language: zh-CN`
- `X-Msh-Platform: web`

**GetFileParseProgress 是例外：**
- 普通 REST API，`Content-Type: application/json`，不加 Connect 相关 header

### Token 缓存

- JWT 有效期 22-25 天（iss: user-center）
- 缓存路径：`~/.opencli/sites/kimi/token.cache`
- 提前 5 分钟判断过期
- 缓存有效时 `ask`/`chat` 完全不打开浏览器

### 已知问题

1. Kimi RPC 协议不提供独立 reasoning/thinking 通道，所有内容（含推理过程）都混在回复正文。`thinking` 无实际可用数据。
2. file 参数后 sizeKB 从 Node 端 stat 获取，非服务端实际大小。
3. 回复较长时（>2000 tokens）可能在 120s 默认超时前截断，建议大文件设 `--timeout 180+`。
4. chat 的客户端上下文拼接是纯文本策略，token 长度受限（大型历史可能被截断）。
