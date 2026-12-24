/**
 * Browser half of the DSH quick-actions bundle.
 *
 * Owns one session-header control (`conversation.session.header.utilities`, a
 * list slot owned by dsh-client-ui-conversation), the dropdown menu anchored
 * to it, and the independent quick-action settings dialog. The control's data
 * arrives through the framework's session-scope props (`sessionId`,
 * `useSessions`, `useWorkspaces`) and its RPC endpoints arrive through the
 * registration's `inject` face; components never touch `ctx`.
 *
 * The Host half owns validation, persistence, and terminal launching. This
 * module only sends the workspace key, the directory, and an action index, so
 * no command string written by the page ever reaches a process launch. Every
 * call is wrapped: transport throws and `{ ok: false }` results both surface
 * as localized error rows instead of React render failures.
 *
 * @module dsh-quick-actions/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-quick-actions',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    /** Package id; also the module-table id and the slot list-entry id. */
    const PLUGIN_ID = 'dsh-quick-actions'
    /** Version announced to the other DSH plugins. */
    const PLUGIN_VERSION = '1.1.0'
    /** Client locale namespace owned by this plugin. */
    const NS = 'dsh.quickActions'
    /** Session-header seating hole owned by dsh-client-ui-conversation (list/session). */
    const SLOT_NAME = 'conversation.session.header.utilities'
    /** Absolute plugin-private Connection Fetch route registered by the Host half. */
    const ROUTE_PATH = '/api/dsh-quick-actions'
    /** Fixed menu anchor gap and viewport clamp, in CSS pixels. */
    const MENU_GAP = 6
    const MENU_MARGIN = 8

// ---------------------------------------------------------------------------
// DSH suite link — shared module snippet.
//
// Every DSH plugin embeds this block verbatim inside its client module
// scope. It has three jobs:
//
//   1. announce this plugin to the other suite plugins (`data-dsh-plus-<id>`);
//   2. answer "is companion X installed on this page?";
//   3. show the "install the companion plugin" dialog with a jump button.
//
// No imports, no framework dependency: the dialog is plain DOM so every plugin
// keeps working when any of the others is missing.
// ---------------------------------------------------------------------------

/** Companion plugins shipped as separate packages in the DSH suite. */
const PLUS_SUITE = {
  'dsh-todo': {
    zh: '待办',
    en: 'To-do',
    folder: 'todo',
    descZh: '在会话视图标签栏新增待办面板',
    descEn: 'Adds the To-do panel beside Chat and Trajectory',
  },
  'dsh-quick-actions': {
    zh: '快捷方式',
    en: 'Quick Actions',
    folder: 'quick-actions',
    descZh: '在会话标题栏提供快捷操作与终端启动',
    descEn: 'Adds quick actions and terminal launch to the session header',
  },
  'dsh-personalization': {
    zh: '个性化',
    en: 'Personalization',
    folder: 'personalization',
    descZh: '自定义界面背景与各组件透明度',
    descEn: 'Customizes the page background and component transparency',
  },
  'dsh-modal-motion': {
    zh: '动效增强',
    en: 'Motion',
    folder: 'modal-motion',
    descZh: '为菜单、对话框与面板切换补上统一动画',
    descEn: 'Adds unified motion to menus, dialogs and panel switches',
  },
}

/** Id of the injected dialog stylesheet. */
const PLUS_STYLE_ID = 'dsh-plus-install-hint-styles'
/** Client context captured by {@link plusInit}; undefined until apply runs. */
let plusContext = null
/** Id of this plugin, announced by {@link plusInit}. */
let plusSelfId = null
/** Open dialog teardown, so a second open replaces the first. */
let plusCloseOpenHint = null

/** Pick the suite language from the page language. @returns whether Chinese copy applies. */
function plusChinese() {
  const language = (document.documentElement.lang || navigator.language || 'en').toLowerCase()
  return language.startsWith('zh')
}

/** Localized copy helper. @param zh - Chinese text. @param en - English text. @returns the active text. */
function plusCopy(zh, en) {
  return plusChinese() ? zh : en
}

/**
 * Announce this plugin to the other suite plugins and capture the client
 * context used by the install dialog.
 * @param ctx - browser Cordis context.
 * @param id - this plugin's package id.
 * @param version - this plugin's version.
 * @returns nothing.
 */
function plusInit(ctx, id, version) {
  plusContext = ctx
  plusSelfId = id
  document.documentElement.setAttribute('data-dsh-plus-' + id, String(version))
  window.dispatchEvent(new CustomEvent('dsh-plus:ready', { detail: { id, version } }))
  const cleanup = () => {
    document.documentElement.removeAttribute('data-dsh-plus-' + id)
  }
  try {
    if (ctx !== null && ctx !== undefined && typeof ctx.effect === 'function') ctx.effect(() => cleanup, id + ': plus suite presence')
  } catch {
    // Outside a registered effect the attribute simply lives as long as the page.
  }
}

/**
 * Whether a companion plugin's client half is active on this page.
 * @param id - companion package id.
 * @returns whether the companion is installed and mounted.
 */
function plusPresent(id) {
  return document.documentElement.hasAttribute('data-dsh-plus-' + id)
}

/** Inject the install dialog stylesheet once. @returns nothing. */
function plusInstallStyles() {
  if (document.getElementById(PLUS_STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = PLUS_STYLE_ID
  style.textContent = `
.dsh-plus-hint-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.42);
  animation: dsh-plus-hint-fade 120ms ease-out;
}
.dsh-plus-hint-card {
  box-sizing: border-box;
  width: min(420px, calc(100vw - 48px));
  padding: 20px 20px 16px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2, #23262d);
  box-shadow: var(--dsw-elevation-prominent, 0 18px 60px rgba(0, 0, 0, 0.45));
  color: var(--dsw-alias-label-primary, #e8ecf2);
  font-family: var(--dsw-font-family, inherit);
  font-size: 13px;
  line-height: 1.55;
  animation: dsh-plus-hint-in 150ms cubic-bezier(0.34, 1.28, 0.64, 1);
}
.dsh-plus-hint-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.dsh-plus-hint-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 181, 255, 0.14));
  color: var(--dsw-alias-brand-primary, #7fb5ff);
}
.dsh-plus-hint-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.dsh-plus-hint-close {
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #9aa4b2);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
}
.dsh-plus-hint-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08)); }
.dsh-plus-hint-body { margin: 0 0 12px; color: var(--dsw-alias-label-secondary, #c2cad6); }
.dsh-plus-hint-path {
  display: block;
  box-sizing: border-box;
  margin: 0 0 6px;
  padding: 8px 10px;
  overflow-wrap: anywhere;
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-3, rgba(255, 255, 255, 0.05));
  font-family: var(--dsw-font-family-mono, ui-monospace, monospace);
  font-size: 12px;
  color: var(--dsw-alias-label-primary, #e8ecf2);
}
.dsh-plus-hint-foot { margin: 0 0 14px; font-size: 12px; color: var(--dsw-alias-label-tertiary, #8b95a5); }
.dsh-plus-hint-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.dsh-plus-hint-button {
  box-sizing: border-box;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.14));
  border-radius: 9px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #e8ecf2);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}
.dsh-plus-hint-button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08)); }
.dsh-plus-hint-button.is-primary {
  border-color: transparent;
  background: #3b6ef5;
  color: #fff;
}
.dsh-plus-hint-button.is-primary:hover { filter: brightness(1.08); }
.dsh-plus-hint-status { margin-right: auto; align-self: center; font-size: 12px; color: var(--dsw-alias-label-secondary, #9aa4b2); }
.dsh-plus-hint-status.is-done { color: var(--dsw-alias-brand-primary, #7fb5ff); }
@keyframes dsh-plus-hint-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes dsh-plus-hint-in { from { opacity: 0; transform: scale(0.96) translateY(4px); } to { opacity: 1; transform: scale(1) translateY(0); } }
@media (prefers-reduced-motion: reduce) {
  .dsh-plus-hint-overlay, .dsh-plus-hint-card { animation: none; }
}
`
  document.head.appendChild(style)
}

/**
 * Copy text to the clipboard, falling back to a hidden selection.
 * @param text - text to copy.
 * @returns resolves with whether the copy succeeded.
 */
async function plusCopyText(text) {
  try {
    if (navigator.clipboard !== undefined && navigator.clipboard !== null) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to the legacy path when the page is not focused or denies clipboard access.
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  } catch {
    return false
  }
}

/**
 * Jump to the Plugin Manager main panel.
 * @returns whether the layout service accepted the panel id.
 */
function plusOpenPluginManager() {
  try {
    if (plusContext !== null && plusContext !== undefined) {
      const layout = plusContext.get('layout')
      if (layout !== undefined && layout !== null && typeof layout.selectPanel === 'function') {
        layout.selectPanel('plugins')
        return true
      }
    }
  } catch {
    // Keep the dialog open with the copied path as the fallback action.
  }
  return false
}

/** Close the open install dialog, if any. @returns nothing. */
function plusCloseHint() {
  if (plusCloseOpenHint !== null) {
    const close = plusCloseOpenHint
    plusCloseOpenHint = null
    close()
  }
}

/**
 * Show the "this feature needs companion plugin X" dialog.
 * @param missingId - companion package id that is missing.
 * @param feature - feature line, localized: { zh, en }.
 * @returns nothing.
 */
function plusOpenInstallHint(missingId, feature) {
  const companion = PLUS_SUITE[missingId]
  if (companion === undefined) return
  plusInstallStyles()
  plusCloseHint()
  const name = plusCopy(companion.zh, companion.en)
  const installer = companion.folder + '/install.cmd'
  const instructions = plusCopy(
    '安装「' + name + '」插件：前往 github.com/12yierye/' + companion.folder + ' ，运行根目录的 install.cmd（Desktop 客户端选 D，npx 服务器选 W）。',
    'Install the "' + name + '" plugin: open github.com/12yierye/' + companion.folder + ' and run install.cmd at its root (D = Desktop client, W = npx server).',
  )
  const previousFocus = document.activeElement
  const overlay = document.createElement('div')
  overlay.className = 'dsh-plus-hint-overlay'
  overlay.setAttribute('data-dsh-plus-hint', missingId)
  const card = document.createElement('div')
  card.className = 'dsh-plus-hint-card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-modal', 'true')
  card.setAttribute('aria-labelledby', 'dsh-plus-hint-title')
  const head = document.createElement('div')
  head.className = 'dsh-plus-hint-head'
  const icon = document.createElement('span')
  icon.className = 'dsh-plus-hint-icon'
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = '<svg width="17" height="17" viewBox="0 0 16 16" fill="none"><path d="M6.2 2.4v2.1M9.8 2.4v2.1M4.6 4.5h6.8v2.6a3.4 3.4 0 0 1-6.8 0V4.5ZM8 10.5v3.1" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  const title = document.createElement('h2')
  title.className = 'dsh-plus-hint-title'
  title.id = 'dsh-plus-hint-title'
  title.textContent = plusCopy('需要安装「' + name + '」插件', 'Install the “' + name + '” plugin')
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'dsh-plus-hint-close'
  close.setAttribute('aria-label', plusCopy('关闭', 'Close'))
  close.textContent = '×'
  head.append(icon, title, close)
  const body = document.createElement('p')
  body.className = 'dsh-plus-hint-body'
  body.textContent = plusCopy(feature.zh, feature.en) + ' ' + plusCopy('它由独立的「' + name + '」插件提供。', 'It is provided by the separate “' + name + '” plugin.')
  const path = document.createElement('code')
  path.className = 'dsh-plus-hint-path'
  path.textContent = installer
  const foot = document.createElement('p')
  foot.className = 'dsh-plus-hint-foot'
  foot.textContent = plusCopy('在 ' + companion.folder + ' 仓库根目录运行 install.cmd：Desktop 客户端选 D，npx 服务器选 W；装好后重启 DSH Desktop，服务器则重新运行 npx @deepseek-ai/dsh web。', 'Run install.cmd at the root of the ' + companion.folder + ' repository: D for the Desktop client, W for the npx server; restart DSH Desktop afterwards, or rerun npx @deepseek-ai/dsh web on a server.')
  const actions = document.createElement('div')
  actions.className = 'dsh-plus-hint-actions'
  const status = document.createElement('span')
  status.className = 'dsh-plus-hint-status'
  status.setAttribute('role', 'status')
  const later = document.createElement('button')
  later.type = 'button'
  later.className = 'dsh-plus-hint-button'
  later.textContent = plusCopy('稍后', 'Later')
  const copyPath = document.createElement('button')
  copyPath.type = 'button'
  copyPath.className = 'dsh-plus-hint-button'
  copyPath.textContent = plusCopy('复制安装说明', 'Copy install steps')
  const manage = document.createElement('button')
  manage.type = 'button'
  manage.className = 'dsh-plus-hint-button is-primary'
  manage.textContent = plusCopy('打开插件管理器', 'Open Plugin Manager')
  actions.append(status, later, copyPath, manage)
  card.append(head, body, path, foot, actions)
  overlay.appendChild(card)

  /** Tear down the dialog, its listeners, and the focus it borrowed. @returns nothing. */
  const teardown = () => {
    overlay.remove()
    document.removeEventListener('keydown', onKeyDown, true)
    overlay.removeEventListener('pointerdown', onPointerDown)
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
      try { previousFocus.focus({ preventScroll: true }) } catch { /* focus target may have moved */ }
    }
  }
  plusCloseOpenHint = teardown
  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      plusCloseHint()
    }
  }
  const onPointerDown = event => {
    if (event.target === overlay) plusCloseHint()
  }
  close.addEventListener('click', teardown)
  later.addEventListener('click', teardown)
  copyPath.addEventListener('click', async () => {
    const copied = await plusCopyText(instructions)
    status.textContent = copied
      ? plusCopy('已复制 ✓', 'Copied ✓')
      : plusCopy('复制失败，请手动按上方说明安装', 'Copy failed; follow the steps above')
    status.classList.toggle('is-done', copied)
    if (copied) window.setTimeout(() => { if (status.isConnected) status.textContent = '' }, 2200)
  })
  manage.addEventListener('click', () => {
    const jumped = plusOpenPluginManager()
    if (jumped) {
      teardown()
      return
    }
    status.textContent = plusCopy('插件管理器不可用，请按上方说明手动安装', 'Plugin Manager unavailable; follow the steps above')
  })
  document.addEventListener('keydown', onKeyDown, true)
  overlay.addEventListener('pointerdown', onPointerDown)
  document.body.appendChild(overlay)
  try { manage.focus({ preventScroll: true }) } catch { /* focus is best-effort */ }
}

    /** Dom id of the dialog heading (one dialog exists at a time). */
    const DIALOG_TITLE_ID = 'dqa-quick-actions-dialog-title'

    /**
     * Label keys for the commands the Host ships as a workspace's defaults.
     * Any other default command is displayed verbatim as its own label.
     */
    const DEFAULT_LABELS = Object.freeze([
      Object.freeze({ command: 'npm run build', key: 'defaultBuild' }),
      Object.freeze({ command: 'npm run dev', key: 'defaultDev' }),
    ])

    // ---------------------------------------------------------------- icons

    /**
     * Terminal glyph used by the header trigger and the terminal menu row.
     * @param size - rendered square size in CSS pixels.
     * @returns the inline SVG element tree.
     */
    function terminalGlyph(size) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', {
          d: 'M3.25 4.5 6.75 8l-3.5 3.5',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M8.75 11.5h4',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }))
    }

    /**
     * Gear glyph used by the settings menu row.
     * @param size - rendered square size in CSS pixels.
     * @returns the inline SVG element tree.
     */
    function gearGlyph(size) {
      const spokes = []
      for (let index = 0; index < 8; index += 1) {
        const angle = (Math.PI / 4) * index
        spokes.push(h('line', {
          key: String(index),
          x1: 8 + Math.cos(angle) * 4.6,
          y1: 8 + Math.sin(angle) * 4.6,
          x2: 8 + Math.cos(angle) * 6.5,
          y2: 8 + Math.sin(angle) * 6.5,
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }))
      }
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('circle', { cx: 8, cy: 8, r: 2.5, stroke: 'currentColor', strokeWidth: 1.4 }),
        spokes)
    }

    /**
     * Checkbox glyph used by the To-do menu row.
     * @param size - rendered square size in CSS pixels.
     * @returns the inline SVG element tree.
     */
    function todoGlyph(size) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('rect', {
          x: 2.75,
          y: 2.75,
          width: 10.5,
          height: 10.5,
          rx: 2.4,
          stroke: 'currentColor',
          strokeWidth: 1.3,
        }),
        h('path', {
          d: 'm5.4 8.2 1.8 1.8 3.4-3.8',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }))
    }

    /**
     * Trash glyph used by a dialog row's delete button.
     * @param size - rendered square size in CSS pixels.
     * @returns the inline SVG element tree.
     */
    function trashGlyph(size) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', { d: 'M3 4.5h10', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M6.5 4.5V3h3v1.5', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M4.6 4.5l.5 8h5.8l.5-8', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    /**
     * Plus glyph used by the add-row button.
     * @param size - rendered square size in CSS pixels.
     * @returns the inline SVG element tree.
     */
    function plusGlyph(size) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', {
          d: 'M8 3.5v9M3.5 8h9',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }))
    }

    /**
     * Close glyph used by the dialog close button.
     * @param size - rendered square size in CSS pixels.
     * @returns the inline SVG element tree.
     */
    function closeGlyph(size) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', {
          d: 'M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }))
    }

    // -------------------------------------------------------------- helpers

    /**
     * Whether a value is a plain (non-array) object.
     * @param value - candidate value.
     * @returns whether the value is a non-null, non-array object.
     */
    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    }

    /**
     * Whether a value is a `state/get` result body.
     * @param value - candidate RPC value.
     * @returns whether the value carries `revision`, `configured`, `actions`, and `defaults`.
     */
    function isStateValue(value) {
      if (!isRecord(value)) return false
      if (typeof value.revision !== 'number') return false
      if (typeof value.configured !== 'boolean') return false
      if (!Array.isArray(value.defaults)) return false
      return value.actions === null || Array.isArray(value.actions)
    }

    /**
     * Normalize the failure arm of one RPC result.
     * @param result - normalized call result, success or failure.
     * @returns the failure code and message (empty message when the Host sent none).
     */
    function failureOf(result) {
      const failure = isRecord(result) ? result : {}
      return {
        code: typeof failure.code === 'string' && failure.code.length > 0 ? failure.code : 'failed',
        message: typeof failure.message === 'string' ? failure.message : '',
      }
    }

    /**
     * Pick the text a localized failure prefix appends.
     * @param t - locale reader bound to this plugin's namespace.
     * @param failure - normalized failure.
     * @returns the Host message, the Host code when no message came, or the unknown-error copy.
     */
    function detailText(t, failure) {
      if (failure.message.length > 0) return failure.message
      if (failure.code.length > 0 && failure.code !== 'failed') return failure.code
      return t('errorUnknown')
    }

    /**
     * Localized label for one Host default command.
     * @param t - locale reader bound to this plugin's namespace.
     * @param command - default command string from `state/get`.
     * @returns the shipped default's label, or the command itself when unrecognized.
     */
    function defaultLabelText(t, command) {
      if (typeof command !== 'string') return ''
      for (const entry of DEFAULT_LABELS) {
        if (entry.command === command) return t(entry.key)
      }
      return command
    }

    /**
     * Build the editable draft rows for one `state/get` value.
     * @param t - locale reader bound to this plugin's namespace.
     * @param value - validated `state/get` result body.
     * @returns label/command pairs, configured rows first or localized default rows for an unconfigured workspace.
     */
    function initialDraftRows(t, value) {
      const configured = value.configured === true && Array.isArray(value.actions) ? value.actions : null
      if (configured !== null) {
        return configured.map(row => ({
          label: isRecord(row) && typeof row.label === 'string' ? row.label : '',
          command: isRecord(row) && typeof row.command === 'string' ? row.command : '',
        }))
      }
      const defaults = value.defaults.filter(command => typeof command === 'string')
      return defaults.map(command => ({ label: defaultLabelText(t, command), command }))
    }

    /**
     * Call one Host endpoint and normalize both failure channels into a result value.
     * The route answers business failures as `{ ok:false, error }` at HTTP 200;
     * transport failures (auth fence, malformed route response) become `transport`.
     * @param endpoint - Host endpoint name.
     * @param payload - JSON payload for the endpoint.
     * @returns the normalized `{ ok: true, value }` or `{ ok: false, code, message }` arm.
     */
    async function callEndpoint(endpoint, payload) {
      try {
        const response = await fetch(ROUTE_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint, payload }),
        })
        if (response.ok !== true) {
          return { ok: false, code: 'transport', message: 'HTTP ' + response.status }
        }
        const result = await response.json()
        if (isRecord(result) && result.ok === true) return { ok: true, value: result.value }
        const failure = isRecord(result) && isRecord(result.error) ? result.error : {}
        return {
          ok: false,
          code: typeof failure.code === 'string' ? failure.code : 'failed',
          message: typeof failure.message === 'string' ? failure.message : '',
        }
      } catch (error) {
        return {
          ok: false,
          code: 'transport',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    }

    /**
     * Insert this plugin's stylesheet into the document head.
     * @returns a cleanup that removes the inserted element.
     */
    function installStylesheet() {
      const tag = document.createElement('style')
      tag.id = PLUGIN_ID + '-styles'
      tag.setAttribute('data-plugin', PLUGIN_ID)
      tag.textContent = STYLESHEET
      document.head.appendChild(tag)
      return () => {
        tag.remove()
      }
    }

    /**
     * Build one icon + label menu row.
     * @param options - row key, icon element, localized label, click callback, and disabled flag.
     * @returns the menu item element.
     */
    function iconMenuItem(options) {
      return h('button', {
        key: options.key,
        type: 'button',
        role: 'menuitem',
        className: 'dqa-menuItem',
        title: options.title,
        disabled: options.disabled === true,
        onClick: options.onClick,
      },
        h('span', { className: 'dqa-menuIcon', 'aria-hidden': 'true' }, options.icon),
        h('span', { className: 'dqa-menuLabel' }, options.label))
    }

    /**
     * Build one action row: localized label above the dimmed command text.
     * @param row - action index, label, and command to display.
     * @param callbacks - disabled flag and the run callback.
     * @returns the menu item element.
     */
    function actionMenuItem(row, callbacks) {
      return h('button', {
        key: 'action-' + String(row.index),
        type: 'button',
        role: 'menuitem',
        className: 'dqa-menuItem dqa-actionItem',
        title: row.label,
        disabled: callbacks.disabled === true,
        onClick: () => {
          callbacks.onRun(row.index)
        },
      },
        h('span', { className: 'dqa-actionText' },
          h('span', { className: 'dqa-menuLabel' }, row.label),
          h('span', { className: 'dqa-actionCommand' }, row.command)))
    }

    /**
     * Build one horizontal menu divider.
     * @param key - React key for this divider.
     * @returns the separator element.
     */
    function menuSeparator(key) {
      return h('div', { key, className: 'dqa-separator', role: 'separator' })
    }

    // ------------------------------------------------------------ stylesheet

    const STYLESHEET = `
.dqa-trigger {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dqa-trigger svg {
  display: block;
}
@media (hover: hover) {
  .dqa-trigger:hover:not([aria-expanded='true']) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.dqa-trigger[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dqa-trigger:active {
  background: var(--dsw-alias-interactive-bg-active);
}
.dqa-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}

.dqa-menu {
  position: fixed;
  z-index: 1100;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: min(240px, calc(100vw - 16px));
  max-width: min(360px, calc(100vw - 16px));
  max-height: min(70vh, 520px);
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-specific-menu, var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay)));
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(24px) saturate(150%));
  box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  animation: dqa-menu-in 120ms ease-out;
}
.dqa-menuItem {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .dqa-menuItem:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.dqa-menuItem:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}
.dqa-menuItem:disabled {
  opacity: 0.45;
  cursor: default;
}
.dqa-menuItem:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: -2px;
}
.dqa-menuIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.dqa-menuItem:hover:not(:disabled) .dqa-menuIcon {
  color: var(--dsw-alias-label-primary);
}
.dqa-menuLabel {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dqa-actionItem {
  align-items: stretch;
}
.dqa-actionText {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.dqa-actionCommand {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--dsh-font-family-code, var(--dsh-font-family-code-default, monospace));
  font-size: 11px;
  line-height: 15px;
}
.dqa-separator {
  height: 1px;
  margin: 3px 8px;
  background: var(--dsw-alias-border-l2);
}
.dqa-menuHint,
.dqa-menuLoading {
  padding: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 17px;
}
.dqa-menuError {
  margin-top: 2px;
  padding: 6px 8px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 17px;
  overflow-wrap: anywhere;
}

.dqa-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.dqa-mask {
  position: absolute;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: blur(2px);
  animation: dqa-fade-in 140ms ease-out;
}
.dqa-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: min(560px, 100%);
  max-height: min(calc(100vh - 48px), 720px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-panel, 28px);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  animation: dqa-dialog-in 140ms ease-out;
}
.dqa-dialogHead {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: none;
  padding: 22px 14px 0 24px;
}
.dqa-dialogTitle {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dqa-dialogPath {
  flex: none;
  margin: 4px 0 0;
  padding: 0 24px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.dqa-dialogBody {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 auto;
  min-height: 0;
  margin-top: 20px;
  padding: 0 24px;
  overflow-y: auto;
}
.dqa-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dqa-input {
  box-sizing: border-box;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}
.dqa-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.dqa-input:focus {
  outline: none;
  border-color: var(--dsw-alias-brand-primary);
}
.dqa-input:disabled {
  opacity: 0.5;
}
.dqa-inputLabel {
  flex: 0 0 38%;
}
.dqa-inputCommand {
  flex: 1 1 auto;
  font-family: var(--dsh-font-family-code, var(--dsh-font-family-code-default, monospace));
  font-size: 12px;
}
.dqa-iconButton {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dqa-iconButton:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dqa-iconButton:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.dqa-iconButton:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dqa-remove:hover:not(:disabled) {
  color: var(--dsw-alias-state-error-primary);
}
.dqa-add {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.dqa-add:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dqa-add:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.dqa-add:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dqa-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 17px;
}
.dqa-dialogError {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 17px;
  overflow-wrap: anywhere;
}
.dqa-dialogFooter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
  padding: 20px 24px 22px;
}
.dqa-footerRight {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dqa-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  height: 32px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.dqa-button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dqa-button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.dqa-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dqa-buttonQuiet {
  color: var(--dsw-alias-label-secondary);
}
.dqa-buttonQuiet:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}
.dqa-buttonPrimary {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-primary));
}
.dqa-buttonPrimary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-interactive-bg-active));
}

@keyframes dqa-menu-in {
  from {
    opacity: 0;
    transform: translateY(-2px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes dqa-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes dqa-dialog-in {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dqa-menu,
  .dqa-dialog,
  .dqa-mask {
    animation: none;
  }
}
@media (width<=520px) {
  .dqa-overlay {
    padding: 12px;
  }
  .dqa-dialogHead {
    padding: 16px 12px 0 16px;
  }
  .dqa-dialogPath {
    padding: 4px 16px 0;
  }
  .dqa-dialogBody {
    padding: 0 16px;
  }
  .dqa-dialogFooter {
    padding: 16px;
  }
}
`

    // ----------------------------------------------------------------- menu

    /**
     * An anchored quick-actions dropdown.
     *
     * Rendered through `createPortal` into `document.body` so the header's
     * overflow and stacking never clip it. Position is fixed, computed from
     * the trigger's viewport rect and clamped inside the viewport; when the
     * space below is short the menu flips above the trigger. Outside
     * pointer-down, Escape, window scroll, and window resize close it.
     * @param props - locale reader, trigger ref, loaded state, busy/error flags, and callbacks.
     * @returns the portaled menu element tree.
     */
    function QuickActionsMenu(props) {
      const t = props.t
      const menuRef = React.useRef(null)
      const positionState = React.useState(null)
      const position = positionState[0]
      const setPosition = positionState[1]
      const hasDirectory = typeof props.directory === 'string' && props.directory.length > 0

      /**
       * Place the fixed menu against its trigger, clamped and flipped inside the viewport.
       * @returns nothing.
       */
      const place = React.useCallback(() => {
        const element = menuRef.current
        const anchor = props.anchorRef.current
        if (element === null || anchor === null) return
        const rect = anchor.getBoundingClientRect()
        const width = element.offsetWidth
        const height = element.offsetHeight
        const viewportWidth = window.innerWidth
        const viewportHeight = window.innerHeight
        const maxLeft = Math.max(MENU_MARGIN, viewportWidth - width - MENU_MARGIN)
        let left = Math.max(MENU_MARGIN, Math.min(rect.right - width, maxLeft))
        const maxTop = Math.max(MENU_MARGIN, viewportHeight - height - MENU_MARGIN)
        let top = rect.bottom + MENU_GAP
        if (top + height > viewportHeight - MENU_MARGIN) {
          const above = rect.top - height - MENU_GAP
          top = above >= MENU_MARGIN ? above : maxTop
        }
        top = Math.max(MENU_MARGIN, Math.min(top, maxTop))
        setPosition(current => current !== null && current.left === left && current.top === top
          ? current
          : { left, top })
      }, [props.anchorRef, setPosition])

      React.useEffect(() => {
        place()
        const frame = typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame(place)
          : null
        /** Close on Escape without letting the key reach the app shell. @param event - key event. @returns nothing. */
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
        }
        /** Close on a pointer-down outside the menu and its trigger. @param event - pointer event. @returns nothing. */
        const onPointerDown = (event) => {
          const element = menuRef.current
          const anchor = props.anchorRef.current
          if (element !== null && element.contains(event.target)) return
          if (anchor !== null && anchor.contains(event.target)) return
          props.onClose()
        }
        /** Close on window scroll, except the menu's own list scrolling. @param event - scroll event. @returns nothing. */
        const onScroll = (event) => {
          const element = menuRef.current
          if (element !== null && event.target instanceof Node && element.contains(event.target)) return
          props.onClose()
        }
        /** Close on window resize. @returns nothing. */
        const onResize = () => {
          props.onClose()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onResize)
        return () => {
          if (frame !== null) window.cancelAnimationFrame(frame)
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onResize)
        }
      }, [place, props.onClose, props.anchorRef])

      React.useEffect(() => {
        place()
      }, [place, props.state, props.loading, props.busy, props.error, props.directory])

      /** @type {Array<ReturnType<typeof h>>} */
      const children = []
      if (!hasDirectory) {
        children.push(h('div', { key: 'no-directory', className: 'dqa-menuHint', role: 'none' }, t('menuNoDirectory')))
      } else {
        children.push(iconMenuItem({
          key: 'terminal',
          icon: terminalGlyph(14),
          label: t('menuOpenTerminal'),
          onClick: props.onRunTerminal,
          disabled: props.busy,
        }))
        children.push(menuSeparator('separator-terminal'))
        if (props.loading === true) {
          children.push(h('div', { key: 'loading', className: 'dqa-menuLoading', role: 'none' }, t('menuLoading')))
        } else if (isStateValue(props.state)) {
          const state = props.state
          const source = state.configured === true && Array.isArray(state.actions)
            ? state.actions
            : state.configured === false && Array.isArray(state.defaults)
              ? state.defaults.map(command => ({ label: defaultLabelText(t, command), command }))
              : []
          const rows = source.map((row, index) => ({
            index,
            label: isRecord(row) && typeof row.label === 'string' ? row.label : '',
            command: isRecord(row) && typeof row.command === 'string' ? row.command : '',
          }))
          if (rows.length === 0) {
            children.push(h('div', { key: 'empty', className: 'dqa-menuHint', role: 'none' }, t('menuEmpty')))
          } else {
            for (const row of rows) {
              children.push(actionMenuItem(row, { disabled: props.busy, onRun: props.onRunAction }))
            }
          }
        }
        children.push(menuSeparator('separator-settings'))
        children.push(iconMenuItem({
          key: 'settings',
          icon: gearGlyph(14),
          label: t('menuSettings'),
          onClick: props.onOpenSettings,
          disabled: props.busy,
        }))
        children.push(menuSeparator('separator-plus'))
        children.push(iconMenuItem({
          key: 'plus-todo',
          icon: todoGlyph(14),
          label: t('menuOpenTodo'),
          onClick: props.onOpenPlusTodo,
          disabled: props.busy,
        }))
        if (props.error !== null && props.error !== undefined) {
          children.push(h('div', { key: 'error', className: 'dqa-menuError', role: 'alert' },
            t('menuFailure', { message: detailText(t, props.error) })))
        }
      }

      const style = position === null
        ? { visibility: 'hidden', left: 0, top: 0 }
        : { left: position.left, top: position.top }
      return ReactDOM.createPortal(
        h('div', {
          ref: menuRef,
          className: 'dqa-menu',
          role: 'menu',
          'aria-label': t('menuLabel'),
          'aria-busy': props.busy === true ? 'true' : undefined,
          style,
        }, children),
        document.body)
    }

    // --------------------------------------------------------------- dialog

    /**
     * The standalone quick-action settings dialog.
     *
     * Kept independent from the app's Settings panel: it fetches its own state
     * on mount (fresh revision and values), edits a local draft, and never
     * writes before Save or Restore defaults. Escape, the close button, and a
     * mask pointer-down close it; the first label input takes focus when the
     * draft is ready.
     * @param props - locale reader, workspace key and directory, RPC callbacks, and lifecycle callbacks.
     * @returns the portaled dialog element tree.
     */
    function QuickActionsDialog(props) {
      const t = props.t
      const workspaceKey = props.workspaceKey
      const readState = props.readState
      const phaseState = React.useState('loading')
      const phase = phaseState[0]
      const setPhase = phaseState[1]
      const revisionState = React.useState(null)
      const revision = revisionState[0]
      const setRevision = revisionState[1]
      const rowsState = React.useState([])
      const rows = rowsState[0]
      const setRows = rowsState[1]
      const errorState = React.useState(null)
      const error = errorState[0]
      const setError = errorState[1]
      const savingState = React.useState(false)
      const saving = savingState[0]
      const setSaving = savingState[1]
      const firstInputRef = React.useRef(null)
      const nextRowId = React.useRef(1)
      const aliveRef = React.useRef(true)

      React.useEffect(() => {
        aliveRef.current = true
        return () => {
          aliveRef.current = false
        }
      }, [])

      React.useEffect(() => {
        let active = true
        /** Fetch fresh state and adopt it as the draft. @returns resolves after the request settles. */
        const load = async () => {
          setPhase('loading')
          setError(null)
          const result = await readState(workspaceKey)
          if (!active) return
          if (result.ok === true && isStateValue(result.value)) {
            const value = result.value
            setRevision(value.revision)
            setRows(initialDraftRows(t, value).map(row => ({
              id: nextRowId.current++,
              label: row.label,
              command: row.command,
            })))
            setPhase('ready')
            return
          }
          setError(t('loadFailed', { message: detailText(t, failureOf(result)) }))
          setPhase('failed')
        }
        void load()
        return () => {
          active = false
        }
      }, [workspaceKey, readState])

      React.useEffect(() => {
        if (phase !== 'ready') return
        const input = firstInputRef.current
        if (input !== null && typeof input.focus === 'function') input.focus()
      }, [phase])

      React.useEffect(() => {
        /** Close on Escape without letting the key reach the layer below. @param event - key event. @returns nothing. */
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          props.onClose()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [props.onClose])

      /** Re-read the Host revision after a conflict. @returns resolves after the request settles. */
      const refreshRevision = async () => {
        const result = await readState(workspaceKey)
        if (!aliveRef.current) return
        if (result.ok === true && isStateValue(result.value)) setRevision(result.value.revision)
      }

      /** Replace one draft row field. @param id - row identity. @param field - `label` or `command`. @param value - next field text. @returns nothing. */
      const updateRow = (id, field, value) => {
        setRows(current => current.map(row => (row.id === id ? { ...row, [field]: value } : row)))
      }

      /** Remove one draft row. @param id - row identity. @returns nothing. */
      const removeRow = (id) => {
        setRows(current => current.filter(row => row.id !== id))
      }

      /** Append one empty draft row. @returns nothing. */
      const addRow = () => {
        setRows(current => [...current, { id: nextRowId.current++, label: '', command: '' }])
      }

      const filledRows = rows.filter(row => row.label.trim().length > 0 || row.command.trim().length > 0)
      const incomplete = rows.some(row => {
        const hasLabel = row.label.trim().length > 0
        const hasCommand = row.command.trim().length > 0
        return hasLabel !== hasCommand
      })
      const canSave = phase === 'ready' && revision !== null && !saving && !incomplete
      const directoryText = typeof props.directory === 'string' && props.directory.length > 0
        ? props.directory
        : t('menuNoDirectory')

      /** Persist the draft on the Host and close on success. @returns resolves after the request settles. */
      const save = async () => {
        if (!canSave) return
        setSaving(true)
        setError(null)
        const actions = filledRows.map(row => ({ label: row.label.trim(), command: row.command.trim() }))
        const result = await props.saveState(workspaceKey, actions, revision)
        if (!aliveRef.current) return
        setSaving(false)
        if (result.ok === true) {
          props.onChanged()
          props.onClose()
          return
        }
        const failure = failureOf(result)
        if (failure.code === 'conflict') {
          setError(t('conflict'))
          await refreshRevision()
          return
        }
        setError(t('saveFailed', { message: detailText(t, failure) }))
      }

      /** Clear the workspace's saved list so the Host defaults apply, then close. @returns resolves after the request settles. */
      const restoreDefaults = async () => {
        if (saving || revision === null) return
        setSaving(true)
        setError(null)
        const result = await props.resetState(workspaceKey, revision)
        if (!aliveRef.current) return
        setSaving(false)
        if (result.ok === true) {
          props.onChanged()
          props.onClose()
          return
        }
        const failure = failureOf(result)
        if (failure.code === 'conflict') {
          setError(t('conflict'))
          await refreshRevision()
          return
        }
        setError(t('saveFailed', { message: detailText(t, failure) }))
      }

      return ReactDOM.createPortal(
        h('div', { className: 'dqa-overlay' },
          h('div', {
            className: 'dqa-mask',
            'aria-hidden': 'true',
            onPointerDown: props.onClose,
          }),
          h('div', {
            className: 'dqa-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': DIALOG_TITLE_ID,
          },
            h('div', { className: 'dqa-dialogHead' },
              h('h2', { className: 'dqa-dialogTitle', id: DIALOG_TITLE_ID }, t('modalTitle')),
              h('button', {
                type: 'button',
                className: 'dqa-iconButton',
                title: t('close'),
                'aria-label': t('close'),
                disabled: saving,
                onClick: props.onClose,
              }, closeGlyph(16))),
            h('p', { className: 'dqa-dialogPath', title: directoryText }, directoryText),
            h('div', { className: 'dqa-dialogBody' },
              phase === 'loading'
                ? h('p', { className: 'dqa-menuLoading' }, t('menuLoading'))
                : null,
              phase === 'failed'
                ? h('p', { className: 'dqa-dialogError', role: 'alert' }, error === null ? '' : error)
                : null,
              phase === 'ready'
                ? rows.map((row, index) => h('div', { key: row.id, className: 'dqa-row' },
                  h('input', {
                    ref: index === 0 ? firstInputRef : undefined,
                    className: 'dqa-input dqa-inputLabel',
                    type: 'text',
                    value: row.label,
                    placeholder: t('labelPlaceholder'),
                    'aria-label': t('labelName'),
                    spellCheck: false,
                    disabled: saving,
                    onChange: event => updateRow(row.id, 'label', event.target.value),
                  }),
                  h('input', {
                    className: 'dqa-input dqa-inputCommand',
                    type: 'text',
                    value: row.command,
                    placeholder: t('commandPlaceholder'),
                    'aria-label': t('labelCommand'),
                    spellCheck: false,
                    disabled: saving,
                    onChange: event => updateRow(row.id, 'command', event.target.value),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'dqa-iconButton dqa-remove',
                    title: t('remove'),
                    'aria-label': t('removeAction'),
                    disabled: saving,
                    onClick: () => removeRow(row.id),
                  }, trashGlyph(15))))
                : null,
              phase === 'ready'
                ? h('button', { type: 'button', className: 'dqa-add', disabled: saving, onClick: addRow },
                  plusGlyph(14),
                  t('addAction'))
                : null,
              phase === 'ready' && incomplete
                ? h('p', { className: 'dqa-hint' }, t('incompleteHint'))
                : null,
              phase === 'ready' && error !== null
                ? h('p', { className: 'dqa-dialogError', role: 'alert' }, error)
                : null),
            h('div', { className: 'dqa-dialogFooter' },
              h('button', {
                type: 'button',
                className: 'dqa-button dqa-buttonQuiet',
                disabled: phase !== 'ready' || saving,
                onClick: restoreDefaults,
              }, t('restoreDefaults')),
              h('div', { className: 'dqa-footerRight' },
                h('button', {
                  type: 'button',
                  className: 'dqa-button',
                  disabled: saving,
                  onClick: props.onClose,
                }, t('cancel')),
                h('button', {
                  type: 'button',
                  className: 'dqa-button dqa-buttonPrimary',
                  disabled: !canSave,
                  onClick: save,
                }, saving ? t('saving') : t('save')))))),
        document.body)
    }

    // --------------------------------------------------------------- button

    /**
     * Session-header quick-actions control.
     *
     * Derives the workspace key and directory from the session-scope props,
     * owns the menu/dialog open state and the in-flight request state, and
     * forwards failures into localized rows instead of throwing.
     * @param props - framework session props, the locale reader, and the injected quick-action callbacks.
     * @returns the trigger button plus the portaled menu and dialog trees.
     */
    function QuickActionsButton(props) {
      const t = props.t
      const sessionId = props.sessionId
      const cwd = props.useSessions(state => state?.byId?.[sessionId]?.cwd)
      const workspace = props.useWorkspaces(state => {
        const items = state?.items
        if (!Array.isArray(items)) return undefined
        for (const item of items) {
          if (item !== null && item !== undefined && Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId)) {
            return item
          }
        }
        return undefined
      })

      const absoluteCwd = typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
      const workspaceId = workspace !== null && workspace !== undefined
        && typeof workspace.workspaceId === 'string' && workspace.workspaceId.length > 0
        ? workspace.workspaceId
        : undefined
      const workspacePath = workspace !== null && workspace !== undefined
        && typeof workspace.path === 'string' && workspace.path.length > 0
        ? workspace.path
        : undefined
      const workspaceKey = workspaceId !== undefined
        ? workspaceId
        : absoluteCwd === undefined ? undefined : 'path:' + absoluteCwd
      const directory = workspacePath !== undefined ? workspacePath : absoluteCwd

      const openState = React.useState(false)
      const open = openState[0]
      const setOpen = openState[1]
      const menuStateState = React.useState(null)
      const menuState = menuStateState[0]
      const setMenuState = menuStateState[1]
      const loadingState = React.useState(false)
      const loading = loadingState[0]
      const setLoading = loadingState[1]
      const busyState = React.useState(false)
      const busy = busyState[0]
      const setBusy = busyState[1]
      const errorState = React.useState(null)
      const error = errorState[0]
      const setError = errorState[1]
      const dialogState = React.useState(false)
      const dialogOpen = dialogState[0]
      const setDialogOpen = dialogState[1]
      const triggerRef = React.useRef(null)
      const requestRef = React.useRef(0)
      const loadedKeyRef = React.useRef(null)
      const aliveRef = React.useRef(true)

      React.useEffect(() => {
        aliveRef.current = true
        return () => {
          aliveRef.current = false
        }
      }, [])

      /** Fetch the active workspace's quick actions for the menu. @returns resolves after the request settles. */
      const loadState = React.useCallback(async () => {
        if (workspaceKey === undefined) {
          setLoading(false)
          return
        }
        loadedKeyRef.current = workspaceKey
        const request = requestRef.current + 1
        requestRef.current = request
        setLoading(true)
        setError(null)
        const result = await props.readState(workspaceKey)
        if (requestRef.current !== request) return
        setLoading(false)
        if (result.ok === true && isStateValue(result.value)) {
          setMenuState(result.value)
          return
        }
        setMenuState(null)
        setError(failureOf(result))
      }, [workspaceKey, props.readState])

      /** Re-read the configuration after the dialog changed it. @returns resolves after the refresh settles. */
      const refreshSilently = React.useCallback(async () => {
        if (workspaceKey === undefined) return
        const result = await props.readState(workspaceKey)
        if (!aliveRef.current) return
        if (result.ok === true && isStateValue(result.value)) setMenuState(result.value)
      }, [workspaceKey, props.readState])

      /** Close the dropdown and drop its transient state. @returns nothing. */
      const closeMenu = React.useCallback(() => {
        setOpen(false)
        setError(null)
        loadedKeyRef.current = null
      }, [])

      /** Close the settings dialog. @returns nothing. */
      const closeDialog = React.useCallback(() => {
        setDialogOpen(false)
      }, [])

      /** Refresh the cached menu state after a dialog write. @returns nothing. */
      const onDialogChanged = React.useCallback(() => {
        void refreshSilently()
      }, [refreshSilently])

      React.useEffect(() => {
        if (!open) return
        if (loadedKeyRef.current === workspaceKey) return
        void loadState()
      }, [open, workspaceKey, loadState])

      /** Open the dropdown with fresh state, or close it. @returns nothing. */
      const toggleMenu = () => {
        if (open) {
          closeMenu()
          return
        }
        setError(null)
        setOpen(true)
      }

      /** Close the dropdown and open the settings dialog. @returns nothing. */
      const openSettings = () => {
        setOpen(false)
        setError(null)
        loadedKeyRef.current = null
        setDialogOpen(true)
      }

      /** Open the To-do panel, or explain the missing companion plugin. @returns nothing. */
      const openPlusTodo = () => {
        closeMenu()
        if (plusPresent('dsh-todo')) {
          window.dispatchEvent(new CustomEvent('dsh-plus:open', { detail: { view: 'todo' } }))
          return
        }
        plusOpenInstallHint('dsh-todo', { zh: '「打开待办面板」需要「待办」插件。', en: '“Open To-do panel” requires the To-do plugin.' })
      }

      /** Open a terminal at the workspace directory; close the dropdown on success. @returns resolves after the request settles. */
      const runTerminal = async () => {
        if (busy || directory === undefined) return
        setBusy(true)
        setError(null)
        const result = await props.openTerminal(directory)
        if (!aliveRef.current) return
        setBusy(false)
        if (result.ok === true) {
          closeMenu()
          return
        }
        setError(failureOf(result))
      }

      /** Run one configured action and close the dropdown on success. @param index - action index in the displayed list. @returns resolves after the request settles. */
      const runAction = async (index) => {
        if (busy || directory === undefined || workspaceKey === undefined) return
        setBusy(true)
        setError(null)
        const result = await props.runAction(workspaceKey, index, directory)
        if (!aliveRef.current) return
        setBusy(false)
        if (result.ok === true) {
          closeMenu()
          return
        }
        setError(failureOf(result))
      }

      return h(React.Fragment, null,
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 'dqa-trigger',
          title: t('button'),
          'aria-label': t('button'),
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          onClick: toggleMenu,
        }, terminalGlyph(16)),
        open
          ? h(QuickActionsMenu, {
            t,
            anchorRef: triggerRef,
            state: menuState,
            loading,
            busy,
            error,
            directory,
            onClose: closeMenu,
            onRunTerminal: runTerminal,
            onRunAction: runAction,
            onOpenSettings: openSettings,
            onOpenPlusTodo: openPlusTodo,
          })
          : null,
        dialogOpen && workspaceKey !== undefined
          ? h(QuickActionsDialog, {
            t,
            workspaceKey,
            directory,
            readState: props.readState,
            saveState: props.saveState,
            resetState: props.resetState,
            onClose: closeDialog,
            onChanged: onDialogChanged,
          })
          : null)
    }

    // ------------------------------------------------------------ dictionaries

    const ZH = {
      button: '快速操作',
      menuLabel: '快速操作菜单',
      menuOpenTerminal: '在终端中打开项目',
      menuSettings: '快速方式设置…',
      menuOpenTodo: '打开待办面板',
      menuEmpty: '还没有快速方式，去设置中添加',
      menuNoDirectory: '没有可用的工作区目录',
      menuLoading: '加载中…',
      menuFailure: '操作失败：{message}',
      loadFailed: '无法读取快速方式配置：{message}',
      errorUnknown: '未知错误',
      defaultBuild: '构建项目',
      defaultDev: '启动开发服务器',
      modalTitle: '快速方式',
      labelName: '名称',
      labelCommand: '命令',
      labelPlaceholder: '例如：构建',
      commandPlaceholder: '例如：npm run build',
      remove: '删除',
      removeAction: '删除这一项',
      addAction: '添加一项',
      restoreDefaults: '恢复默认',
      cancel: '取消',
      save: '保存',
      saving: '保存中…',
      incompleteHint: '请为每一行填写名称和命令。',
      saveFailed: '保存失败：{message}',
      conflict: '这些快速方式已在其他窗口中被修改，已重新加载。请检查后再保存。',
      close: '关闭',
    }

    const EN = {
      button: 'Quick actions',
      menuLabel: 'Quick actions menu',
      menuOpenTerminal: 'Open project in terminal',
      menuSettings: 'Quick action settings…',
      menuOpenTodo: 'Open To-do panel',
      menuEmpty: 'No quick actions yet — add them in settings',
      menuNoDirectory: 'No workspace directory available',
      menuLoading: 'Loading…',
      menuFailure: 'Action failed: {message}',
      loadFailed: 'Could not load quick actions: {message}',
      errorUnknown: 'Unknown error',
      defaultBuild: 'Build project',
      defaultDev: 'Start dev server',
      modalTitle: 'Quick actions',
      labelName: 'Name',
      labelCommand: 'Command',
      labelPlaceholder: 'For example: Build',
      commandPlaceholder: 'For example: npm run build',
      remove: 'Delete',
      removeAction: 'Delete this action',
      addAction: 'Add action',
      restoreDefaults: 'Restore defaults',
      cancel: 'Cancel',
      save: 'Save',
      saving: 'Saving…',
      incompleteHint: 'Give every row a name and a command.',
      saveFailed: 'Save failed: {message}',
      conflict: 'These quick actions were changed in another window and have been reloaded. Review them and save again.',
      close: 'Close',
    }

    // -------------------------------------------------------------- plugin

    /**
     * Mount the locale dictionaries, the plugin stylesheet, and the header
     * contribution. Every registration rides a Cordis effect so plugin
     * disposal removes the button, menu, dialog, and style element together.
     * @param ctx - browser Cordis context.
     * @returns nothing.
     */
    function apply(ctx) {
      plusInit(ctx, PLUGIN_ID, PLUGIN_VERSION)
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'quick-actions: dictionaries')
      ctx.effect(installStylesheet, 'quick-actions: stylesheet')
      ctx.slots.inject(SLOT_NAME, () => ctx.slots.register({
        name: SLOT_NAME,
        id: PLUGIN_ID,
        order: 10,
        locale: NS,
        label: () => t('button'),
        inject: () => ({
          call: (endpoint, payload) => callEndpoint(endpoint, payload),
          readState: workspaceKey => callEndpoint('state/get', { workspaceKey }),
          openTerminal: cwd => callEndpoint('terminal/open', { cwd }),
          runAction: (workspaceKey, index, cwd) => callEndpoint('action/run', { workspaceKey, index, cwd }),
          saveState: (workspaceKey, actions, expectedRevision) => callEndpoint('state/save', { workspaceKey, actions, expectedRevision }),
          resetState: (workspaceKey, expectedRevision) => callEndpoint('state/reset', { workspaceKey, expectedRevision }),
        }),
      }, QuickActionsButton))
    }

    exports.name = PLUGIN_ID
    exports.inject = ['slots', 'locale']
    exports.apply = apply
    return module.exports
  },
})
