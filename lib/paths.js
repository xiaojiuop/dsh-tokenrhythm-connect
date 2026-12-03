/**
 * The plugin's data directory — the ONE place every file this plugin owns lives.
 *
 * Layout: `<profile>/.dsh-tokenrhythm-connect/` with the credential file at the
 * root and the rebuildable caches under `state/`. Keeping them apart means
 * "clear the caches" can never be mistaken for "clear the credential".
 *
 * The profile is discovered by asking the profiles tree which one *declares*
 * this package in its manifest: a plugin is installed into a profile by link,
 * so walking up from this module's own location would miss the profile for
 * exactly the install shape a developer uses (`file:` dependencies).
 *
 * Fallbacks, in order: `DSH_TOKENRHYTHM_DATA_DIR` env override → the discovered
 * profile → the Harness home.
 *
 * @module dsh-tokenrhythm-connect/paths
 */
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The per-profile directory the plugin's data folder lives under. */
export const DATA_DIR_NAME = '.dsh-tokenrhythm-connect'

/** The directory inside the data dir where the rebuildable state files live. */
export const STATE_DIR_NAME = 'state'

/** Environment override for the whole data directory. */
export const DATA_DIR_ENV = 'DSH_TOKENRHYTHM_DATA_DIR'

const PROFILES_DIR_NAME = 'profiles'

/** The npm name of this package, as a profile's manifest declares it. */
const PLUGIN_PACKAGE_NAME = 'dsh-tokenrhythm-connect'

/** The Harness home: `$DSH_HOME`, else `~/.dsh`. */
export function resolveDshHome() {
  const override = process.env.DSH_HOME
  if (override !== undefined && override.trim() !== '') return override
  return join(homedir(), '.dsh')
}

function pluginPackageRoot() {
  try {
    // `<root>/lib/paths.js` — the package root is one level up.
    return dirname(dirname(fileURLToPath(import.meta.url)))
  } catch {
    return undefined
  }
}

function profileDeclaresPlugin(profileDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    return typeof manifest.dependencies?.[PLUGIN_PACKAGE_NAME] === 'string'
      || typeof manifest.devDependencies?.[PLUGIN_PACKAGE_NAME] === 'string'
  } catch {
    return false
  }
}

/**
 * Whether a profile's installed copy of this plugin resolves to this package.
 *
 * This separates two profiles that both declare the plugin, so the data
 * directory follows the profile whose copy is actually running.
 */
function profileLinksToThisPackage(profileDir) {
  const own = pluginPackageRoot()
  if (own === undefined) return false
  try {
    return realpathSync(join(profileDir, 'node_modules', PLUGIN_PACKAGE_NAME)) === realpathSync(own)
  } catch {
    return false
  }
}

/** The profile directory this plugin belongs to, or undefined when unknown. */
export function discoverProfileDir() {
  const profilesRoot = join(resolveDshHome(), PROFILES_DIR_NAME)
  let entries
  try {
    entries = readdirSync(profilesRoot, { withFileTypes: true })
  } catch {
    return undefined
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const dir = join(profilesRoot, entry.name)
    if (profileDeclaresPlugin(dir)) candidates.push(dir)
  }
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0]
  return candidates.find(candidate => profileLinksToThisPackage(candidate))
}

/** The plugin's data directory: `<profile>/.dsh-tokenrhythm-connect`. */
export function pluginDataDir() {
  const override = process.env[DATA_DIR_ENV]
  if (override !== undefined && override.trim() !== '') return override
  const base = discoverProfileDir() ?? resolveDshHome()
  return join(base, DATA_DIR_NAME)
}

/** The directory the rebuildable state files live in. */
export function pluginStateDir() {
  return join(pluginDataDir(), STATE_DIR_NAME)
}
