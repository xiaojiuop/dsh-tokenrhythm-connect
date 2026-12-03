/**
 * The two secrets this plugin owns, and the small JSON helpers around them.
 *
 * Both live in ONE file under the plugin's data directory, written atomically:
 *
 * - `apiKey`  — the platform API Key (`sk_tr_…`). It authenticates every model
 *   request through the `/v1` OpenAI-compatible endpoint.
 * - `webToken` — the web-console session token. Only the wallet summary route
 *   accepts it, so it is what makes the balance card work. It is obtained by
 *   the card's own sign-in form: the password is used once, on the host, to
 *   exchange for a token, and is never written anywhere.
 *
 * File mode 0600 and atomic rename: a half-written credential file would
 * otherwise look like "signed out" with a working key behind it.
 *
 * @module dsh-tokenrhythm-connect/store
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Read a JSON file, or undefined when it is missing or unparsable. */
export function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** Write a JSON file atomically, creating parents, readable only by the owner. */
export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, undefined, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    // A filesystem without POSIX modes (or a Windows ACL file) is fine.
  }
}

/** The credential document this plugin persists. */
export class TokenRhythmCredentialStore {
  /**
   * @param {object} options
   * @param {string} options.dataDir The plugin's data directory.
   */
  constructor(options) {
    this.path = join(options.dataDir, 'credentials.json')
  }

  /** The whole stored document, normalized. */
  read() {
    const raw = readJsonFile(this.path)
    return {
      apiKey: typeof raw?.apiKey === 'string' ? raw.apiKey : '',
      webToken: typeof raw?.webToken === 'string' ? raw.webToken : '',
      webCookies: typeof raw?.webCookies === 'string' ? raw.webCookies : '',
      webUser: typeof raw?.webUser === 'object' && raw.webUser !== null ? raw.webUser : undefined,
      savedAtMs: typeof raw?.savedAtMs === 'number' ? raw.savedAtMs : undefined,
    }
  }

  /** Replace fields, keeping the others. An empty string clears a field. */
  patch(fields) {
    const next = { ...this.read(), ...fields, savedAtMs: Date.now() }
    writeJsonAtomic(this.path, {
      version: 1,
      apiKey: next.apiKey,
      webToken: next.webToken,
      webCookies: next.webCookies,
      ...next.webUser === undefined ? {} : { webUser: next.webUser },
      savedAtMs: next.savedAtMs,
    })
    return this.read()
  }

  /** The console session in the shape the upstream calls take. */
  session() {
    const current = this.read()
    return { token: current.webToken, cookies: current.webCookies }
  }

  /** Forget everything: the API key and both halves of the console session. */
  clear() {
    writeJsonAtomic(this.path, { version: 1, apiKey: '', webToken: '', webCookies: '' })
    return this.read()
  }

  /**
   * What the card may know about the stored secrets.
   *
   * A masked preview only: the full key never travels back to the browser,
   * because the card has no use for it and a rendered secret is a leaked one.
   */
  status() {
    const current = this.read()
    return {
      apiKeyConfigured: current.apiKey !== '',
      apiKeyMasked: maskSecret(current.apiKey),
      // A session counts as present when EITHER half arrived: some accounts are
      // issued a bearer token and others only a cookie, and the card's "signed
      // in" state must not depend on which one this account happened to get.
      webTokenConfigured: current.webToken !== '' || current.webCookies !== '',
      webUser: current.webUser ?? null,
      savedAtMs: current.savedAtMs ?? null,
    }
  }
}

/**
 * Merge two `Cookie` headers into one, newest value winning per name.
 *
 * A stored header can hold several `name=value` pairs joined by `; `, and a
 * later response can add or replace one of them. Replacement is per COOKIE, not
 * per header: keeping only the latest header would drop every other cookie the
 * session needs, and keeping both headers verbatim would send two values for
 * the same name.
 */
export function mergeCookies(previous, next) {
  const parse = header => {
    const map = new Map()
    for (const pair of String(header ?? '').split(';')) {
      const trimmed = pair.trim()
      if (trimmed === '') continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1))
    }
    return map
  }
  const merged = parse(previous)
  for (const [name, value] of parse(next)) merged.set(name, value)
  return [...merged].map(([name, value]) => `${name}=${value}`).join('; ')
}

/** A short, non-reversible preview of a secret. */
export function maskSecret(secret) {
  if (typeof secret !== 'string' || secret === '') return ''
  if (secret.length <= 10) return `${secret.slice(0, 2)}…`
  return `${secret.slice(0, 7)}…${secret.slice(-4)}`
}
