import { IGraphCommitInput } from './repository-graph'
import { CommitIdentity } from '../../models/commit-identity'

export const GRAPH_ROW_HEIGHT = 30
export const GRAPH_LANE_WIDTH = 12
export const GRAPH_MONTH_COLUMN_WIDTH = 36
export const GRAPH_DAY_COLUMN_WIDTH = 28
export const GRAPH_DATE_COLUMN_WIDTH =
  GRAPH_MONTH_COLUMN_WIDTH + GRAPH_DAY_COLUMN_WIDTH
/** Gap between the rightmost lane and the commit list */
export const GRAPH_LANE_TO_MESSAGE_GAP = 6
export const GRAPH_GRAPH_OFFSET_X = GRAPH_DATE_COLUMN_WIDTH + 4
export const GRAPH_BRANCH_COLORS = [
  '#cc0000',
  '#00cc8f',
  '#cc007a',
  '#49cc29',
  '#7a29cc',
  '#0099cc',
  '#cc9900',
  '#6b69d6',
]

export interface IGraphLayoutNode {
  readonly sha: string
  readonly shortSha: string
  readonly summary: string
  readonly author: CommitIdentity
  readonly authorDate: Date
  readonly column: number
  readonly row: number
  readonly color: string
  readonly branches: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly primaryBranch: string | null
  readonly parentSHAs: ReadonlyArray<string>
}

export interface IGraphLayoutEdge {
  readonly fromSha: string
  readonly toSha: string
  readonly color: string
}

export interface IGraphLayout {
  readonly nodes: ReadonlyArray<IGraphLayoutNode>
  readonly edges: ReadonlyArray<IGraphLayoutEdge>
  readonly maxColumn: number
  readonly messageOffsetX: number
  readonly width: number
  readonly height: number
}

function colorForBranch(
  branchName: string,
  colorByBranch: Map<string, string>
): string {
  const existing = colorByBranch.get(branchName)
  if (existing !== undefined) {
    return existing
  }
  const color =
    GRAPH_BRANCH_COLORS[colorByBranch.size % GRAPH_BRANCH_COLORS.length]
  colorByBranch.set(branchName, color)
  return color
}

function primaryBranchForCommit(commit: IGraphCommitInput): string | null {
  if (commit.headBranch !== null) {
    return commit.headBranch
  }
  if (commit.branches.length > 0) {
    const local = commit.branches.find(
      b => !b.startsWith('origin/') && !b.startsWith('remotes/')
    )
    return local ?? commit.branches[0]
  }
  return null
}

/**
 * Lane assignment (column 0 = left). First parent continues on the same lane;
 * merge parents are placed on a free lane to the left. Columns are mirrored
 * afterward so the HEAD lineage sits on the right and ref labels extend left
 * without overlapping the date scale.
 */
function assignColumns(
  commits: ReadonlyArray<IGraphCommitInput>
): Map<string, number> {
  const shaToColumn = new Map<string, number>()
  const lanes: Array<string | null> = []

  for (const commit of commits) {
    let column = lanes.findIndex(id => id === commit.sha)
    if (column === -1) {
      column = lanes.findIndex(id => id === null)
      if (column === -1) {
        column = lanes.length
        lanes.push(null)
      }
    }

    shaToColumn.set(commit.sha, column)
    lanes[column] = null

    const parents = commit.parentSHAs
    for (let parentIndex = 0; parentIndex < parents.length; parentIndex++) {
      const parentSha = parents[parentIndex]
      let parentColumn: number

      if (parentIndex === 0) {
        parentColumn = column
      } else {
        parentColumn = lanes.findIndex(id => id === parentSha)
        if (parentColumn === -1) {
          parentColumn = lanes.findIndex(
            (id, laneIndex) => id === null && laneIndex < column
          )
          if (parentColumn === -1) {
            lanes.splice(0, 0, null)
            parentColumn = 0
          }
        }
      }

      while (lanes.length <= parentColumn) {
        lanes.push(null)
      }
      lanes[parentColumn] = parentSha
    }

    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop()
    }
  }

  let maxColumn = 0
  for (const col of shaToColumn.values()) {
    maxColumn = Math.max(maxColumn, col)
  }

  const mirrored = new Map<string, number>()
  for (const [sha, col] of shaToColumn) {
    mirrored.set(sha, maxColumn - col)
  }

  return mirrored
}

export function computeRepositoryGraphLayout(
  commits: ReadonlyArray<IGraphCommitInput>
): IGraphLayout {
  if (commits.length === 0) {
    return {
      nodes: [],
      edges: [],
      maxColumn: 0,
      messageOffsetX: GRAPH_GRAPH_OFFSET_X + GRAPH_LANE_WIDTH * 3,
      width: 600,
      height: 200,
    }
  }

  const colorByBranch = new Map<string, string>()
  const columns = assignColumns(commits)
  const shaToRow = new Map<string, number>()
  commits.forEach((c, index) => shaToRow.set(c.sha, index))

  const nodes: IGraphLayoutNode[] = []
  let maxColumn = 0

  commits.forEach((commit, row) => {
    const column = columns.get(commit.sha) ?? 0
    maxColumn = Math.max(maxColumn, column)
    const primaryBranch = primaryBranchForCommit(commit)
    const color =
      primaryBranch !== null
        ? colorForBranch(primaryBranch, colorByBranch)
        : GRAPH_BRANCH_COLORS[0]

    nodes.push({
      sha: commit.sha,
      shortSha: commit.shortSha,
      summary: commit.summary,
      author: commit.author,
      authorDate: commit.author.date,
      column,
      row,
      color,
      branches: commit.branches,
      tags: commit.tags,
      primaryBranch,
      parentSHAs: commit.parentSHAs,
    })
  })

  const edges: IGraphLayoutEdge[] = []
  for (const node of nodes) {
    for (const parentSha of node.parentSHAs) {
      if (!shaToRow.has(parentSha)) {
        continue
      }
      edges.push({
        fromSha: node.sha,
        toSha: parentSha,
        color: node.color,
      })
    }
  }

  const graphWidth = (maxColumn + 1) * GRAPH_LANE_WIDTH
  const messageOffsetX =
    GRAPH_GRAPH_OFFSET_X + graphWidth + GRAPH_LANE_TO_MESSAGE_GAP
  const height = commits.length * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT

  return {
    nodes,
    edges,
    maxColumn,
    messageOffsetX,
    width: messageOffsetX,
    height,
  }
}

export function graphNodeCenterX(column: number): number {
  return GRAPH_GRAPH_OFFSET_X + column * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2
}

export function graphNodeCenterY(row: number): number {
  return row * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT / 2
}

/** SVG path between child (above) and parent (below), GitLab-style orthogonal routing. */
export function graphEdgePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): string {
  if (x1 === x2) {
    return `M${x1},${y1 + 5}L${x2},${y2 - 5}`
  }

  const mergeY = y1 + GRAPH_ROW_HEIGHT / 2
  return `M${x1},${y1 + 5}L${x1},${mergeY}L${x2},${mergeY}L${x2},${y2 - 5}`
}
