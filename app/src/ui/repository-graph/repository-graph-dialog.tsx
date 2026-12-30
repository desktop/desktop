import * as React from 'react'
import { Repository } from '../../models/repository'
import { Dialog, DialogFooter } from '../dialog'
import { Loading } from '../lib/loading'
import { getGraphCommits } from '../../lib/git/repository-graph'
import {
  computeRepositoryGraphLayout,
  graphEdgePath,
  GRAPH_ROW_HEIGHT,
  GRAPH_MONTH_COLUMN_WIDTH,
  GRAPH_DAY_COLUMN_WIDTH,
  GRAPH_DATE_COLUMN_WIDTH,
  graphNodeCenterX,
  graphNodeCenterY,
  IGraphLayout,
  IGraphLayoutNode,
} from '../../lib/git/repository-graph-layout'
import { getAvatarUsersForCommit } from '../../models/avatar'
import { Avatar } from '../lib/avatar'
import { Account } from '../../models/account'
import { Commit } from '../../models/commit'
import { OkCancelButtonGroup } from '../dialog/ok-cancel-button-group'
import { formatDate } from '../../lib/format-date'

interface IRepositoryGraphDialogProps {
  readonly repository: Repository
  readonly accounts: ReadonlyArray<Account>
  readonly onDismissed: () => void
}

interface IRepositoryGraphDialogState {
  readonly loading: boolean
  readonly error: string | null
  readonly layout: IGraphLayout | null
  readonly hoveredSha: string | null
  readonly tooltipPosition: {
    readonly top: number
    readonly left: number
  } | null
}

const monthFormatter = new Intl.DateTimeFormat('en-US', { month: 'short' })

export class RepositoryGraphDialog extends React.Component<
  IRepositoryGraphDialogProps,
  IRepositoryGraphDialogState
> {
  private scrollContainerRef = React.createRef<HTMLDivElement>()
  private tooltipRef = React.createRef<HTMLDivElement>()
  private lanesInnerRef = React.createRef<HTMLDivElement>()
  private lanesHScrollRef = React.createRef<HTMLDivElement>()
  private lanesScrollSyncing = false

  public constructor(props: IRepositoryGraphDialogProps) {
    super(props)
    this.state = {
      loading: true,
      error: null,
      layout: null,
      hoveredSha: null,
      tooltipPosition: null,
    }
  }

  public componentDidMount() {
    this.loadGraph()
  }

  public componentDidUpdate(
    prevProps: IRepositoryGraphDialogProps,
    prevState: IRepositoryGraphDialogState
  ) {
    void prevProps
    if (
      this.state.hoveredSha !== null &&
      (prevState.hoveredSha !== this.state.hoveredSha ||
        prevState.tooltipPosition !== this.state.tooltipPosition)
    ) {
      this.clampTooltipPosition()
    }

    const layoutReady =
      prevState.layout !== this.state.layout &&
      this.state.layout !== null &&
      !this.state.loading
    if (layoutReady) {
      requestAnimationFrame(() => {
        this.scrollLanesToRightmost()
      })
    }
  }

  private applyLanesScrollLeft(scrollLeft: number) {
    const inner = this.lanesInnerRef.current
    if (inner !== null) {
      inner.style.transform = `translateX(-${scrollLeft}px)`
    }
  }

  private scrollLanesToRightmost() {
    const hScroll = this.lanesHScrollRef.current
    if (hScroll === null) {
      return
    }

    const maxScrollLeft = Math.max(0, hScroll.scrollWidth - hScroll.clientWidth)
    this.lanesScrollSyncing = true
    hScroll.scrollLeft = maxScrollLeft
    this.applyLanesScrollLeft(maxScrollLeft)
    this.lanesScrollSyncing = false
  }

  private onLanesHorizontalScroll = (event: React.UIEvent<HTMLDivElement>) => {
    if (this.lanesScrollSyncing) {
      return
    }

    this.applyLanesScrollLeft(event.currentTarget.scrollLeft)
  }

  private onLanesPanelWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const hScroll = this.lanesHScrollRef.current
    if (hScroll === null) {
      return
    }

    const horizontalDelta =
      event.deltaX !== 0 ? event.deltaX : event.shiftKey ? event.deltaY : 0

    if (horizontalDelta === 0) {
      return
    }

    event.preventDefault()
    hScroll.scrollLeft += horizontalDelta
    this.applyLanesScrollLeft(hScroll.scrollLeft)
  }

  private clampTooltipPosition() {
    const container = this.scrollContainerRef.current
    const tooltip = this.tooltipRef.current
    const { tooltipPosition } = this.state

    if (container === null || tooltip === null || tooltipPosition === null) {
      return
    }

    const padding = 8
    const tooltipHeight = tooltip.offsetHeight
    const anchorY = tooltipPosition.top

    let top = anchorY + 10
    const maxTop =
      container.scrollTop + container.clientHeight - tooltipHeight - padding

    if (top + tooltipHeight > maxTop) {
      top = anchorY - tooltipHeight - 10
    }

    top = Math.max(container.scrollTop + padding, top)
    tooltip.style.top = `${top}px`

    const tooltipWidth = tooltip.offsetWidth
    const anchorLeft = tooltipPosition.left
    let left = anchorLeft
    const maxLeft =
      container.scrollLeft + container.clientWidth - tooltipWidth - padding
    left = Math.min(left, maxLeft)
    left = Math.max(container.scrollLeft + padding, left)
    tooltip.style.left = `${left}px`
  }

  private loadGraph = async () => {
    const { repository } = this.props
    this.setState({ loading: true, error: null })

    try {
      const commits = await getGraphCommits(repository)
      const layout = computeRepositoryGraphLayout(commits)
      this.setState({ loading: false, layout })
    } catch (e) {
      const message =
        e instanceof Error ? e.message : 'Unable to load repository graph'
      this.setState({ loading: false, error: message })
    }
  }

  private onCommitNodeMouseEnter = (
    event: React.MouseEvent<SVGCircleElement>
  ) => {
    const { layout } = this.state
    const sha = event.currentTarget.getAttribute('data-sha')
    if (layout === null || sha === null) {
      return
    }

    const node = layout.nodes.find(n => n.sha === sha)
    if (node === undefined) {
      return
    }

    this.onCommitPointerOver(node, event)
  }

  private onCommitPointerOver = (
    node: IGraphLayoutNode,
    event: React.MouseEvent<SVGCircleElement>
  ) => {
    const container = this.scrollContainerRef.current
    if (container === null) {
      return
    }

    const containerRect = container.getBoundingClientRect()
    const targetRect = event.currentTarget.getBoundingClientRect()
    const top =
      targetRect.top -
      containerRect.top +
      container.scrollTop +
      targetRect.height / 2
    const left =
      targetRect.left - containerRect.left + container.scrollLeft + 14

    this.setState({
      hoveredSha: node.sha,
      tooltipPosition: { top, left },
    })
  }

  private onCommitPointerOut = () => {
    this.setState({ hoveredSha: null, tooltipPosition: null })
  }

  private renderDateLabels(nodes: ReadonlyArray<IGraphLayoutNode>) {
    const labels: Array<JSX.Element> = []
    let lastMonthKey = ''
    let lastDayKey = ''

    for (const node of nodes) {
      const date = node.authorDate
      const monthKey = `${date.getFullYear()}-${date.getMonth()}`
      const dayKey = `${monthKey}-${date.getDate()}`
      const y = graphNodeCenterY(node.row)

      if (monthKey !== lastMonthKey) {
        lastMonthKey = monthKey
        labels.push(
          <text
            key={`month-${node.sha}`}
            x={GRAPH_MONTH_COLUMN_WIDTH / 2}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            className="repository-graph-date repository-graph-date-month"
          >
            {monthFormatter.format(date)}
          </text>
        )
      }

      if (dayKey !== lastDayKey) {
        lastDayKey = dayKey
        labels.push(
          <text
            key={`day-${node.sha}`}
            x={GRAPH_MONTH_COLUMN_WIDTH + GRAPH_DAY_COLUMN_WIDTH / 2}
            y={y}
            textAnchor="middle"
            dominantBaseline="middle"
            className="repository-graph-date repository-graph-date-day"
          >
            {date.getDate()}
          </text>
        )
      }
    }

    return labels
  }

  private renderLaneSvg(layout: IGraphLayout) {
    const { nodes, edges, height, messageOffsetX } = layout
    const nodeBySha = new Map(nodes.map(n => [n.sha, n]))

    const edgeElements = edges.map((edge, i) => {
      const from = nodeBySha.get(edge.fromSha)
      const to = nodeBySha.get(edge.toSha)
      if (from === undefined || to === undefined) {
        return null
      }

      const x1 = graphNodeCenterX(from.column)
      const y1 = graphNodeCenterY(from.row)
      const x2 = graphNodeCenterX(to.column)
      const y2 = graphNodeCenterY(to.row)

      return (
        <path
          key={`edge-${i}`}
          d={graphEdgePath(x1, y1, x2, y2)}
          fill="none"
          stroke={edge.color}
          strokeWidth={2}
          className="repository-graph-edge"
        />
      )
    })

    const commitDots = nodes.map(node => {
      const cx = graphNodeCenterX(node.column)
      const cy = graphNodeCenterY(node.row)

      return (
        <g key={node.sha} className="repository-graph-node">
          <circle
            cx={cx}
            cy={cy}
            r={10}
            fill="transparent"
            className="repository-graph-node-hit"
            data-sha={node.sha}
            onMouseEnter={this.onCommitNodeMouseEnter}
            onMouseLeave={this.onCommitPointerOut}
          />
          <circle
            cx={cx}
            cy={cy}
            r={3}
            fill={node.color}
            className="repository-graph-node-dot"
            pointerEvents="none"
          />
        </g>
      )
    })

    const scrollableWidth = Math.max(
      1,
      messageOffsetX - GRAPH_DATE_COLUMN_WIDTH
    )

    return (
      <div id="repository-graph-lanes" className="repository-graph-lanes-panel">
        <div
          className="repository-graph-date-scale"
          style={{ width: GRAPH_DATE_COLUMN_WIDTH }}
        >
          <svg
            className="repository-graph-date-svg"
            width={GRAPH_DATE_COLUMN_WIDTH}
            height={height}
            role="presentation"
            aria-hidden={true}
          >
            <rect
              x={0}
              y={0}
              width={GRAPH_MONTH_COLUMN_WIDTH}
              height={height}
              className="repository-graph-date-column repository-graph-month-column"
            />
            <rect
              x={GRAPH_MONTH_COLUMN_WIDTH}
              y={0}
              width={GRAPH_DAY_COLUMN_WIDTH}
              height={height}
              className="repository-graph-date-column repository-graph-day-column"
            />
            {this.renderDateLabels(nodes)}
          </svg>
        </div>
        <div
          className="repository-graph-lanes-viewport"
          onWheel={this.onLanesPanelWheel}
        >
          <div
            ref={this.lanesInnerRef}
            className="repository-graph-lanes-inner"
            style={{ width: scrollableWidth }}
          >
            <svg
              className="repository-graph-lanes"
              width={scrollableWidth}
              height={height}
              role="presentation"
            >
              <g transform={`translate(${-GRAPH_DATE_COLUMN_WIDTH}, 0)`}>
                <g className="repository-graph-edges">{edgeElements}</g>
                <g className="repository-graph-ref-labels">
                  {this.renderSvgRefLabels(nodes)}
                </g>
                <g className="repository-graph-nodes">{commitDots}</g>
              </g>
            </svg>
          </div>
        </div>
      </div>
    )
  }

  private renderSvgRefLabels(nodes: ReadonlyArray<IGraphLayoutNode>) {
    const elements: Array<JSX.Element> = []

    for (const node of nodes) {
      const cx = graphNodeCenterX(node.column)
      const cy = graphNodeCenterY(node.row)
      const refs: Array<{
        readonly key: string
        readonly label: string
        readonly isTag: boolean
      }> = []

      for (const branch of node.branches) {
        refs.push({ key: `b-${branch}`, label: branch, isTag: false })
      }
      for (const tag of node.tags) {
        refs.push({ key: `t-${tag}`, label: tag, isTag: true })
      }

      if (refs.length === 0) {
        continue
      }

      let stackOffset = 0
      for (const ref of refs) {
        const display =
          ref.label.length > 20 ? `${ref.label.substring(0, 17)}…` : ref.label
        const pillWidth = Math.min(110, Math.max(40, display.length * 6 + 12))
        const pillHeight = 16
        const pillRight = cx - 6 - stackOffset
        const pillX = pillRight - pillWidth
        const pillY = cy - pillHeight / 2
        const stroke = ref.isTag ? undefined : node.color
        const minLabelX = GRAPH_DATE_COLUMN_WIDTH + 4

        if (pillX < minLabelX) {
          stackOffset += pillWidth + 4
          continue
        }

        elements.push(
          <g
            key={`${node.sha}-${ref.key}`}
            className={
              ref.isTag
                ? 'repository-graph-svg-ref repository-graph-svg-tag'
                : 'repository-graph-svg-ref'
            }
          >
            <rect
              x={pillX}
              y={pillY}
              width={pillWidth}
              height={pillHeight}
              rx={4}
              ry={4}
              className="repository-graph-svg-ref-bg"
              style={stroke !== undefined ? { stroke } : undefined}
            />
            <path
              d={`M${pillRight},${cy}L${cx - 4},${cy}`}
              className="repository-graph-svg-ref-connector"
              style={stroke !== undefined ? { stroke } : undefined}
            />
            <text
              x={pillX + 6}
              y={cy}
              dominantBaseline="middle"
              className="repository-graph-svg-ref-text"
              style={stroke !== undefined ? { fill: node.color } : undefined}
            >
              {display}
              <title>{ref.label}</title>
            </text>
          </g>
        )

        stackOffset += pillWidth + 4
      }
    }

    return elements
  }

  private renderCommitRows(layout: IGraphLayout) {
    return layout.nodes.map(node => {
      const avatarUsers = getAvatarUsersForCommit(
        this.props.repository.gitHubRepository,
        commitFromGraphNode(node)
      )
      const author = avatarUsers[0]

      return (
        <div
          key={node.sha}
          className="repository-graph-commit-row"
          style={{ height: GRAPH_ROW_HEIGHT }}
        >
          <div
            className="repository-graph-commit-avatar-frame"
            style={{ borderColor: node.color }}
          >
            {author !== undefined ? (
              <Avatar
                accounts={this.props.accounts}
                user={author}
                title={null}
              />
            ) : null}
          </div>
          <span className="repository-graph-commit-summary">
            {node.summary}
          </span>
        </div>
      )
    })
  }

  private renderTooltip(layout: IGraphLayout) {
    const { hoveredSha, tooltipPosition } = this.state
    if (hoveredSha === null || tooltipPosition === null) {
      return null
    }

    const node = layout.nodes.find(n => n.sha === hoveredSha)
    if (node === undefined) {
      return null
    }

    const avatarUsers = getAvatarUsersForCommit(
      this.props.repository.gitHubRepository,
      commitFromGraphNode(node)
    )
    const author = avatarUsers[0]
    const authorName =
      author?.name ?? node.author.name ?? node.author.email ?? 'Unknown'

    return (
      <div
        ref={this.tooltipRef}
        className="repository-graph-tooltip"
        style={{
          top: tooltipPosition.top + 10,
          left: tooltipPosition.left,
        }}
        role="tooltip"
      >
        <div className="repository-graph-tooltip-header">
          {author !== undefined ? (
            <Avatar accounts={this.props.accounts} user={author} title={null} />
          ) : null}
          <span className="repository-graph-tooltip-author">{authorName}</span>
        </div>
        <div className="repository-graph-tooltip-date">
          {formatDate(node.authorDate)}
        </div>
        <div className="repository-graph-tooltip-sha">{node.sha}</div>
        <div className="repository-graph-tooltip-summary">{node.summary}</div>
      </div>
    )
  }

  private renderGraph(layout: IGraphLayout) {
    return (
      <div className="repository-graph-view">
        <div
          className="repository-graph-scroll"
          ref={this.scrollContainerRef}
          role="region"
          aria-label="Repository commit graph"
        >
          <div
            className="repository-graph-canvas"
            style={{ minHeight: layout.height }}
          >
            {this.renderLaneSvg(layout)}
            <div className="repository-graph-commit-list">
              {this.renderCommitRows(layout)}
            </div>
          </div>
          {this.renderTooltip(layout)}
        </div>
        <div className="repository-graph-lanes-hscroll">
          <div
            className="repository-graph-lanes-hscroll-date-spacer"
            style={{ width: GRAPH_DATE_COLUMN_WIDTH }}
            aria-hidden={true}
          />
          <div
            className="repository-graph-lanes-hscroll-track"
            ref={this.lanesHScrollRef}
            onScroll={this.onLanesHorizontalScroll}
          >
            <div
              className="repository-graph-lanes-hscroll-content"
              style={{
                width: Math.max(
                  1,
                  layout.messageOffsetX - GRAPH_DATE_COLUMN_WIDTH
                ),
              }}
            />
          </div>
        </div>
      </div>
    )
  }

  public render() {
    const { loading, error, layout } = this.state

    return (
      <Dialog
        id="repository-graph"
        title={__DARWIN__ ? 'Graph' : 'Graph'}
        onSubmit={this.props.onDismissed}
        onDismissed={this.props.onDismissed}
      >
        <div className="repository-graph-dialog">
          {loading ? (
            <Loading />
          ) : error !== null ? (
            <div className="repository-graph-error">{error}</div>
          ) : layout !== null && layout.nodes.length === 0 ? (
            <div className="repository-graph-empty">No commits to display.</div>
          ) : layout !== null ? (
            this.renderGraph(layout)
          ) : null}
        </div>
        <DialogFooter>
          <OkCancelButtonGroup cancelButtonVisible={false} />
        </DialogFooter>
      </Dialog>
    )
  }
}

function commitFromGraphNode(node: IGraphLayoutNode): Commit {
  return new Commit(
    node.sha,
    node.shortSha,
    node.summary,
    '',
    node.author,
    node.author,
    node.parentSHAs,
    [],
    node.tags
  )
}
