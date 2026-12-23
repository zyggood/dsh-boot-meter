/**
 * The client half of `dsh-boot-meter`.
 *
 * A DSH web plugin factory: the shell loads `lib/client.js` into its module
 * table, calls `apply(ctx)` with the client context, and this file registers
 * one sidebar panel (icon + page), one card on the Plugins page, and the
 * stylesheet. Everything registers through `ctx.effect`, so unloading the
 * plugin removes every listener, style tag and slot entry.
 *
 * Text lives in `locale/en.json` and `locale/zh.json` and is bundled here, so
 * the dictionaries the Host reads for the plugin's display metadata and the
 * strings the page renders have one source.
 */
import en from '../locale/en.json'
import zh from '../locale/zh.json'

import { scheduleFirstVisibleReady } from './api'
import { PanelIcon } from './Icon'
import { MiniCard } from './MiniCard'
import { makeDashboard } from './Dashboard'
import { CLIENT_INJECT, createPluginsOpener, type PluginNavigationFace } from './nav'
import { STYLES } from './styles'

/** Locale namespace owned by this plugin. */
const NS = 'dsh-boot-meter'

/** Package name: the sidebar panel id and the plugin card's key. */
const PACKAGE_NAME = 'dsh-boot-meter'

/** Sidebar order; after the shipped panels, before third-party experiments. */
const PANEL_ORDER = 90

/** Dictionaries registered with the client locale service. */
const DICTS = { en: en.client, zh: zh.client }

/** Shape returned to the shell's module loader. */
interface ClientModule {
  name: string
  inject: string[]
  apply(ctx: ClientContext): void
}

/** The client context surface this plugin touches. */
interface ClientContext {
  slots: {
    inject(name: string, factory: () => () => void): unknown
    register(options: Record<string, unknown>, component: (props: any) => unknown): () => void
  }
  locale: {
    register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void
    bind(namespace: string): (key: string, params?: Record<string, string | number>) => string
  }
  /** Waits for services that may appear after this module applies. */
  inject(names: string[], callback: (scoped: any) => void): unknown
  /** Panel selection; declared in `inject`, so it resolves. */
  layout: { selectPanel(id: string | null): void }
  effect(effect: () => () => void, label?: string): unknown
}

/**
 * Register the stylesheet once and return its remover.
 * @returns the disposer.
 */
function installStyles(): () => void {
  const tag = document.createElement('style')
  tag.dataset.plugin = PACKAGE_NAME
  tag.textContent = STYLES
  document.head.appendChild(tag)
  return () => {
    tag.remove()
  }
}

/**
 * The plugin body.
 * @param ctx - the client plugin context.
 */
function apply(ctx: ClientContext): void {
  ctx.effect(installStyles, 'boot-meter: stylesheet')
  ctx.effect(() => ctx.locale.register(NS, DICTS), 'boot-meter: dictionaries')
  ctx.effect(scheduleFirstVisibleReady, 'boot-meter: window ready')

  const t = ctx.locale.bind(NS)

  /**
   * The Plugins page provides `pluginNavigation` when it mounts, which can be
   * after this module; `ctx.inject` is the only legal way to read it.
   */
  let pluginNavigation: PluginNavigationFace | null = null
  ctx.inject(['pluginNavigation'], (scoped: { pluginNavigation: PluginNavigationFace }) => {
    pluginNavigation = scoped.pluginNavigation
  })
  const openPlugins = createPluginsOpener({
    layout: ctx.layout,
    navigation: () => pluginNavigation,
    onFailure: error => {
      console.warn('[dsh-boot-meter] could not open the Plugins page', error)
    },
  })
  const Dashboard = makeDashboard(t, openPlugins)

  /** Open this plugin's full page, degrading to a no-op when it is not mounted. */
  const openDashboard = (): void => {
    try {
      ctx.layout.selectPanel(PACKAGE_NAME)
    } catch {
      // The panel is registered right below; a failure here means the layout
      // service is not ready yet, and the sidebar entry is one click away.
    }
  }

  // The sidebar icon, and the page it selects in the main column.
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { name: 'sidebar.panellist', id: PACKAGE_NAME, order: PANEL_ORDER, label: () => t('panel.title'), locale: NS },
    (props: { size?: number; active?: boolean }) => PanelIcon(props),
  )) as () => void, 'boot-meter: sidebar entry')

  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
    { name: 'main', key: PACKAGE_NAME, locale: NS },
    () => Dashboard(),
  )) as () => void, 'boot-meter: dashboard page')

  // The plugin card on the Plugins page.
  ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
    { name: 'plugins.bundle.config', key: PACKAGE_NAME, locale: NS },
    (props: { view?: 'summary' | 'page' }) => MiniCard({ t, view: props?.view, open: openDashboard }),
  )) as () => void, 'boot-meter: plugins-page card')
}

declare const module: { exports: ClientModule }

const clientModule: ClientModule = {
  name: PACKAGE_NAME,
  // `layout` is mandatory here: both the sidebar entry and the drawer's
  // "open the Plugins page" action go through it. Without it in this list,
  // cordis refuses the property read and the button silently does nothing.
  inject: [...CLIENT_INJECT],
  apply,
}

module.exports = clientModule
