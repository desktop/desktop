import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  agentMergeActions,
  getAgentMergeActionLabel,
  parseAgentMergeEnrollment,
} from '../../src/lib/agent-merge'

describe('getAgentMergeActionLabel', () => {
  it('labels each action in display order', () => {
    assert.deepStrictEqual(agentMergeActions.map(getAgentMergeActionLabel), [
      'Fix failed Actions workflows',
      'Resolve merge conflicts',
      'Address review feedback',
    ])
  })
})

describe('parseAgentMergeEnrollment', () => {
  it('orders known actions and preserves unknown actions', () => {
    const enrollment = parseAgentMergeEnrollment({
      allowed_actions: [
        'respond_to_reviewers',
        'future_action',
        'resolve_merge_conflicts',
        'fix_ci',
      ],
      created_at: '2026-12-15T18:09:51.741974534Z',
      updated_at: '2026-12-15T18:09:51.741974534Z',
      user: { id: 75402236 },
    })

    assert.deepStrictEqual(enrollment, {
      actions: ['fix_ci', 'resolve_merge_conflicts', 'respond_to_reviewers'],
      unknownActions: ['future_action'],
      userId: 75402236,
    })
  })

  it('preserves every unknown action when no known actions are saved', () => {
    const enrollment = parseAgentMergeEnrollment({
      allowed_actions: ['future_action', 'another_future_action'],
      created_at: '2026-12-15T18:09:51.741974534Z',
      updated_at: '2026-12-15T18:09:51.741974534Z',
      user: { id: 1 },
    })

    assert.deepStrictEqual(enrollment.actions, [])
    assert.deepStrictEqual(enrollment.unknownActions, [
      'future_action',
      'another_future_action',
    ])
  })
})
