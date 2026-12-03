/**
 * dsh-tokenrhythm-connect — host half.
 *
 * Registers a `tokenrhythm` LLM provider served by 基元律动 (TokenRhythm), and
 * the same-origin routes behind the settings card that shows the account
 * balance.
 *
 * Two planes, two credentials, and that split is the whole design:
 *
 * - Model requests use the platform API Key against `https://…/v1`, a plain
 *   OpenAI-compatible surface.
 * - The balance lives only in the web console (`/api/wallet/summary`), which
 *   authenticates a *console session token*, not an API Key. The card signs in
 *   once with the account's own credentials; the host does the exchange and
 *   stores only the token it received.
 *
 * Every card route is loopback-guarded and carries a per-process control key,
 * because loopback alone is not authentication: these routes write a credential
 * to disk.
 *
 * @module dsh-tokenrhythm-connect
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pluginDataDir, pluginStateDir } from './paths.js'
import { TokenRhythmCredentialStore, mergeCookies, readJsonFile, writeJsonAtomic } from './store.js'
import { TokenRhythmCatalog } from './catalog.js'
import { TokenRhythmAdapter, PROVIDER_ID } from './provider.js'
import {
  API_BASE,
  fetchPublicCatalog,
  fetchWalletSummary,
  consoleLogin,
  isUsableChatModel,
  safeMessage,
  SITE_ORIGIN,
} from './upstream.js'

export const name = 'llm-tokenrhythm'
export const inject = ['llm']

/** The version the card shows, read from the package manifest. */
const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()

/** How often the catalog and the balance are refreshed in the background. */
const REFRESH_MS = 5 * 60_000

/** Base path of this plugin's same-origin card routes. */
const ROUTE_BASE = '/plugins/dsh-tokenrhythm-connect'

/** Per-process control keys, minted once so a fiber hot-reload does not 403 the card. */
let processKeys
function controlKeys() {
  processKeys ??= {
    credentials: randomBytes(24).toString('hex'),
    models: randomBytes(24).toString('hex'),
    session: randomBytes(24).toString('hex'),
  }
  return processKeys
}

/**
 * The guard every state-changing card route shares: a loopback Host and Origin,
 * plus the in-process key the card receives with its status document.
 */
function routeGuard(req, key) {
  const host = req.headers.host
  if (typeof host !== 'string' || !/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(host)) return false
  const origin = req.headers.origin
  if (origin !== undefined && !/^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(String(origin))) return false
  const presented = req.headers['x-dsh-tokenrhythm-connect-key']
  if (typeof presented !== 'string') return false
  const a = Buffer.from(presented)
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Read a route body with a hard ceiling. */
async function readRouteBody(req, limit = 16_384) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > limit) return undefined
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The state this plugin's whole runtime shares. */
class TokenRhythmRuntime {
  constructor(options) {
    this.logger = options.logger
    this.dataDir = options.dataDir
    this.stateDir = options.stateDir
    this.onChange = options.onChange
    this.store = new TokenRhythmCredentialStore({ dataDir: this.dataDir })
    this.settings = readJsonFile(this.settingsPath()) ?? {}
    this.catalog = new TokenRhythmCatalog({
      disabledModels: Array.isArray(this.settings.disabledModels) ? this.settings.disabledModels : [],
    })
    this.catalogSource = 'fallback'
    this.catalogFetchedAtMs = undefined
    this.catalogError = undefined
    this.wallet = undefined
    this.walletError = undefined
    this.walletCheckedAtMs = undefined
    /**
     * Whether the console refused the stored session token.
     *
     * Kept apart from `walletError`: an expired session is a specific, fixable
     * state the card must offer "sign in again" for, while a transport failure
     * is not.
     */
    this.sessionExpired = false
  }

  settingsPath() {
    return join(this.dataDir, 'settings.json')
  }

  catalogPath() {
    return join(this.stateDir, 'catalog.json')
  }

  walletPath() {
    return join(this.stateDir, 'wallet.json')
  }

  saveSettings() {
    writeJsonAtomic(this.settingsPath(), {
      version: 1,
      disabledModels: this.catalog.disabledModels(),
    })
  }

  /** Seed from the last saved catalog so a restart serves the same roster. */
  seedFromSavedCatalog() {
    const saved = readJsonFile(this.catalogPath())
    if (!Array.isArray(saved?.rows) || saved.rows.length === 0) return
    this.catalog.set(saved.rows, 'saved', saved.fetchedAtMs)
    this.catalogSource = 'saved'
    this.catalogFetchedAtMs = saved.fetchedAtMs
  }

  /** Replay the last known balance so the card is not blank on a cold start. */
  seedFromSavedWallet() {
    const saved = readJsonFile(this.walletPath())
    if (saved?.wallet === undefined || saved.wallet === null) return
    this.wallet = saved.wallet
    this.walletCheckedAtMs = typeof saved.checkedAtMs === 'number' ? saved.checkedAtMs : undefined
  }

  /**
   * Refresh the model catalog.
   *
   * The public roster needs no credential, so a signed-out install still gets a
   * complete model list. Only chat models able to stream and call tools are
   * kept: the rest would fail mid-conversation instead of at selection.
   */
  async refreshCatalog() {
    try {
      const rows = await fetchPublicCatalog()
      const usable = rows.filter(isUsableChatModel)
      if (usable.length === 0) {
        this.catalogError = '平台没有返回可用的对话模型'
        return false
      }
      this.catalog.set(usable, 'live', Date.now())
      this.catalogSource = 'live'
      this.catalogFetchedAtMs = Date.now()
      this.catalogError = undefined
      writeJsonAtomic(this.catalogPath(), { version: 1, fetchedAtMs: this.catalogFetchedAtMs, rows: usable })
      this.onChange?.()
      return true
    } catch (error) {
      this.catalogError = safeMessage(error)
      this.logger?.warn?.('dsh-tokenrhythm-connect: catalog refresh failed', error)
      return false
    }
  }

  /**
   * Refresh the balance from the console.
   *
   * Never throws: a balance read must never be the thing that breaks the card.
   */
  async refreshWallet() {
    const session = this.store.session()
    if (session.token === '' && session.cookies === '') {
      this.wallet = undefined
      this.walletError = undefined
      this.sessionExpired = false
      this.walletCheckedAtMs = Date.now()
      return
    }
    try {
      this.wallet = await fetchWalletSummary(session)
      this.walletError = undefined
      this.sessionExpired = false
      this.walletCheckedAtMs = Date.now()
      writeJsonAtomic(this.walletPath(), { version: 1, checkedAtMs: this.walletCheckedAtMs, wallet: this.wallet })
    } catch (error) {
      const message = safeMessage(error)
      this.walletError = message
      this.sessionExpired = /expired|missing|UNAUTHORIZED/i.test(message)
      this.walletCheckedAtMs = Date.now()
    }
  }

  /**
   * Sign in to the console and keep only what the platform issued.
   *
   * The password is handed to `consoleLogin` and dropped: what is persisted is
   * the session material plus the account's display identity, never the
   * password.
   */
  async signIn(account, password) {
    const outcome = await consoleLogin(account, password)
    // The console may also rotate a cookie during the balance read, so the
    // stored header is merged rather than replaced: a session that needs both
    // a login cookie and a rotated one must not lose the first.
    this.store.patch({
      webToken: outcome.token,
      webCookies: mergeCookies('', outcome.cookies),
      webUser: outcome.user,
    })
    this.sessionExpired = false
    await this.refreshWallet()
    this.onChange?.()
    return { user: outcome.user, hasToken: outcome.token !== '', hasCookies: outcome.cookies !== '' }
  }

  /** The status document contribution the card renders. */
  status() {
    const credentials = this.store.status()
    const disabled = this.catalog.disabledModels()
    const models = this.catalog.all().map(row => ({
      id: row.id,
      name: row.name,
      contextWindow: row.contextWindow,
      maxTokens: row.maxTokens,
      supportsVision: row.supportsVision === true,
      supportsReasoning: row.supportsReasoning === true,
      efforts: row.efforts ?? [],
      inputPriceCny: row.inputPriceCny ?? null,
      outputPriceCny: row.outputPriceCny ?? null,
      providerName: row.providerName ?? null,
      enabled: !disabled.includes(row.id),
    }))
    return {
      provider: PROVIDER_ID,
      displayName: '基元律动',
      siteOrigin: SITE_ORIGIN,
      credentials,
      catalog: {
        source: this.catalogSource,
        fetchedAt: this.catalogFetchedAtMs ?? null,
        error: this.catalogError ?? null,
        models,
      },
      wallet: {
        value: this.wallet ?? null,
        error: this.walletError ?? null,
        sessionExpired: this.sessionExpired,
        checkedAtMs: this.walletCheckedAtMs ?? null,
      },
    }
  }
}

/**
 * Start the provider and its card routes.
 *
 * Registration happens synchronously, before any await: a headless host starts
 * its first turn the moment the fiber is ready and does not await an async
 * setup continuation, so an adapter registered after an `await` loses the race.
 */
export async function apply(ctx, config = {}) {
  const dataDir = pluginDataDir()
  const stateDir = pluginStateDir()
  const { credentials: credentialsKey, models: modelsKey, session: sessionKey } = controlKeys()

  let runtime
  const refresh = () => ctx.emit('llm/adapters-updated')

  runtime = new TokenRhythmRuntime({
    logger: ctx.logger,
    dataDir,
    stateDir,
    onChange: refresh,
  })
  runtime.seedFromSavedCatalog()
  runtime.seedFromSavedWallet()

  const adapter = new TokenRhythmAdapter({
    catalog: runtime.catalog,
    resolveApiKey: () => runtime.store.read().apiKey,
    // Lazy lookup: a headless host without the attachment service still starts,
    // and a request carrying an image degrades to visible text rather than
    // failing plugin startup.
    resolveAttachments: () => ctx.get('attachments'),
  })

  const disposers = []
  try {
    disposers.push(ctx.llm.registerAdapter([PROVIDER_ID], adapter))
  } catch (error) {
    ctx.logger?.error?.('dsh-tokenrhythm-connect: registerAdapter failed', error)
  }
  try {
    disposers.push(ctx.llm.registerConfigurableProviders([{
      provider: PROVIDER_ID,
      displayName: '基元律动',
      settingsNs: ctx.fiber?.entry?.options?.id ?? PROVIDER_ID,
      settingsPath: [],
      // The platform is a public gateway this plugin declares itself, not a
      // route pi-ai's installed catalog ships: `declared: true` is what makes a
      // configuration surface treat it as user-added instead of looking for
      // catalog metadata that does not exist.
      declared: true,
      defaultBaseURL: API_BASE,
    }]))
  } catch (error) {
    ctx.logger?.error?.('dsh-tokenrhythm-connect: registerConfigurableProviders failed', error)
  }
  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // A disposer that throws must not stop the others.
      }
    }
  })

  // The first refresh runs in the background: the card renders from the saved
  // roster and the last balance while these land.
  void runtime.refreshCatalog().then(() => refresh())
  void runtime.refreshWallet()
  ctx.effect(() => {
    const timer = setInterval(() => {
      void runtime.refreshCatalog().then(() => refresh())
      void runtime.refreshWallet()
    }, REFRESH_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  })

  //#region card routes
  const json = (res, status, body) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }

  const loopbackOnly = (req, res) => {
    const host = req.headers.host
    if (typeof host !== 'string' || !/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(host)) {
      res.statusCode = 403
      res.end()
      return false
    }
    const origin = req.headers.origin
    if (origin !== undefined && !/^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(String(origin))) {
      res.statusCode = 403
      res.end()
      return false
    }
    return true
  }

  const statusHandler = (req, res) => {
    if (req.method !== 'GET') {
      res.statusCode = 405
      res.end()
      return
    }
    if (!loopbackOnly(req, res)) return
    json(res, 200, {
      status: 'ok',
      version: PLUGIN_VERSION,
      ...runtime.status(),
      credentialsKey,
      modelsKey,
      sessionKey,
    })
  }

  /** Save or clear the API Key, sign in or out of the console, refresh the balance. */
  const credentialsHandler = async (req, res) => {
    if (req.method !== 'POST' || !routeGuard(req, credentialsKey)) {
      res.statusCode = req.method === 'POST' ? 403 : 405
      res.end()
      return
    }
    const text = await readRouteBody(req)
    let action
    try {
      action = JSON.parse(text ?? '')
    } catch {
      res.statusCode = 400
      res.end()
      return
    }
    try {
      if (action?.action === 'set-key') {
        const key = typeof action.apiKey === 'string' ? action.apiKey.trim() : ''
        if (!key.startsWith('sk_tr_')) {
          json(res, 200, { ok: false, error: 'API Key 应以 sk_tr_ 开头' })
          return
        }
        runtime.store.patch({ apiKey: key })
        refresh()
        json(res, 200, { ok: true })
        return
      }
      if (action?.action === 'clear-key') {
        runtime.store.patch({ apiKey: '' })
        refresh()
        json(res, 200, { ok: true })
        return
      }
      if (action?.action === 'sign-in') {
        const account = typeof action.account === 'string' ? action.account.trim() : ''
        const password = typeof action.password === 'string' ? action.password : ''
        if (account === '' || password === '') {
          json(res, 200, { ok: false, error: '请填写账号和密码' })
          return
        }
        const outcome = await runtime.signIn(account, password)
        // A sign-in that produced no session and no readable balance is a
        // failure the card must explain, not a silent "ok" beside a dash.
        if (runtime.sessionExpired) {
          json(res, 200, {
            ok: false,
            error: `登录成功，但读取余额失败：${runtime.walletError ?? '未知原因'}`,
            ...outcome,
          })
          return
        }
        json(res, 200, { ok: true, ...outcome })
        return
      }
      if (action?.action === 'sign-out') {
        runtime.store.patch({ webToken: '', webCookies: '', webUser: undefined })
        runtime.wallet = undefined
        runtime.walletError = undefined
        runtime.sessionExpired = false
        refresh()
        json(res, 200, { ok: true })
        return
      }
      if (action?.action === 'refresh-balance') {
        await runtime.refreshWallet()
        json(res, 200, { ok: true, wallet: runtime.status().wallet })
        return
      }
      res.statusCode = 400
      res.end()
    } catch (error) {
      // 200 with `ok: false`: the card shows the reason, and a transport-level
      // status would surface as a generic failure with no explanation.
      json(res, 200, { ok: false, error: safeMessage(error) })
    }
  }

  /** Model switches and a manual catalog refresh. */
  const modelsHandler = async (req, res) => {
    if (req.method !== 'POST' || !routeGuard(req, modelsKey)) {
      res.statusCode = req.method === 'POST' ? 403 : 405
      res.end()
      return
    }
    const text = await readRouteBody(req)
    let action
    try {
      action = JSON.parse(text ?? '')
    } catch {
      res.statusCode = 400
      res.end()
      return
    }
    if (action?.action === 'set-model' && typeof action.model === 'string' && typeof action.enabled === 'boolean') {
      // One model, one new state. The card never sends a list derived from a
      // page snapshot: a stale complement would disable every model but the one
      // clicked.
      const known = new Set(runtime.catalog.all().map(row => row.id))
      if (!known.has(action.model)) {
        res.statusCode = 400
        res.end()
        return
      }
      const next = new Set(runtime.catalog.disabledModels())
      if (action.enabled) next.delete(action.model)
      else next.add(action.model)
      runtime.catalog.setDisabledModels([...next])
      runtime.saveSettings()
      refresh()
      res.statusCode = 204
      res.end()
      return
    }
    if (action?.action === 'set-all' && typeof action.enabled === 'boolean') {
      const list = action.enabled ? [] : runtime.catalog.all().map(row => row.id)
      runtime.catalog.setDisabledModels(list)
      runtime.saveSettings()
      refresh()
      res.statusCode = 204
      res.end()
      return
    }
    if (action?.action === 'refresh') {
      await runtime.refreshCatalog()
      await runtime.refreshWallet()
      refresh()
      res.statusCode = 204
      res.end()
      return
    }
    res.statusCode = 400
    res.end()
  }

  /** A session probe: does the stored console token still work. */
  const sessionHandler = async (req, res) => {
    if (req.method !== 'POST' || !routeGuard(req, sessionKey)) {
      res.statusCode = req.method === 'POST' ? 403 : 405
      res.end()
      return
    }
    await runtime.refreshWallet()
    json(res, 200, { ok: !runtime.sessionExpired, wallet: runtime.status().wallet })
  }
  //#endregion

  // Card routes on the host web server, same-origin for the browser half.
  // Deferred injection: a headless host without `webServer` never runs this
  // callback, and the model channel keeps working.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const a = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/status`, handler: statusHandler })
      const b = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/credentials`, handler: credentialsHandler })
      const c = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/models`, handler: modelsHandler })
      const d = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/session`, handler: sessionHandler })
      return () => {
        a()
        b()
        c()
        d()
      }
    }, 'dsh-tokenrhythm-connect: web routes')
  })
}

export default { name, inject, apply }

// Internal surfaces exported for tests.
export { TokenRhythmRuntime, controlKeys, routeGuard, safeMessage }
