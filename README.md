# dsh-tokenrhythm-connect

把 **基元律动（TokenRhythm）** 的多模型接入 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH），并在设置里以卡片形式显示账户余额。

- 模型目录自动同步，`tokenrhythm` 路由走标准 OpenAI 兼容接口
- 设置 → **基元律动** 页面：余额卡片（可用额度 / 充值 / 赠送 / 冻结 / 欠费）+ API Key + 模型开关
- 余额固定两位小数显示，与平台原始 8 位小数精度解耦
- 零运行时依赖：不引入任何第三方包

## 安装

```bash
# 方式一：从 GitHub 安装
dsh plugin add github:xiaojiuop/dsh-tokenrhythm-connect

# 方式二：本地目录
dsh plugin add /path/to/dsh-tokenrhythm-connect
```

或在 DSH 的 **插件** 页面选择「添加插件」并指向本目录。

安装后在 **设置 → 基元律动** 里填入 API Key，再登录一次即可看到余额。

## 两种凭据，两条通道

平台把能力拆成两个平面，插件按平台的真实行为分别处理：

| 用途 | 接口 | 凭据 |
|---|---|---|
| 模型目录、对话 | `https://tokenrhythm.studio/v1`（OpenAI 协议） | API Key，`Authorization: Bearer sk_tr_…` |
| 账户余额 | `https://tokenrhythm.studio/api/wallet/summary` | 网页控制台会话（Bearer 令牌和/或 Cookie） |

余额接口不接受 API Key：带 `sk_tr_` 的请求同样返回 `UNAUTHORIZED`。所以余额卡片提供一次账号登录，由主机侧调用 `POST /api/auth/login` 换取会话。

**登录响应的两种形态都要兼容。** 平台的登录应答里 `data.token` 是*可选*字段（网页端自身就是 `...data.token ? { token: data.token } : {}`），部分账号只下发 `Set-Cookie`。插件同时捕获响应体令牌与 `Set-Cookie`，两者都持久化，并在后续请求里分别以 `Authorization: Bearer` 和 `Cookie` 回放；控制台的 CSRF 头复用同一令牌。

**密码不会落盘。** 它只在主机侧用于这一次换取，保存下来的是平台下发的会话材料与账号显示名。

## 数据位置

| 路径 | 内容 |
|---|---|
| `<profile>/.dsh-tokenrhythm-connect/credentials.json` | API Key 与会话材料（权限 0600） |
| `<profile>/.dsh-tokenrhythm-connect/settings.json` | 模型启用/停用状态 |
| `<profile>/.dsh-tokenrhythm-connect/state/` | 可重建缓存（模型目录、上次余额快照） |

## 卡片路由

宿主在同源下注册四条路由，均带每进程控制密钥与 loopback 校验（这些路由会写凭据，仅靠 loopback 不构成鉴权）：

| 方法 | 路径 |
|---|---|
| GET | `/plugins/dsh-tokenrhythm-connect/status` |
| POST | `/plugins/dsh-tokenrhythm-connect/credentials` |
| POST | `/plugins/dsh-tokenrhythm-connect/models` |
| POST | `/plugins/dsh-tokenrhythm-connect/session` |

## 对话链路

适配器直接实现 DSH 的 `llm` 适配器契约（`providerInfo` / `listModels` / `resolveModel` / `prepareCall` / `stream`），因此链接安装的插件目录也能独立解析依赖。

- 请求体按 Chat Completions 组装：system 前置、tool 结果转 `tool` 消息、工具调用转 `tool_calls`、`stop` 直传
- 响应按 SSE 解析：`reasoning_content` → 推理块，`content` → 文本块，`tool_calls` 按 index 聚合；依据是否有工具调用给出 `tool-calls`
- `stream_options.include_usage` 打开，否则用量恒为 0；缓存命中从 `prompt_tokens` 里减出，避免与 `cacheReadTokens` 重复计费
- 只在目录声明了该档位时才发送 `reasoning_effort`：该网关对未知档位是拒绝而非忽略
- 图片经附件服务投影为 `image_url` data URL；读不到时降级为可见文字说明，绝不静默丢弃

## 已知限制

- 余额依赖网页控制台会话，平台若调整登录接口需相应更新
- 会话过期后需要重新登录一次（卡片会给出提示）
- 仅注册 Chat Completions 路由；`/v1/messages`、`/v1/embeddings`、JEV 决策与视频生成接口未接入

## 开发

修改宿主侧代码后，需在插件页把本插件**关闭再启用**（或重启 DSH）才会重载模块世代；仅重新安装不生效，因为包是按链接方式安装的。

## 许可

[MIT](LICENSE)
