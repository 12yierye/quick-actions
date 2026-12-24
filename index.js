/**
 * Host half of the DSH quick-actions bundle.
 *
 * Owns two things and nothing else:
 *
 * - a persisted per-workspace action map, declared as the single `.volatile()`
 *   field of this plugin's `Config` so a save applies in place (no plugin
 *   restart) and lands in the profile's Cordis patch document — the same
 *   document every DSH setting persists to — while no Settings page is ever
 *   registered for it;
 * - one plugin-private browser route (`POST /dsh-quick-actions`, guarded by the
 *   composition's Connection service) that the browser half uses to read/save
 *   that map and to launch a terminal at a workspace directory.
 *
 * Terminal windows are user-facing desktop launches: they run in the user's
 * execution environment with the user's permissions, outside the Agent
 * sandbox, exactly like the terminal a person opens themselves. The page never
 * sends a raw command: `action/run` resolves the command from this plugin's
 * own stored configuration (or the fixed defaults) so a compromised page can
 * only start actions the user already configured.
 *
 * @module dsh-quick-actions
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import z from '@deepseek-ai/schemastery'

/** Cordis plugin name. */
export const name = 'dsh-quick-actions'

/**
 * Hard dependencies: the Connection trust fence for the browser route, the web
 * server that route is registered on, and the settings form service.
 */
export const inject = ['connection', 'webServer', 'settings']

/**
 * Per-workspace action map. The dict key is a durable workspace id, or
 * `path:<absolute directory>` for a session whose directory is not a registered
 * workspace. `volatile()` keeps a save live: the Loader republishes the value
 * in place instead of restarting this plugin and tearing down the browser route.
 */
export const Config = z.object({
  quickActions: z.dict(z.array(z.object({
    label: z.string().min(1),
    command: z.string().min(1),
  }))).default({}).volatile(),
})

/** Profile entry id; also the settings form namespace of this plugin. */
const ENTRY_ID = 'dsh-quick-actions'

/** Exact browser route the client half calls. */
const ROUTE_PATH = '/dsh-quick-actions'

/** Request bodies are tiny JSON envelopes; anything larger is hostile. */
const MAX_BODY_BYTES = 64 * 1024

/** Bounds for one workspace's action list and its fields. */
const MAX_ACTIONS = 50
const MAX_LABEL_LENGTH = 120
const MAX_COMMAND_LENGTH = 4000
const MAX_WORKSPACE_KEY_LENGTH = 512

/**
 * Actions offered for a workspace that has no saved list. Labels are resolved
 * by the browser half's dictionary; the Host only needs the commands.
 */
const DEFAULT_ACTIONS = Object.freeze([
  Object.freeze({ command: 'npm run build' }),
  Object.freeze({ command: 'npm run dev' }),
])

/**
 * One plugin-owned failure that carries a stable code across the RPC envelope.
 */
class QuickActionError extends Error {
  /**
   * @param {string} code - stable failure code shown to the browser half.
   * @param {string} message - human-readable diagnostic.
   */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Build the success arm of a Connection RPC result. @param {unknown} value @returns {{ok: true, value: unknown}} */
function ok(value) {
  return { ok: true, value }
}

/**
 * Build the failure arm of a Connection RPC result.
 * @param {string} code - stable failure code.
 * @param {string} message - human-readable diagnostic.
 * @returns {{ok: false, error: {code: string, message: string, details: object}}} the failure arm.
 */
function fail(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

/**
 * Normalize and validate one action list before it is persisted.
 * @param {unknown} input - payload value from the browser half.
 * @returns {Array<{label: string, command: string}>} the rows to store.
 * @throws {QuickActionError} for a malformed row or an out-of-bounds list.
 */
function normalizeActions(input) {
  if (!Array.isArray(input)) throw new QuickActionError('invalid-actions', 'actions must be an array')
  if (input.length > MAX_ACTIONS) throw new QuickActionError('invalid-actions', `at most ${MAX_ACTIONS} actions are supported`)
  return input.map((row, index) => {
    if (!isRecord(row)) throw new QuickActionError('invalid-actions', `action ${index + 1} must be an object`)
    const label = typeof row.label === 'string' ? row.label.trim() : ''
    const command = typeof row.command === 'string' ? row.command.trim() : ''
    if (label.length === 0 || label.length > MAX_LABEL_LENGTH) {
      throw new QuickActionError('invalid-actions', `action ${index + 1} needs a label of 1-${MAX_LABEL_LENGTH} characters`)
    }
    if (command.length === 0 || command.length > MAX_COMMAND_LENGTH) {
      throw new QuickActionError('invalid-actions', `action ${index + 1} needs a command of 1-${MAX_COMMAND_LENGTH} characters`)
    }
    return { label, command }
  })
}

/**
 * Validate the workspace key carried by the browser half.
 * @param {unknown} input - payload value from the browser half.
 * @returns {string} the accepted key.
 * @throws {QuickActionError} when the key is missing or malformed.
 */
function normalizeWorkspaceKey(input) {
  if (typeof input !== 'string') throw new QuickActionError('invalid-workspace', 'workspace key must be a string')
  const key = input.trim()
  if (key.length === 0 || key.length > MAX_WORKSPACE_KEY_LENGTH) {
    throw new QuickActionError('invalid-workspace', `workspace key must be 1-${MAX_WORKSPACE_KEY_LENGTH} characters`)
  }
  return key
}

/**
 * Validate a directory the terminal may start in.
 * @param {unknown} input - payload value from the browser half.
 * @returns {string} the absolute existing directory.
 * @throws {QuickActionError} when the path is not an absolute existing directory.
 */
function normalizeCwd(input) {
  if (typeof input !== 'string' || input.length === 0) throw new QuickActionError('invalid-cwd', 'a workspace directory is required')
  if (!isAbsolutePath(input)) throw new QuickActionError('invalid-cwd', 'workspace directory must be absolute')
  let stats
  try {
    stats = statSync(input)
  } catch {
    throw new QuickActionError('invalid-cwd', 'workspace directory does not exist')
  }
  if (!stats.isDirectory()) throw new QuickActionError('invalid-cwd', 'workspace path is not a directory')
  return input
}

/**
 * @param {string} value - candidate path.
 * @returns {boolean} whether the path is absolute on this platform.
 */
function isAbsolutePath(value) {
  if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/u.test(value) || /^\\\\/u.test(value)
  return value.startsWith('/')
}

/**
 * Search PATH for an executable of one name, honoring PATHEXT on Windows.
 * @param {string} executable - executable name without extension.
 * @returns {string | undefined} the verified absolute path, if installed.
 */
function findOnPath(executable) {
  const pathValue = process.env.PATH ?? process.env.Path ?? ''
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : ['']
  for (const directory of pathValue.split(delimiter)) {
    if (directory.length === 0) continue
    for (const extension of extensions) {
      const candidate = join(directory, executable + extension)
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch {
        // A PATH entry that does not hold the executable is not an error.
      }
    }
  }
  return undefined
}

/**
 * Encode one PowerShell statement list for `-EncodedCommand`, which carries
 * user text without any command-line quoting or shell re-parsing.
 * @param {string} script - PowerShell source to run.
 * @returns {string} base64 UTF-16LE command payload.
 */
function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/**
 * Build the PowerShell script that positions the window at `cwd` and, when
 * requested, runs one configured command there.
 * @param {string} cwd - absolute workspace directory.
 * @param {string | undefined} command - configured command, if any.
 * @returns {string} PowerShell source.
 */
function powerShellScript(cwd, command) {
  const location = `Set-Location -LiteralPath '${cwd.replaceAll("'", "''")}'`
  return command === undefined ? location : `${location}; ${command}`
}

/**
 * Locate the Windows Terminal app execution alias. A PATH lookup covers the
 * usual case; `where.exe` survives environments whose stat on the alias is
 * denied. A failed launch still falls back on a PowerShell window.
 * @returns {string | undefined} the alias path, when Windows Terminal is installed.
 */
function findWindowsTerminal() {
  const located = findOnPath('wt')
  if (located !== undefined) return located
  try {
    const result = spawnSync('where.exe', ['wt.exe'], { encoding: 'utf8', windowsHide: true, shell: false })
    if (result.status !== 0) return undefined
    return (result.stdout ?? '').split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0)
  } catch {
    return undefined
  }
}

/**
 * Locate Windows PowerShell. It ships with Windows, so the System32 absolute
 * path is the last resort when PATH is unusual; PowerShell 7 is preferred when
 * installed because its terminal experience matches the user's own shells.
 * @returns {string | undefined} the PowerShell executable.
 */
function findWindowsPowerShell() {
  const systemPowerShell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return findOnPath('pwsh') ?? findOnPath('powershell') ?? (existsSync(systemPowerShell) ? systemPowerShell : undefined)
}

/**
 * Write the PowerShell script one fallback window runs. The UTF-8 BOM keeps
 * Windows PowerShell 5.1 from decoding the script as ANSI when the workspace
 * path or the configured command contains non-ASCII text.
 * @param {string} cwd - absolute workspace directory.
 * @param {string | undefined} command - configured command, if any.
 * @returns {string} the script path.
 */
function writeTerminalScript(cwd, command) {
  const directory = join(tmpdir(), 'dsh-quick-actions')
  mkdirSync(directory, { recursive: true })
  const scriptPath = join(directory, `terminal-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.ps1`)
  writeFileSync(scriptPath, `\uFEFF${powerShellScript(cwd, command)}\r\n`, 'utf8')
  return scriptPath
}

/**
 * Spawn one detached GUI process (Windows Terminal) and resolve once the OS
 * accepted it. Windows Terminal is a GUI application, so it creates its own
 * window; `stdio: 'ignore'` keeps the Host's pipes out of the user terminal.
 * @param {string} file - executable path.
 * @param {string[]} args - arguments.
 * @returns {Promise<void>} resolves on the spawn event, rejects on spawn failure.
 */
function spawnDetached(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false, shell: false })
    child.once('error', (error) => { reject(error) })
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/**
 * Run one short-lived hidden helper and wait for its exit status, because its
 * `Start-Process` call is what created the visible console window.
 * @param {string} file - PowerShell executable.
 * @param {string[]} args - helper arguments.
 * @returns {Promise<void>} resolves when the helper exits successfully.
 */
function spawnHelper(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: false, stdio: 'ignore', windowsHide: true, shell: false })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('terminal helper timed out'))
    }, 15000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`terminal helper exited with code ${code}`))
    })
  })
}

/**
 * Open a console window through a hidden `Start-Process` helper. A direct
 * spawn of a console application from the console-less Host process does not
 * create a window; ShellExecute through Start-Process does.
 * @param {string} powerShell - PowerShell executable.
 * @param {string} cwd - absolute workspace directory.
 * @param {string | undefined} command - configured command, if any.
 * @returns {Promise<void>} resolves once the helper reported success.
 */
async function launchPowerShellWindow(powerShell, cwd, command) {
  const target = `-NoLogo -NoExit -File "${writeTerminalScript(cwd, command)}"`
  const helper = [
    `Start-Process -FilePath '${powerShell.replaceAll("'", "''")}'`,
    `-WorkingDirectory '${cwd.replaceAll("'", "''")}'`,
    `-ArgumentList '${target.replaceAll("'", "''")}'`,
    '| Out-Null',
  ].join(' ')
  await spawnHelper(powerShell, ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encodePowerShell(helper)])
}

/**
 * Windows terminal launch candidates, most preferred first: Windows Terminal at
 * the directory (optionally running the command through PowerShell), then a
 * PowerShell console window created by the hidden helper.
 * @param {string} cwd - absolute workspace directory.
 * @param {string | undefined} command - configured command, if any.
 * @returns {Array<{id: string, launch: () => Promise<void>}>} launch candidates.
 */
function windowsPlans(cwd, command) {
  const plans = []
  const windowsTerminal = findWindowsTerminal()
  const powerShell = findWindowsPowerShell()
  if (windowsTerminal !== undefined) {
    plans.push({
      id: 'windows-terminal',
      launch: () => spawnDetached(windowsTerminal, command === undefined
        ? ['-d', cwd]
        : ['-d', cwd, powerShell ?? 'powershell.exe', '-NoLogo', '-NoExit', '-EncodedCommand', encodePowerShell(powerShellScript(cwd, command))]),
    })
  }
  if (powerShell !== undefined) {
    plans.push({ id: 'powershell', launch: () => launchPowerShellWindow(powerShell, cwd, command) })
  }
  return plans
}

/**
 * POSIX terminal launch candidates. Terminal emulators disagree on flags, so
 * each candidate carries its own argv; the first one that spawns wins.
 * @param {string} cwd - absolute workspace directory.
 * @param {string | undefined} command - configured command, if any.
 * @returns {Array<{id: string, launch: () => Promise<void>}>} launch candidates.
 */
function posixPlans(cwd, command) {
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`
  if (process.platform === 'darwin') {
    const script = command === undefined ? `cd ${quote(cwd)}` : `cd ${quote(cwd)} && ${command}`
    return [{
      id: 'terminal',
      launch: () => spawnDetached('/usr/bin/osascript', [
        '-e', `tell application "Terminal" to do script "${script.replaceAll('"', '\\"')}"`,
        '-e', 'tell application "Terminal" to activate',
      ]),
    }]
  }
  const shell = process.env.SHELL ?? '/bin/bash'
  const run = command === undefined
    ? `cd ${quote(cwd)}; exec ${quote(shell)}`
    : `cd ${quote(cwd)}; ${command}; exec ${quote(shell)}`
  const plans = []
  const emulator = findOnPath('x-terminal-emulator')
  if (emulator !== undefined) plans.push({ id: 'terminal', launch: () => spawnDetached(emulator, ['-e', shell, '-lc', run]) })
  const gnome = findOnPath('gnome-terminal')
  if (gnome !== undefined) plans.push({ id: 'terminal', launch: () => spawnDetached(gnome, ['--', shell, '-lc', run]) })
  const konsole = findOnPath('konsole')
  if (konsole !== undefined) plans.push({ id: 'terminal', launch: () => spawnDetached(konsole, ['--workdir', cwd, '-e', shell, '-lc', run]) })
  const xterm = findOnPath('xterm')
  if (xterm !== undefined) plans.push({ id: 'terminal', launch: () => spawnDetached(xterm, ['-e', shell, '-lc', run]) })
  return plans
}

/**
 * Open a new user terminal window at `cwd`, optionally running one command.
 * @param {string} cwd - absolute workspace directory.
 * @param {string | undefined} command - configured command to run, if any.
 * @returns {Promise<{terminal: string}>} the launcher that accepted the request.
 * @throws {QuickActionError} when no terminal can be started.
 */
async function openTerminal(cwd, command) {
  const plans = process.platform === 'win32' ? windowsPlans(cwd, command) : posixPlans(cwd, command)
  if (plans.length === 0) throw new QuickActionError('terminal-unavailable', 'no terminal application is installed')
  const failures = []
  for (const plan of plans) {
    try {
      await plan.launch()
      return { terminal: plan.id }
    } catch (error) {
      failures.push(`${plan.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new QuickActionError('terminal-unavailable', `no terminal could be started (${failures.join('; ')})`)
}

/**
 * Read the current revision of this plugin's settings form.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {number | undefined} the revision, when the form is projected.
 */
function currentRevision(ctx) {
  const descriptor = ctx.settings.describe().find((candidate) => String(candidate.ns) === ENTRY_ID)
  return descriptor?.revision
}

/**
 * @param {unknown} value - candidate revision.
 * @returns {number} the accepted revision.
 * @throws {QuickActionError} when the revision is missing or malformed.
 */
function normalizeRevision(value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new QuickActionError('invalid-revision', 'a settings revision is required')
  }
  return value
}

/**
 * Persist one workspace's action list through the settings form, fenced by the
 * revision the editor read.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} workspaceKey - durable workspace identity.
 * @param {Array<{label: string, command: string}>} actions - rows to store.
 * @param {number} expectedRevision - revision the browser read.
 * @returns {Promise<{revision: number}>} the revision after the write.
 * @throws {QuickActionError} when the Host refuses (conflict) or fails.
 */
async function saveActions(ctx, workspaceKey, actions, expectedRevision) {
  try {
    await ctx.settings.mutate(ENTRY_ID, [{ op: 'set', path: ['quickActions', workspaceKey], value: actions }], expectedRevision)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/revision|conflict|overridden/iu.test(message)) {
      throw new QuickActionError('conflict', 'the quick actions changed in another window; reload and retry')
    }
    throw new QuickActionError('save-failed', message)
  }
  const revision = currentRevision(ctx)
  if (revision === undefined) throw new QuickActionError('save-failed', 'the settings form is not available')
  return { revision }
}

/**
 * Clear one workspace's saved list so the defaults apply again.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {string} workspaceKey - durable workspace identity.
 * @param {number} expectedRevision - revision the browser read.
 * @returns {Promise<{revision: number}>} the revision after the write.
 */
async function resetActions(ctx, workspaceKey, expectedRevision) {
  try {
    await ctx.settings.mutate(ENTRY_ID, [{ op: 'unset', path: ['quickActions', workspaceKey] }], expectedRevision)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/revision|conflict|overridden/iu.test(message)) {
      throw new QuickActionError('conflict', 'the quick actions changed in another window; reload and retry')
    }
    throw new QuickActionError('save-failed', message)
  }
  const revision = currentRevision(ctx)
  if (revision === undefined) throw new QuickActionError('save-failed', 'the settings form is not available')
  return { revision }
}

/**
 * @param {unknown} config - the plugin's live Config value.
 * @returns {Record<string, Array<{label: string, command: string}>>} the stored map.
 */
function readStoredMap(config) {
  const map = config?.quickActions?.get?.()
  if (!isRecord(map)) return {}
  return map
}

/**
 * Read one workspace's saved rows.
 * @param {unknown} config - the plugin's live Config value.
 * @param {string} workspaceKey - durable workspace identity.
 * @returns {Array<{label: string, command: string}> | undefined} saved rows, or undefined when unsaved.
 */
function readWorkspaceActions(config, workspaceKey) {
  const rows = readStoredMap(config)[workspaceKey]
  return Array.isArray(rows) ? rows : undefined
}

/**
 * Write one JSON response for the browser route.
 * @param {import('node:http').ServerResponse} response - route response.
 * @param {number} status - HTTP status code.
 * @param {unknown} payload - JSON-serializable body.
 */
function sendJson(response, status, payload) {
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(JSON.stringify(payload))
}

/**
 * Collect a bounded request body as UTF-8 text, draining and refusing anything
 * past the ceiling.
 * @param {import('node:http').IncomingMessage} request - route request.
 * @returns {Promise<string | null>} body text, or null past the ceiling.
 */
async function readBoundedBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      request.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/**
 * Validate one request envelope at the wire: a JSON object with a string
 * `endpoint` and an optional object `payload`.
 * @param {string} text - request body text.
 * @returns {{endpoint: string, payload: unknown} | null} parsed envelope.
 */
function parseRequestEnvelope(text) {
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(body)) return null
  if (typeof body.endpoint !== 'string' || body.endpoint.length === 0) return null
  return { endpoint: body.endpoint, payload: body.payload }
}

/**
 * Dispatch one browser request. Expected failures are results, never throws.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {unknown} config - the plugin's live Config value.
 * @param {string} endpoint - called endpoint.
 * @param {unknown} payload - decoded browser payload.
 * @returns {Promise<{ok: true, value: unknown} | {ok: false, error: {code: string, message: string, details: object}}>} the result arm.
 */
async function dispatch(ctx, config, endpoint, payload) {
  const request = isRecord(payload) ? payload : {}
  switch (endpoint) {
    case 'terminal/open': {
      const cwd = normalizeCwd(request.cwd)
      return ok(await openTerminal(cwd, undefined))
    }
    case 'state/get': {
      const workspaceKey = normalizeWorkspaceKey(request.workspaceKey)
      const revision = currentRevision(ctx)
      if (revision === undefined) throw new QuickActionError('settings-unavailable', 'the quick-actions settings form is not available')
      const actions = readWorkspaceActions(config, workspaceKey)
      return ok({
        revision,
        configured: actions !== undefined,
        actions: actions ?? null,
        defaults: DEFAULT_ACTIONS.map((action) => action.command),
      })
    }
    case 'state/save': {
      const workspaceKey = normalizeWorkspaceKey(request.workspaceKey)
      const actions = normalizeActions(request.actions)
      const expectedRevision = normalizeRevision(request.expectedRevision)
      return ok(await saveActions(ctx, workspaceKey, actions, expectedRevision))
    }
    case 'state/reset': {
      const workspaceKey = normalizeWorkspaceKey(request.workspaceKey)
      const expectedRevision = normalizeRevision(request.expectedRevision)
      return ok(await resetActions(ctx, workspaceKey, expectedRevision))
    }
    case 'action/run': {
      const workspaceKey = normalizeWorkspaceKey(request.workspaceKey)
      const cwd = normalizeCwd(request.cwd)
      const index = request.index
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
        throw new QuickActionError('invalid-actions', 'an action index is required')
      }
      const rows = readWorkspaceActions(config, workspaceKey) ?? DEFAULT_ACTIONS
      const action = rows[index]
      if (action === undefined) throw new QuickActionError('action-not-found', `no quick action at index ${index}`)
      return ok(await openTerminal(cwd, action.command))
    }
    default:
      throw new QuickActionError('unknown-endpoint', `unknown endpoint ${endpoint}`)
  }
}

/**
 * Mount the browser route and the no-auto-page settings policy.
 *
 * The route is registered on this plugin's own `webServer` service and guarded
 * by `connection.requestRejection`, which is the shipped pattern for plugin
 * HTTP routes (the generic `connection.rpc.handle` registry resolves
 * `webServer` from the Connection provider's own context, not the caller's, so
 * it is not usable from a consumer plugin in this host generation).
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {unknown} config - live Config value; `.volatile()` fields read through `.get()`.
 */
export function apply(ctx, config) {
  ctx.settings.configure({ auto: false }, ctx.fiber)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    handler: async (request, response) => {
      const rejection = ctx.connection.requestRejection(request)
      if (rejection !== undefined) {
        response.statusCode = rejection
        response.end()
        return
      }
      if (request.method !== 'POST') {
        response.statusCode = 405
        response.setHeader('allow', 'POST')
        response.end()
        return
      }
      const mediaType = String(request.headers['content-type']).split(';', 1)[0]?.trim().toLowerCase()
      if (mediaType !== 'application/json') {
        sendJson(response, 415, { ok: false, error: { code: 'unsupported-media-type', message: 'content-type must be application/json', details: {} } })
        return
      }
      let text
      try {
        text = await readBoundedBody(request)
      } catch {
        sendJson(response, 400, { ok: false, error: { code: 'bad-request', message: 'request body unreadable', details: {} } })
        return
      }
      if (text === null) {
        sendJson(response, 413, { ok: false, error: { code: 'payload-too-large', message: 'request body is too large', details: {} } })
        return
      }
      const envelope = parseRequestEnvelope(text)
      if (envelope === null) {
        sendJson(response, 400, { ok: false, error: { code: 'bad-request', message: 'request body must be JSON with string "endpoint"', details: {} } })
        return
      }
      try {
        sendJson(response, 200, await dispatch(ctx, config, envelope.endpoint, envelope.payload))
      } catch (error) {
        const code = error instanceof QuickActionError ? error.code : 'failed'
        const message = error instanceof Error ? error.message : String(error)
        sendJson(response, 200, fail(code, message))
      }
    },
  }), 'dsh-quick-actions: browser route')
}
