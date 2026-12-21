/**
 * Cross-plugin navigation to the Plugins page.
 *
 * DSH gates service access by a client module's `inject` list: reading an
 * undeclared service throws `cannot get property "<name>" without inject`.
 * `layout` is therefore declared by the module, while `pluginNavigation`
 * (provided by the Plugins page itself, so it may appear late or be absent
 * when that page is not mounted) is reached through `ctx.inject`.
 *
 * The owner of the drawer asks for one row's package and gets back whether
 * the request was handed to the app; a `false` lets the caller show a notice
 * instead of pretending the button worked.
 */

/** The Plugins page's cross-plugin navigation face. */
export interface PluginNavigationFace {
  openBundle(packageName: string): void
  openList?(...args: never[]): void
}

/** The layout service's panel selector. */
export interface LayoutFace {
  selectPanel(id: string | null): void
}

export interface PluginsOpenerDeps {
  layout: LayoutFace
  /** Reads the optional service at call time; `null` until the page provides it. */
  navigation: () => PluginNavigationFace | null
  /** Receives the reason a navigation attempt failed, for logs. */
  onFailure?: (error: unknown) => void
}

/**
 * Whether a Loader row name is an installable package the Plugins page can
 * show as a bundle. Framework rows (`cordis:include`) and rows inside a
 * package (`dsh-flash-presets/fl-bash`) are not; for those the page's list is
 * the only honest destination.
 *
 * @param name - the row's module specifier.
 * @returns whether `pluginNavigation.openBundle` has a bundle to open.
 */
export function isPackageName(name: string): boolean {
  if (name === '' || name.startsWith('cordis:') || name === 'cordis') return false
  if (name.startsWith('@')) {
    const parts = name.split('/')
    return parts.length === 2 && parts[0].length > 1 && parts[1].length > 0
  }
  return !name.includes('/') && !name.includes(':')
}

/**
 * Build the "open this row on the Plugins page" action.
 *
 * Preference order: the Plugins page's own `openBundle` (it opens the bundle's
 * details and switches the tab), then the bare panel switch. The panel id is
 * the one the shipped Plugin Manager registers (`'plugins'`).
 *
 * @param deps - the services and the optional-service reader.
 * @returns whether the navigation was started.
 */
export function createPluginsOpener(deps: PluginsOpenerDeps): (packageName: string) => boolean {
  return packageName => {
    const navigation = deps.navigation()
    if (navigation !== null && isPackageName(packageName) && typeof navigation.openBundle === 'function') {
      try {
        navigation.openBundle(packageName)
        return true
      } catch (error) {
        deps.onFailure?.(error)
      }
    }
    try {
      deps.layout.selectPanel('plugins')
      return true
    } catch (error) {
      deps.onFailure?.(error)
      return false
    }
  }
}

/**
 * Services this client module declares. Cordis refuses to read a service that
 * is not listed here, so dropping `layout` silently breaks every navigation
 * action in the plugin (the drawer button showed no error and did nothing).
 */
export const CLIENT_INJECT = Object.freeze(['slots', 'locale', 'layout'])
