/** Registration: one sidebar entry and one main panel, both keyed by PANEL_ID. */
const PANEL_ID = 'paper-graph'

function PaperGraphIcon(props) {
  const size = props && props.size ? props.size : 20
  const active = Boolean(props && props.active)
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: active ? 1.9 : 1.6,
      strokeLinecap: 'round',
      'aria-hidden': 'true',
    },
    h('circle', { cx: 12, cy: 12, r: 2.1, fill: 'currentColor', stroke: 'none' }),
    h('ellipse', { cx: 12, cy: 12, rx: 9.2, ry: 3.9, transform: 'rotate(-24 12 12)' }),
    h('ellipse', { cx: 12, cy: 12, rx: 9.2, ry: 3.9, transform: 'rotate(38 12 12)' }),
    h('circle', { cx: 19.6, cy: 8.2, r: 1.25, fill: 'currentColor', stroke: 'none' }),
    h('circle', { cx: 5.4, cy: 16.4, r: 1.25, fill: 'currentColor', stroke: 'none' }),
  )
}

function apply(ctx) {
  // One dictionary, read through the live locale so a language switch needs no reload.
  const getLocale = () => ctx.locale?.getLocale?.()
  const t = makeTranslate(getLocale)

  /**
   * The panel's own language bridge: it prefers a page-local override and falls
   * back to the DSH locale, and it fans out both the override and the Client
   * locale notifications so a mounted panel re-renders on either change.
   */
  const locale = {
    active: () => activeLocaleId(getLocale),
    override: () => readLangOverride(),
    setOverride: (value) => writeLangOverride(value),
    subscribe: (listener) => {
      const offOverride = subscribeLangOverride(listener)
      let offService = () => {}
      try {
        offService = ctx.locale?.subscribe?.(() => listener(readLangOverride())) ?? (() => {})
      } catch {
        // a locale service without subscribe still works through the override listener
      }
      return () => {
        offOverride()
        try {
          offService()
        } catch {
          // already disposed
        }
      }
    },
  }

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 30,
            label: () => t('panel.title'),
          },
          PaperGraphIcon,
        ),
      ),
    'paper-graph: sidebar entry',
  )

  ctx.effect(
    () =>
      ctx.slots.inject('main', function* mainPanel() {
        yield ctx.slots.register({ name: 'main', key: PANEL_ID, inject: () => ({ t, locale }) }, PaperGraphPanel)
      }),
    'paper-graph: main panel',
  )
}
