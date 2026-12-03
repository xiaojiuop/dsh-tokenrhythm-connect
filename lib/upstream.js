/**
 * The TokenRhythm (基元律动) HTTP surface, in the two planes it actually has.
 *
 * The platform splits its API in two, and the split is the whole reason this
 * plugin exists:
 *
 * 1. **The model plane** — `https://tokenrhythm.studio/v1`, a standard
 *    OpenAI-compatible surface (`/models`, `/chat/completions`, `/messages`,
 *    `/embeddings`) authenticated with a platform API Key sent as
 *    `Authorization: Bearer sk_tr_…`.
 * 2. **The console plane** — `https://tokenrhythm.studio/api`, the web
 *    console's own JSON API. `/wallet/summary` is the only endpoint that knows
 *    the account's balance, and it authenticates a *web session token*, not an
 *    API Key: a key sent there answers `UNAUTHORIZED`. The token comes from
 *    `POST /api/auth/login` and expires, so the store keeps it and the card
 *    re-acquires it when the console answers 401.
 *
 * Both planes wrap their answers in `{ code, message, data }`, with `code: 0`
 * meaning success. This module is the only place that knows that.
 *
 * @module dsh-tokenrhythm-connect/upstream
 */

/** The public site origin. Every console path is relative to it. */
export const SITE_ORIGIN = 'https://tokenrhythm.studio'

/** The OpenAI-compatible API root. */
export const API_BASE = `${SITE_ORIGIN}/v1`

/** The web console's JSON API root. */
export const CONSOLE_BASE = `${SITE_ORIGIN}/api`

/** How long one console request may take before it is abandoned. */
const CONSOLE_TIMEOUT_MS = 20_000

/** How long the model-catalog read may take. */
const CATALOG_TIMEOUT_MS = 20_000

/** A plugin-side failure carrying a code the card can explain. */
export class TokenRhythmError extends Error {
  /**
   * @param {string} code Stable failure code.
   * @param {string} message Human-facing sentence.
   * @param {object} [details] Extra facts for the card.
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'TokenRhythmError'
    this.code = code
    this.details = details
  }
}

/** Strip token-like content from any message before it reaches the browser. */
export function safeMessage(error) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/\bsk_tr_[A-Za-z0-9_\-]+/gu, '[redacted key]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]')
    .replace(/(\b(?:token|code|password|account)=)[^&\s"]+/giu, '$1[redacted]')
    .slice(0, 400)
}

/** Read a JSON body, tolerating an empty or non-JSON answer. */
async function readJson(response) {
  const text = await response.text()
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return { code: 'NOT_JSON', message: text.slice(0, 200) }
  }
}

/** Unwrap the `{ code, message, data }` envelope every console route uses. */
function unwrap(payload, what) {
  if (payload === undefined) throw new TokenRhythmError('EMPTY_RESPONSE', `${what} returned no body`)
  if (typeof payload === 'object' && payload !== null && 'code' in payload) {
    const code = payload.code
    const ok = code === 0 || code === '0' || code === 'OK' || code === 'ok'
    if (!ok) {
      throw new TokenRhythmError(
        String(code),
        typeof payload.message === 'string' && payload.message !== '' ? payload.message : `${what} failed`,
        { traceId: typeof payload.traceId === 'string' ? payload.traceId : undefined },
      )
    }
    return payload.data
  }
  return payload
}

/** One console request, in console-plane terms. */
async function consoleRequest(path, options = {}) {
  const url = `${CONSOLE_BASE}${path}`
  const headers = { accept: 'application/json', origin: SITE_ORIGIN, referer: `${SITE_ORIGIN}/account`, ...options.headers ?? {} }
  const token = typeof options.token === 'string' ? options.token : ''
  if (token !== '') {
    headers.authorization = `Bearer ${token}`
    // The console double-purposes the session token as its CSRF token: a
    // state-changing request without it is refused with `CSRF_INVALID`.
    headers['x-csrf-token'] = token
  }
  if (typeof options.cookies === 'string' && options.cookies !== '') {
    headers.cookie = options.cookies
  }
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  let response
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? CONSOLE_TIMEOUT_MS),
    })
  } catch (error) {
    throw new TokenRhythmError('NETWORK', `cannot reach ${SITE_ORIGIN}: ${safeMessage(error)}`)
  }
  const payload = await readJson(response)
  if (response.status === 401) {
    throw new TokenRhythmError('UNAUTHORIZED', 'the console session is missing or has expired')
  }
  if (!response.ok && payload === undefined) {
    throw new TokenRhythmError(`HTTP_${response.status}`, `console answered HTTP ${response.status}`)
  }
  return unwrap(payload, path)
}

/**
 * Sign in to the console and return its session material.
 *
 * The platform's login answer is not one shape, and the web app itself treats
 * the token as optional — `...data.token ? { token: data.token } : {}` — which
 * means a real account may be issued its session as a cookie instead. Both are
 * captured here and replayed on later requests, so the card works either way.
 *
 * The password is used here and only here: it is never stored, never logged,
 * and never returned. What survives is what the platform issued.
 *
 * @param {string} account Phone number or email the account was registered with.
 * @param {string} password The account password.
 */
export async function consoleLogin(account, password) {
  let response
  try {
    response = await fetch(`${CONSOLE_BASE}/auth/login`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        origin: SITE_ORIGIN,
        referer: `${SITE_ORIGIN}/login`,
      },
      body: JSON.stringify({ account, password }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    throw new TokenRhythmError('NETWORK', `cannot reach ${SITE_ORIGIN}: ${safeMessage(error)}`)
  }
  const payload = await readJson(response)
  if (response.status === 401) {
    throw new TokenRhythmError('UNAUTHORIZED', '账号或密码不正确')
  }
  if (response.status === 429) {
    throw new TokenRhythmError('RATE_LIMITED', '登录请求过于频繁，请稍后再试')
  }
  const data = unwrap(payload, '/auth/login')
  const token = typeof data?.token === 'string' ? data.token : ''
  const cookies = readSetCookies(response)
  if (token === '' && cookies === '') {
    // Neither half of the session arrived: say exactly that, because the two
    // plausible fixes (wrong password vs. a changed sign-in flow) are different.
    throw new TokenRhythmError('NO_TOKEN', '登录已通过，但平台没有返回会话令牌或 Cookie')
  }
  // Only fields the card can display are kept: identity, never the credential.
  const user = data?.user ?? {}
  return {
    token,
    cookies,
    user: {
      ...typeof user.id === 'string' ? { id: user.id } : {},
      ...typeof user.name === 'string' ? { name: user.name } : {},
      ...typeof user.role === 'string' ? { role: user.role } : {},
      ...typeof user.status === 'string' ? { status: user.status } : {},
    },
  }
}

/**
 * The `Cookie` request header a response's `Set-Cookie` list implies.
 *
 * Only name=value pairs are kept; attributes (`Path`, `HttpOnly`, `Expires`…)
 * are not part of a request header. Distinct names are all preserved — a login
 * routinely sets several cookies at once, and keeping only the last would leave
 * the session half-formed. A repeated name keeps its latest value. A response
 * with no cookies yields ''.
 */
export function readSetCookies(response) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : []
  const pairs = new Map()
  for (const entry of list) {
    const pair = entry.split(';')[0]?.trim()
    if (pair === undefined || pair === '') continue
    const eq = pair.indexOf('=')
    if (eq <= 0) continue
    pairs.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
  return [...pairs].map(([name, value]) => `${name}=${value}`).join('; ')
}

/**
 * Read the account's wallet summary — the balance card's whole data source.
 *
 * Field names are the console's own; every money value is a decimal STRING in
 * CNY, which is kept as a string here and only formatted for display, so no
 * float rounding ever reaches a balance.
 *
 * @param {{ token: string, cookies: string }} session Console session material.
 */
export async function fetchWalletSummary(session) {
  const token = typeof session === 'string' ? session : session?.token ?? ''
  const cookies = typeof session === 'object' && session !== null ? session.cookies ?? '' : ''
  if (token === '' && cookies === '') {
    throw new TokenRhythmError('NO_SESSION', 'no console session is stored')
  }
  const data = await consoleRequest('/wallet/summary', { token, cookies })
  const money = name => (typeof data?.[name] === 'string' ? data[name] : undefined)
  const sum = (...values) => {
    const present = values.filter(value => value !== undefined)
    if (present.length === 0) return undefined
    const total = present.reduce((acc, value) => acc + (Number(value) || 0), 0)
    return total.toFixed(2)
  }
  const available = money('availableBalanceCny')
  const recharge = money('rechargeBalanceCny')
  const gift = money('giftAvailableCny')
  return {
    availableCny: available,
    // The console models the balance as recharge money plus gift money; it does
    // not always send an aggregate, and a card that shows only one of the two
    // understates what the account can spend.
    rechargeCny: recharge,
    giftCny: gift,
    giftLockedCny: money('giftLockedCny'),
    frozenCny: money('frozenBalanceCny'),
    debtCny: money('debtBalanceCny'),
    totalCny: available ?? sum(recharge, gift),
    currency: typeof data?.currency === 'string' ? data.currency : 'CNY',
    asOf: typeof data?.asOf === 'string' ? data.asOf : undefined,
    raw: data ?? null,
  }
}

/**
 * Read the public model catalog — no credential required.
 *
 * `GET /api/models` answers the platform's full roster with the facts a DSH
 * model picker needs: id, display name, context window, output cap, per-million
 * prices and capability flags. It is public, which is why the catalog is
 * available before the user has configured anything.
 */
export async function fetchPublicCatalog() {
  let response
  try {
    response = await fetch(`${CONSOLE_BASE}/models`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    })
  } catch (error) {
    throw new TokenRhythmError('NETWORK', `cannot reach ${SITE_ORIGIN}: ${safeMessage(error)}`)
  }
  const payload = await readJson(response)
  if (!response.ok && payload === undefined) {
    throw new TokenRhythmError(`HTTP_${response.status}`, `catalog answered HTTP ${response.status}`)
  }
  const rows = unwrap(payload, '/models')
  if (!Array.isArray(rows)) throw new TokenRhythmError('BAD_CATALOG', 'the catalog is not a list')
  return rows.map(normalizeCatalogRow).filter(row => row !== undefined)
}

/** Whether a catalog row can actually serve a DSH conversation. */
export function isUsableChatModel(row) {
  if (row.type !== 'chat') return false
  if (row.status !== undefined && row.status !== 'online') return false
  if (row.effectiveAvailable === false) return false
  // DSH drives Chat Completions with tools; a row that declares it cannot
  // stream, or cannot call tools, would fail mid-conversation rather than at
  // selection time, so it is not offered.
  const capabilities = row.capabilities ?? {}
  if (capabilities.openai === false) return false
  if (capabilities.tools === false) return false
  return true
}

/** Flatten one catalog row into what the adapter and the card need. */
export function normalizeCatalogRow(row) {
  if (row === null || typeof row !== 'object') return undefined
  const id = typeof row.id === 'string' ? row.id : undefined
  if (id === undefined || id === '') return undefined
  const capabilities = row.capabilities ?? {}
  const efforts = Array.isArray(row.reasoningSupportedEfforts)
    ? row.reasoningSupportedEfforts.filter(effort => typeof effort === 'string' && effort !== '')
    : []
  return {
    id,
    name: typeof row.name === 'string' && row.name !== '' ? row.name : id,
    type: typeof row.type === 'string' ? row.type : 'chat',
    status: typeof row.status === 'string' ? row.status : undefined,
    effectiveAvailable: row.effectiveAvailable !== false,
    capabilities: {
      openai: capabilities.openai !== false,
      anthropic: capabilities.anthropic === true,
      stream: capabilities.stream !== false,
      tools: capabilities.tools !== false,
      reasoning: capabilities.reasoning === true,
      vision: capabilities.vision === true,
      embeddings: capabilities.embeddings === true,
    },
    contextWindow: numberOr(row.contextWindow, 200_000),
    maxTokens: numberOr(row.maxOutputTokens, 32_768),
    supportsVision: row.supportsVision === true || capabilities.vision === true,
    supportsReasoning: row.supportsReasoning === true,
    reasoningMode: typeof row.reasoningMode === 'string' ? row.reasoningMode : undefined,
    efforts,
    inputPriceCny: priceString(row.effectiveInputPrice ?? row.inputPrice),
    outputPriceCny: priceString(row.effectiveOutputPrice ?? row.outputPrice),
    cacheReadPriceCny: priceString(row.effectiveCacheReadPrice ?? row.cacheReadPrice),
    billingUnit: numberOr(row.billingUnit, 1_000_000),
    currency: typeof row.currency === 'string' ? row.currency : 'CNY',
    providerName: typeof row.providerDisplayName === 'string' ? row.providerDisplayName : undefined,
  }
}

function numberOr(value, fallback) {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function priceString(value) {
  if (value === null || value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return parsed.toFixed(2)
}

/**
 * The per-million-token prices in the shape DSH's cost display expects.
 *
 * DSH counts cost in its own currency unit per million tokens, which for this
 * platform is CNY per million — exactly what the catalog publishes.
 */
export function costFor(row) {
  const unit = row.billingUnit > 0 ? row.billingUnit : 1_000_000
  const per = value => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? (parsed * 1_000_000) / unit : 0
  }
  return {
    input: per(row.inputPriceCny),
    output: per(row.outputPriceCny),
    cacheRead: per(row.cacheReadPriceCny),
    cacheWrite: 0,
  }
}
