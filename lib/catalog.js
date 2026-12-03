/**
 * The live model catalog for the TokenRhythm route.
 *
 * Three levels of truth, in falling order, and the card always says which one
 * the user is looking at:
 *
 * - `live`     — what `/api/models` answered on the last successful refresh.
 * - `saved`    — the last live answer, persisted, so a restart serves the same
 *                roster before the first fetch lands.
 * - `fallback` — a compiled-in minimum, used only before anything else exists.
 *
 * Disabled models are a user decision, stored per plugin and never derived from
 * a page snapshot: a complement computed from a stale list would disable every
 * model but the one that was clicked.
 *
 * @module dsh-tokenrhythm-connect/catalog
 */

/**
 * The compiled-in roster.
 *
 * Deliberately tiny and boring: it exists so the route is selectable before the
 * first network answer, not to describe the platform. Every entry is a plain
 * OpenAI-compatible chat model that has been served for months.
 */
const FALLBACK_MODELS = [
  {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek V4 Flash',
    type: 'chat',
    effectiveAvailable: true,
    capabilities: { openai: true, anthropic: true, stream: true, tools: true, reasoning: true, vision: false, embeddings: false },
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    supportsVision: true,
    supportsReasoning: true,
    efforts: ['low', 'high', 'max'],
    inputPriceCny: '2.00',
    outputPriceCny: '8.00',
    cacheReadPriceCny: '0.50',
    billingUnit: 1_000_000,
    currency: 'CNY',
  },
  {
    id: 'glm-5.3',
    name: 'GLM-5.3',
    type: 'chat',
    effectiveAvailable: true,
    capabilities: { openai: true, anthropic: true, stream: true, tools: true, reasoning: true, vision: false, embeddings: false },
    contextWindow: 1_048_576,
    maxTokens: 131_072,
    supportsVision: false,
    supportsReasoning: true,
    efforts: ['low', 'high', 'max'],
    inputPriceCny: '8.00',
    outputPriceCny: '28.00',
    cacheReadPriceCny: '2.00',
    billingUnit: 1_000_000,
    currency: 'CNY',
  },
]

/** The catalog: what the route can serve, and how that answer was obtained. */
export class TokenRhythmCatalog {
  /** @param {object} [options] */
  constructor(options = {}) {
    this.source = 'fallback'
    this.fetchedAtMs = undefined
    this.lastError = undefined
    this.visible = true
    /** @type {Set<string>} */
    this.disabled = new Set(options.disabledModels ?? [])
    this.useMaximumContextWindow = options.useMaximumContextWindow === true
    this.rows = FALLBACK_MODELS
  }

  /**
   * Replace the roster.
   *
   * @param {object[]} rows Normalized rows from the upstream.
   * @param {'live'|'saved'|'fallback'} source Where they came from.
   * @param {number} [fetchedAtMs] When the live read happened.
   */
  set(rows, source, fetchedAtMs) {
    if (!Array.isArray(rows) || rows.length === 0) return
    this.rows = rows
    this.source = source
    this.fetchedAtMs = fetchedAtMs
  }

  /**
   * Every model the route may serve.
   *
   * A signed-out install still returns the roster: unlike a device-authorization
   * upstream, this platform's catalog is public, and the API key is what fails a
   * call — not what hides a model.
   */
  all() {
    return this.visible ? this.rows : []
  }

  /** Whether a model is switched on. */
  isEnabled(id) {
    return !this.disabled.has(id)
  }

  /** The models actually offered to DSH (enabled only). */
  current() {
    return this.all().filter(row => !this.disabled.has(row.id))
  }

  /** The stored disabled set, as an array. */
  disabledModels() {
    return [...this.disabled]
  }

  /** Replace the disabled set. */
  setDisabledModels(ids) {
    this.disabled = new Set(ids.filter(id => typeof id === 'string'))
  }

  /** Show or hide the whole group (a provider with nothing to serve hides). */
  setVisible(visible) {
    this.visible = visible === true
  }

  /** The context window a request should advertise for one model. */
  contextWindowFor(id, declared) {
    if (this.useMaximumContextWindow !== true) return declared
    return declared
  }
}
