# opencli-adapters

Custom OpenCLI adapters for Kimi, Qwen, and DeepSeek — API direct call instead of DOM simulation.

## 安装

```bash
# 复制 adapter 文件到 opencli 用户目录
cp -r clis/* ~/.opencli/clis/
cp -r sites/* ~/.opencli/sites/

# Kimi 首次使用
opencli kimi login        # 浏览器取 token（只需一次）
opencli kimi ask "你好"   # 之后全程不开浏览器

# DeepSeek 首次使用
opencli deepseek ask "hi" # 首次从浏览器取 token，之后缓存 24h

# Qwen 首次使用
opencli qwen ask "你好"   # 自动建立匿名 session
```

## 适配器列表

| 平台 | 命令 | 策略 | 能力 |
|------|------|------|------|
| Kimi | `kimi/ask` | PUBLIC | 文字/文件分析，token 缓存 25 天 |
| Kimi | `kimi/chat` | PUBLIC | 多轮对话，客户端维护上下文 |
| Kimi | `kimi/live` | COOKIE | 浏览器取 token 实时提问 |
| Kimi | `kimi/login` | COOKIE | 仅缓存 token |
| Qwen | `qwen/ask` | COOKIE | 文字/文件分析，支持 --think |
| DeepSeek | `deepseek/ask` | COOKIE | 文字/文件/视觉，PoW 解算，模型选择 |

## 与内置 adapter 的区别

OpenCLI 内置的 adapter 都是 **DOM 模拟**（打开网页 → 打字 → 点发送 → 轮询气泡等待回复）。这些 adapter 全部改用 **API 直调**（HTTP fetch + SSE 解析），更快更稳定。

### Kimi
- 内置：DOM 模拟（CSS 选择器 + 轮询）
- 本 repo：Connect RPC 二进制协议直调，PUBLIC 策略无需浏览器

### Qwen
- 内置：DOM 模拟
- 本 repo：page.evaluate 取 cookie → ali-oss OSS 上传 → SSE chat，支持 `--file` 和 `--think`

### DeepSeek
- 内置：DOM 模拟
- 本 repo：Bearer token + PoW WASM 解算 → API 直调 SSE，支持 `--model fast/expert/vision` 和文件上传

## 依赖

- [opencli](https://github.com/jackwener/OpenCLI) (>= v1.8.0)
- Node.js >= 21
- Qwen 文件上传需要 ali-oss SDK：`cd ~/.agents/skills/zero-token && npm install ali-oss`
- DeepSeek PoW 需要 WASM 文件：`~/.agents/skills/zero-token/assets/deepseek_wasm.wasm`
