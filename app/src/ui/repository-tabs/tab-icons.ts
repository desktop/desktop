import { randomInt } from 'crypto'
import {
  beaker,
  briefcase,
  cpu,
  deviceCamera,
  diamond,
  dice,
  flame,
  gift,
  globe,
  infinity,
  moon,
  northStar,
  paperAirplane,
  plug,
  rocket,
  sun,
  trophy,
  zap,
} from '../octicons/octicons.generated'

const icons = {
  beaker,
  briefcase,
  cpu,
  deviceCamera,
  diamond,
  dice,
  flame,
  gift,
  globe,
  infinity,
  moon,
  northStar,
  paperAirplane,
  plug,
  rocket,
  sun,
  trophy,
  zap,
}
type IconName = keyof typeof icons
const names = Object.keys(icons) as IconName[]
const key = 'repository-tab-icons-v1'
let assignments: Map<number, IconName> | undefined

function loadAssignments() {
  const result = new Map<number, IconName>()
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(items)) {
      for (const item of items) {
        if (
          Array.isArray(item) &&
          Number.isInteger(item[0]) &&
          names.includes(item[1])
        ) {
          result.set(item[0], item[1])
        }
      }
    }
  } catch {
    // Storage may be unavailable.
  }
  return result
}

/** Assign each local repository a stable icon, exhausting the pool before reuse. */
export function repositoryIcon(id: number) {
  assignments ??= loadAssignments()
  const existing = assignments.get(id)
  if (existing) {
    return icons[existing]
  }
  const used = new Set(assignments.values())
  const unused = names.filter(name => !used.has(name))
  const pool = unused.length ? unused : names
  const name = pool[randomInt(pool.length)]
  assignments.set(id, name)
  try {
    localStorage.setItem(key, JSON.stringify([...assignments]))
  } catch {
    // Keep assignments for this session.
  }
  return icons[name]
}
