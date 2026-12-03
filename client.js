/**
 * dsh-tokenrhythm-connect — browser half.
 *
 * One settings page: the account balance card, the API Key, and the model
 * switches. The card is the point of the plugin — DSH has no way to ask a
 * provider "how much credit is left", so the balance has to come from the
 * platform's own console, and this is where it is shown.
 *
 * All reads and writes go through the host's same-origin routes; the browser
 * never holds the session token or the API key, only a masked preview.
 */
window.__ModuleLoader__.load({
  id: 'dsh-tokenrhythm-connect',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    /** Host routes (literal here and in the host half: the two halves build independently). */
    const BASE = '/plugins/dsh-tokenrhythm-connect'
    const STATUS_PATH = `${BASE}/status`
    const CREDENTIALS_PATH = `${BASE}/credentials`
    const MODELS_PATH = `${BASE}/models`
    const SESSION_PATH = `${BASE}/session`

    const zh = {
      title: '基元律动',
      subtitle: '接入基元律动（TokenRhythm）多模型，并在此查看账户余额。',
      balance: '账户余额',
      available: '可用额度',
      recharge: '充值余额',
      gift: '赠送余额',
      giftLocked: '赠送冻结',
      frozen: '冻结额度',
      debt: '欠费',
      unknown: '—',
      noSession: '未登录网页端',
      sessionExpired: '登录状态已过期',
      signInTitle: '登录查看余额',
      signInHint: '余额只存在于基元律动网页端，需要用账号密码换取一次会话。密码只在主机侧用于换取会话，不会被保存；平台下发的是令牌还是 Cookie 都能处理。',
      account: '账号（手机号或邮箱）',
      password: '密码',
      signIn: '登录',
      signOut: '退出登录',
      signingIn: '登录中…',
      refreshBalance: '刷新余额',
      refreshedAt: '更新于',
      balanceError: '余额读取失败：',
      apiKey: 'API Key',
      apiKeyHint: '在基元律动用户中心创建，形如 sk_tr_…。用于模型调用，不用于读取余额。',
      apiKeySave: '保存',
      apiKeyClear: '清除',
      apiKeyConfigured: '已配置',
      apiKeyMissing: '未配置',
      models: '模型',
      modelsHint: '关闭的模型不会出现在模型选择器里。',
      catalogLive: '实时目录',
      catalogSaved: '上次保存的目录',
      catalogFallback: '内置目录',
      catalogError: '目录刷新失败：',
      refreshCatalog: '刷新目录',
      enableAll: '全部开启',
      disableAll: '全部关闭',
      search: '搜索模型 / ID',
      ctxTag: '上下文',
      visionTag: '图片',
      reasoningTag: '推理',
      failed: '操作失败',
      loadFailed: '无法读取连接器状态',
      retry: '重试',
      openConsole: '打开用户中心',
      count: '个模型',
    }
    const en = {
      title: 'TokenRhythm',
      subtitle: 'TokenRhythm models in DSH, with the account balance on this card.',
      balance: 'Account balance',
      available: 'Available',
      recharge: 'Recharged',
      gift: 'Gift credit',
      giftLocked: 'Gift locked',
      frozen: 'Frozen',
      debt: 'Debt',
      unknown: '—',
      noSession: 'Not signed in to the console',
      sessionExpired: 'The console session expired',
      signInTitle: 'Sign in to see the balance',
      signInHint: 'The balance only exists in the TokenRhythm web console and needs a session. The password is exchanged for that session on the host and never stored; both a bearer token and a cookie session are handled.',
      account: 'Account (phone or email)',
      password: 'Password',
      signIn: 'Sign in',
      signOut: 'Sign out',
      signingIn: 'Signing in…',
      refreshBalance: 'Refresh balance',
      refreshedAt: 'Updated',
      balanceError: 'Balance read failed: ',
      apiKey: 'API Key',
      apiKeyHint: 'Created in the TokenRhythm console, shaped like sk_tr_…. Used for model calls, not for the balance.',
      apiKeySave: 'Save',
      apiKeyClear: 'Clear',
      apiKeyConfigured: 'configured',
      apiKeyMissing: 'not configured',
      models: 'Models',
      modelsHint: 'A disabled model does not appear in the model picker.',
      catalogLive: 'live catalog',
      catalogSaved: 'saved catalog',
      catalogFallback: 'built-in catalog',
      catalogError: 'Catalog refresh failed: ',
      refreshCatalog: 'Refresh catalog',
      enableAll: 'Enable all',
      disableAll: 'Disable all',
      search: 'Search models / id',
      ctxTag: 'ctx',
      visionTag: 'image',
      reasoningTag: 'thinking',
      failed: 'Failed',
      loadFailed: 'Cannot read the connector status',
      retry: 'Retry',
      openConsole: 'Open console',
      count: 'models',
    }
    const L = typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? zh : en

    const css = `
      .tr-card{border:.5px solid var(--dsw-alias-border-l2,#dedee3);border-radius:var(--dsw-radius-panel,12px);background:var(--dsw-alias-bg-layer-1,#fff);overflow:visible}
      .tr-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:14px 16px;border-bottom:.5px solid var(--dsw-alias-border-l1,#ececf0)}
      .tr-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary,#1b1b1f)}
      .tr-sub{color:var(--dsw-alias-label-secondary,#74747c);font-size:12px;margin-top:2px}
      .tr-badge{font-size:11px;padding:1px 7px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2,#dedee3);color:var(--dsw-alias-label-secondary,#74747c);white-space:nowrap}
      .tr-badge.ok{color:var(--dsw-alias-state-success-primary,#1a7f37);border-color:currentColor}
      .tr-badge.warn{color:var(--dsw-alias-state-warn-primary,#9a6700);border-color:currentColor}
      .tr-badge.err{color:var(--dsw-alias-state-error-primary,#cf222e);border-color:currentColor}
      .tr-body{padding:14px 16px;display:flex;flex-direction:column;gap:14px}
      .tr-balance{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap}
      .tr-amount{font-size:30px;font-weight:600;letter-spacing:-.02em;line-height:1.15;color:var(--dsw-alias-label-primary,#1b1b1f);font-variant-numeric:tabular-nums;white-space:normal;overflow-wrap:anywhere;max-width:100%}
      .tr-currency{font-size:14px;color:var(--dsw-alias-label-secondary,#74747c);margin-bottom:4px}
      .tr-balance-label{font-size:12px;color:var(--dsw-alias-label-secondary,#74747c)}
      .tr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
      .tr-cell{border:.5px solid var(--dsw-alias-border-l1,#ececf0);border-radius:var(--dsw-radius-md,8px);padding:8px 10px;background:var(--dsw-alias-bg-layer-2,#fafafb);min-width:0}
      .tr-cell-name{font-size:11px;color:var(--dsw-alias-label-secondary,#74747c)}
      .tr-cell-value{font-size:14px;margin-top:2px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,#1b1b1f);overflow-wrap:anywhere}
      .tr-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .tr-row.between{justify-content:space-between}
      .tr-label{font-size:12px;color:var(--dsw-alias-label-secondary,#74747c)}
      .tr-input{flex:1;min-width:120px;padding:6px 9px;font:inherit;font-size:13px;color:inherit;background:var(--dsw-alias-bg-base,#fff);border:.5px solid var(--dsw-alias-border-l2,#dedee3);border-radius:var(--dsw-radius-md,8px);outline:none}
      .tr-input:focus{border-color:var(--dsw-alias-brand-primary,#4d6bfe)}
      .tr-button{font:inherit;font-size:12px;padding:5px 11px;border-radius:var(--dsw-radius-md,8px);border:.5px solid var(--dsw-alias-border-l2,#dedee3);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1b1b1f);cursor:pointer}
      .tr-button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f4f4f6)}
      .tr-button.primary{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:transparent;color:#fff}
      .tr-button.primary:hover:not(:disabled){opacity:.9;background:var(--dsw-alias-brand-primary,#4d6bfe)}
      .tr-button:disabled{opacity:.5;cursor:default}
      .tr-note{font-size:12px;color:var(--dsw-alias-label-secondary,#74747c);line-height:1.55}
      .tr-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#cf222e);line-height:1.55}
      .tr-ok{font-size:12px;color:var(--dsw-alias-state-success-primary,#1a7f37)}
      .tr-divider{height:.5px;background:var(--dsw-alias-border-l1,#ececf0)}
      .tr-models{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto}
      .tr-model{display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:.5px solid var(--dsw-alias-border-l1,#f2f2f5)}
      .tr-model:last-child{border-bottom:0}
      .tr-model-name{font-size:13px;color:var(--dsw-alias-label-primary,#1b1b1f)}
      .tr-model-id{font-size:11px;color:var(--dsw-alias-label-secondary,#74747c)}
      .tr-model-meta{margin-left:auto;display:flex;gap:5px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
      .tr-money{font-variant-numeric:tabular-nums}
    `

    /**
     * The card's fetched state.
     *
     * One status poll drives everything, and every write re-reads it: the
     * balance and the catalog belong to the account, so serving the previous
     * answer after a change would be a lie the card cannot detect.
     */
    function useStatus() {
      const [status, setStatus] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const mounted = React.useRef(true)
      React.useEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
        }
      }, [])
      const load = React.useCallback(async () => {
        try {
          const res = await fetch(STATUS_PATH, { headers: { accept: 'application/json' } })
          if (!res.ok) throw new Error(String(res.status))
          const body = await res.json()
          if (!mounted.current) return
          setStatus(body)
          setError(null)
        } catch (cause) {
          if (!mounted.current) return
          setError(String(cause?.message ?? cause))
        } finally {
          if (mounted.current) setLoading(false)
        }
      }, [])
      React.useEffect(() => {
        void load()
      }, [load])
      return { status, error, loading, load }
    }

    const money = (value) => (typeof value === 'string' && value !== '' ? value : undefined)

    /**
     * Format one balance for display.
     *
     * The platform sends money as a decimal STRING with eight places
     * (`14.08841663`), which is precise but unreadable on a card, and its raw
     * zeros (`0.00000000`) read as noise. Two decimals is what a currency
     * balance means to a person, and thousands separators keep a large balance
     * legible. The value itself is never re-rounded for any calculation — this
     * only decides what the card prints.
     */
    const formatMoney = (value) => {
      if (money(value) === undefined) return undefined
      const parsed = Number(value)
      if (!Number.isFinite(parsed)) return value
      return parsed.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    }

    /** One small labelled figure (充值余额 / 赠送余额 / 冻结). */
    function cell(name, value) {
      return h('div', { className: 'tr-cell', key: name },
        h('div', { className: 'tr-cell-name' }, name),
        h('div', { className: 'tr-cell-value tr-money' },
          formatMoney(value) === undefined ? L.unknown : `¥ ${formatMoney(value)}`))
    }

    /** The balance block: amount, breakdown, and the console sign-in. */
    function BalanceCard(props) {
      const { status, busy, post } = props
      const wallet = status?.wallet ?? {}
      const value = wallet.value ?? null
      const credentials = status?.credentials ?? {}
      const [account, setAccount] = React.useState('')
      const [password, setPassword] = React.useState('')

      const signedIn = credentials.webTokenConfigured === true
      const available = value?.availableCny ?? value?.totalCny

      return h('section', { className: 'tr-card' },
        h('div', { className: 'tr-head' },
          h('div', null,
            h('div', { className: 'tr-title' }, L.title),
            h('div', { className: 'tr-sub' }, L.subtitle)),
          h('span', {
            className: `tr-badge ${wallet.sessionExpired ? 'err' : signedIn ? 'ok' : 'warn'}`,
          }, wallet.sessionExpired ? L.sessionExpired : signedIn ? L.apiKeyConfigured : L.noSession)),

        h('div', { className: 'tr-body' },
          // The headline figure. Shown even with no session, as a dash, so the
          // card never silently loses its main number.
          h('div', null,
            h('div', { className: 'tr-balance-label' }, L.balance),
            h('div', { className: 'tr-balance' },
              h('span', { className: 'tr-amount' },
                formatMoney(available) === undefined ? L.unknown : `¥ ${formatMoney(available)}`),
              h('span', { className: 'tr-currency' }, value?.currency ?? 'CNY'))),

          value === null ? null : h('div', { className: 'tr-grid' },
            cell(L.recharge, value.rechargeCny),
            cell(L.gift, value.giftCny),
            value.frozenCny === undefined ? null : cell(L.frozen, value.frozenCny),
            value.debtCny === undefined ? null : cell(L.debt, value.debtCny)),

          wallet.error ? h('div', { className: 'tr-error' }, `${L.balanceError}${wallet.error}`) : null,
          wallet.checkedAtMs ? h('div', { className: 'tr-note' },
            `${L.refreshedAt} ${new Date(wallet.checkedAtMs).toLocaleString()}`) : null,

          h('div', { className: 'tr-row' },
            h('button', {
              type: 'button',
              className: 'tr-button',
              disabled: busy,
              onClick: () => void post('credentials', { action: 'refresh-balance' }, status?.credentialsKey),
            }, L.refreshBalance),
            signedIn ? h('button', {
              type: 'button',
              className: 'tr-button',
              disabled: busy,
              onClick: () => void post('credentials', { action: 'sign-out' }, status?.credentialsKey),
            }, L.signOut) : null,
            h('a', {
              className: 'tr-button',
              href: `${status?.siteOrigin ?? 'https://tokenrhythm.studio'}/account`,
              target: '_blank',
              rel: 'noreferrer',
            }, L.openConsole)),

          // Sign-in is a form, not a redirect: the platform's console has no
          // device-authorization flow, so the only way to a session token is the
          // account's own password, exchanged once on the host.
          signedIn ? null : h('div', null,
            h('div', { className: 'tr-divider', style: { margin: '2px 0 12px' } }),
            h('div', { className: 'tr-label', style: { marginBottom: 6 } }, L.signInTitle),
            h('div', { className: 'tr-note', style: { marginBottom: 8 } }, L.signInHint),
            h('div', { className: 'tr-row' },
              h('input', {
                className: 'tr-input',
                placeholder: L.account,
                value: account,
                autoComplete: 'username',
                onChange: (e) => setAccount(e.target.value),
              }),
              h('input', {
                className: 'tr-input',
                placeholder: L.password,
                type: 'password',
                value: password,
                autoComplete: 'current-password',
                onChange: (e) => setPassword(e.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'tr-button primary',
                disabled: busy || account === '' || password === '',
                onClick: async () => {
                  const ok = await post('credentials', { action: 'sign-in', account, password }, status?.credentialsKey)
                  // Clear the password whether or not it worked: a retry should
                  // be a fresh decision, not a stale secret left in the DOM.
                  setPassword('')
                  if (ok) setAccount('')
                },
              }, busy ? L.signingIn : L.signIn)))),
      )
    }

    /** The API Key block: masked preview, set, clear. */
    function KeyCard(props) {
      const { status, busy, post } = props
      const credentials = status?.credentials ?? {}
      const [draft, setDraft] = React.useState('')
      return h('section', { className: 'tr-card' },
        h('div', { className: 'tr-head' },
          h('div', null,
            h('div', { className: 'tr-title' }, L.apiKey),
            h('div', { className: 'tr-sub' }, L.apiKeyHint)),
          h('span', { className: `tr-badge ${credentials.apiKeyConfigured ? 'ok' : 'warn'}` },
            credentials.apiKeyConfigured ? L.apiKeyConfigured : L.apiKeyMissing)),
        h('div', { className: 'tr-body' },
          h('div', { className: 'tr-row' },
            h('input', {
              className: 'tr-input',
              placeholder: credentials.apiKeyMasked === '' ? 'sk_tr_…' : credentials.apiKeyMasked,
              value: draft,
              spellCheck: false,
              onChange: (e) => setDraft(e.target.value),
            }),
            h('button', {
              type: 'button',
              className: 'tr-button primary',
              disabled: busy || draft.trim() === '',
              onClick: async () => {
                const ok = await post('credentials', { action: 'set-key', apiKey: draft.trim() }, status?.credentialsKey)
                if (ok) setDraft('')
              },
            }, L.apiKeySave),
            h('button', {
              type: 'button',
              className: 'tr-button',
              disabled: busy || !credentials.apiKeyConfigured,
              onClick: () => void post('credentials', { action: 'clear-key' }, status?.credentialsKey),
            }, L.apiKeyClear))))
    }

    /** The model roster: what the picker will offer, with per-model switches. */
    function ModelsCard(props) {
      const { status, busy, post } = props
      const catalog = status?.catalog ?? {}
      const models = Array.isArray(catalog.models) ? catalog.models : []
      const [query, setQuery] = React.useState('')
      const needle = query.trim().toLowerCase()
      const shown = needle === ''
        ? models
        : models.filter(m => m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))
      const sourceLabel = catalog.source === 'live'
        ? L.catalogLive
        : catalog.source === 'saved' ? L.catalogSaved : L.catalogFallback
      return h('section', { className: 'tr-card' },
        h('div', { className: 'tr-head' },
          h('div', null,
            h('div', { className: 'tr-title' }, L.models),
            h('div', { className: 'tr-sub' }, L.modelsHint)),
          h('span', { className: 'tr-badge' }, `${models.length} ${L.count} · ${sourceLabel}`)),
        h('div', { className: 'tr-body' },
          catalog.error ? h('div', { className: 'tr-error' }, `${L.catalogError}${catalog.error}`) : null,
          h('div', { className: 'tr-row' },
            h('input', {
              className: 'tr-input',
              placeholder: L.search,
              value: query,
              onChange: (e) => setQuery(e.target.value),
            }),
            h('button', {
              type: 'button',
              className: 'tr-button',
              disabled: busy,
              onClick: () => void post('models', { action: 'refresh' }, status?.modelsKey),
            }, L.refreshCatalog),
            h('button', {
              type: 'button',
              className: 'tr-button',
              disabled: busy,
              onClick: () => void post('models', { action: 'set-all', enabled: true }, status?.modelsKey),
            }, L.enableAll),
            h('button', {
              type: 'button',
              className: 'tr-button',
              disabled: busy,
              onClick: () => void post('models', { action: 'set-all', enabled: false }, status?.modelsKey),
            }, L.disableAll)),
          h('div', { className: 'tr-models' },
            shown.length === 0
              ? h('div', { className: 'tr-note' }, L.unknown)
              : shown.map(m => h('div', { className: 'tr-model', key: m.id },
                h('input', {
                  type: 'checkbox',
                  checked: m.enabled === true,
                  onChange: (e) => void post('models', { action: 'set-model', model: m.id, enabled: e.target.checked }, status?.modelsKey),
                }),
                h('span', null,
                  h('div', { className: 'tr-model-name' }, m.name),
                  h('div', { className: 'tr-model-id' }, m.id)),
                h('div', { className: 'tr-model-meta' },
                  m.inputPriceCny === null && m.outputPriceCny === null ? null : h('span', { className: 'tr-badge tr-money' },
                    `¥${m.inputPriceCny ?? '?'} / ¥${m.outputPriceCny ?? '?'}`),
                  m.contextWindow ? h('span', { className: 'tr-badge' }, `${L.ctxTag} ${Math.round(m.contextWindow / 1000)}K`) : null,
                  m.supportsVision ? h('span', { className: 'tr-badge' }, L.visionTag) : null,
                  m.supportsReasoning && Array.isArray(m.efforts) && m.efforts.length > 0
                    ? h('span', { className: 'tr-badge' }, `${L.reasoningTag} ${m.efforts.join('/')}`)
                    : null))))))
    }

    /** The whole settings page. */
    function TokenRhythmPage() {
      const { status, error, loading, load } = useStatus()
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState(null)

      const post = React.useCallback(async (which, body, key) => {
        setBusy(true)
        setNotice(null)
        const path = which === 'credentials' ? CREDENTIALS_PATH : which === 'models' ? MODELS_PATH : SESSION_PATH
        try {
          const res = await fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-tokenrhythm-connect-key': key ?? '' },
            body: JSON.stringify(body),
          })
          if (!res.ok) throw new Error(String(res.status))
          const payload = res.status === 204 ? { ok: true } : await res.json().catch(() => ({ ok: true }))
          if (payload?.ok === false) setNotice(payload.error ?? L.failed)
          await load()
          return payload?.ok !== false
        } catch {
          setNotice(L.failed)
          return false
        } finally {
          setBusy(false)
        }
      }, [load])

      if (loading && status === null) {
        return h('div', { className: 'tr-note' }, '…')
      }
      if (status === null) {
        return h('div', null,
          h('div', { className: 'tr-error' }, `${L.loadFailed}${error === null ? '' : ` (${error})`}`),
          h('button', { type: 'button', className: 'tr-button', onClick: () => void load() }, L.retry))
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('style', null, css),
        notice ? h('div', { className: 'tr-error' }, notice) : null,
        h(BalanceCard, { status, busy, post }),
        h(KeyCard, { status, busy, post }),
        h(ModelsCard, { status, busy, post }))
    }

    /**
     * Join the settings navigation with our own entry.
     *
     * The id is our own, so the entry sits beside the shipped sections rather
     * than replacing one; the label is a thunk, so the active locale is re-read
     * on every projection without re-registering.
     */
    const SECTION_SLOT = 'settings.section'
    const SECTION_ID = 'tokenrhythm'
    const SECTION_ORDER = 60

    const inject = ['slots']

    function apply(ctx) {
      // `inject` on the target slot, not a bare `register`: a slot's entries and
      // its declaration live and die together, so a page that re-declares
      // `settings.section` disposes this entry — injecting re-fires and
      // re-registers it, where a bare register would silently leave the page
      // missing until the browser is reloaded.
      ctx.slots.inject(SECTION_SLOT, () => ctx.slots.register({
        name: SECTION_SLOT,
        id: SECTION_ID,
        order: SECTION_ORDER,
        label: () => (typeof navigator !== 'undefined' && /^zh/i.test(navigator.language || '') ? zh.title : en.title),
      }, () => h(TokenRhythmPage)))
    }

    return { inject, apply }
  },
})
