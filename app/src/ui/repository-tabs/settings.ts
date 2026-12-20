const controls = {
  height: ['40px', '36px', '44px', '48px'],
  text: ['12px', '13px', '14px'],
  font: ['System', 'Segoe UI', 'Inter', 'Roboto', 'Arial'],
  weight: ['Semibold', 'Regular', 'Bold'],
  padding: ['Default', '8px', '12px', '16px', '20px'],
  descriptions: ['Visible', 'Hidden'],
  tabs: ['Above toolbar', 'Below toolbar'],
  width: ['240px', '160px', '200px', '280px', '320px'],
  close: ['Always', 'On hover or focus', 'Active tab only'],
  indicator: ['Bottom', 'Top', 'Outline'],
  accent: ['Theme', 'Blue', 'Violet', 'Teal', 'Orange', 'Pink'],
} as const

type TabSetting = keyof typeof controls
const settingNames = Object.keys(controls) as TabSetting[]
type TabSettings = Readonly<Partial<Record<TabSetting, string>>>

const storageKey = 'desktop-customization-v1'
const accents: Record<string, string> = {
  Blue: '#4493f8',
  Violet: '#a371f7',
  Teal: '#2bbbad',
  Orange: '#f0883e',
  Pink: '#db61a2',
}
const weights: Record<string, string> = {
  Regular: '400',
  Semibold: '600',
  Bold: '700',
}

// Read only known tab controls from earlier workspace settings.
export function parseTabSettings(json: string): TabSettings {
  try {
    const values = JSON.parse(json)?.values
    const result: Partial<Record<TabSetting, string>> = {}
    for (const name of settingNames) {
      const value = values?.[name]
      if (controls[name].some(item => item === value)) {
        result[name] = value
      }
    }
    return result
  } catch {
    return {}
  }
}

export function loadTabSettings(): TabSettings {
  try {
    return parseTabSettings(localStorage.getItem(storageKey) ?? '{}')
  } catch {
    return {}
  }
}

export function applyTabSettings(values: TabSettings) {
  const get = (name: TabSetting) => values[name] ?? controls[name][0]
  const style = document.body.style
  style.setProperty('--repo-row-height', get('height'))
  style.setProperty('--repo-label-size', get('text'))
  style.setProperty('--repo-label-weight', weights[get('weight')])
  style.setProperty(
    '--repo-label-font',
    get('font') === 'System'
      ? ''
      : get('font') + ', var(--font-family-sans-serif)'
  )
  style.setProperty(
    '--repo-padding',
    get('padding') === 'Default' ? '' : get('padding')
  )
  style.setProperty('--repo-max-width', get('width'))
  style.setProperty('--repo-accent', accents[get('accent')] ?? '')
  for (const name of ['tabs', 'close', 'descriptions', 'indicator'] as const) {
    document.body.setAttribute('data-repo-' + name, get(name))
  }
}
