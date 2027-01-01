import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  agentMergeActions,
  getAgentMergeActionLabel,
  getAgentMergeErrorKind,
  getAgentMergeErrorMessage,
  getOfferedAgentMergeActions,
  parseAgentMergeEnrollment,
} from '../../src/lib/agent-merge'
import { APIError, parsedResponse } from '../../src/lib/http'

describe('getAgentMergeActionLabel', () => {
  it('labels each action in display order', () => {
    assert.deepStrictEqual(agentMergeActions.map(getAgentMergeActionLabel), [
      'Fix failed Actions workflows',
      'Resolve merge conflicts',
      'Address review feedback',
      'Address Copilot code review feedback',
      'Address code scanning alerts',
    ])
  })
})

describe('getOfferedAgentMergeActions', () => {
  it("uses GitHub's order, labels and descriptions for offered actions", () => {
    const { options, unknown } = getOfferedAgentMergeActions({
      availableActions: ['FIX_CI', 'ADDRESS_GHAS_COMMENTS', 'NEW_ACTION'],
      availableActionOptions: [
        { action: 'NEW_ACTION', label: 'Do something new', description: null },
        {
          action: 'RESOLVE_MERGE_CONFLICTS',
          label: 'Resolve',
          description: 'x',
        },
        { action: 'FIX_CI', label: 'Fix CI', description: 'Fix it.' },
      ],
    })
    assert.deepStrictEqual(options, [
      { action: 'new_action', label: 'Do something new', description: null },
      { action: 'fix_ci', label: 'Fix CI', description: 'Fix it.' },
      {
        action: 'address_ghas_comments',
        label: 'Address code scanning alerts',
        description: null,
      },
    ])
    assert.deepStrictEqual(unknown, [])
  })

  it("falls back to Desktop's labels and reports unlabeled actions", () => {
    const { options, unknown } = getOfferedAgentMergeActions({
      availableActions: ['RESPOND_TO_REVIEWERS', 'FUTURE_ACTION', 'FIX_CI'],
    })
    assert.deepStrictEqual(
      options.map(o => o.label),
      ['Fix failed Actions workflows', 'Address review feedback']
    )
    assert.deepStrictEqual(unknown, ['FUTURE_ACTION'])
    assert.deepStrictEqual(getOfferedAgentMergeActions(null), {
      options: [],
      unknown: [],
    })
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

describe('agent merge request errors', () => {
  it('keeps an absent enrollment and missing access as possible causes of a 404', async () => {
    const response = Response.json(
      {
        documentation_url: 'https://docs.github.com/rest',
        message: 'Not found.',
      },
      { status: 404 }
    )

    await assert.rejects(parsedResponse(response), (error: unknown) => {
      const kind = getAgentMergeErrorKind(error)
      assert.strictEqual(kind, 'not-found')
      assert.match(
        getAgentMergeErrorMessage(kind, 'disable'),
        /may not be enrolled.*may not have access/
      )
      return true
    })
  })

  it('describes the operation GitHub refused', () => {
    const error = new APIError(new Response(null, { status: 403 }), null)
    const kind = getAgentMergeErrorKind(error)
    assert.strictEqual(kind, 'forbidden')
    assert.match(getAgentMergeErrorMessage(kind, 'read'), /view/)
    assert.match(getAgentMergeErrorMessage(kind, 'update'), /change/)
    assert.match(getAgentMergeErrorMessage(kind, 'disable'), /unassign Copilot/)
  })

  it('classifies failures even without a response body', () => {
    for (const [status, expected] of [
      [400, 'invalid-request'],
      [401, 'unauthenticated'],
      [409, 'conflict'],
      [422, 'invalid-request'],
      [429, 'unavailable'],
      [500, 'unavailable'],
      [503, 'unavailable'],
      [418, 'unknown'],
    ] as const) {
      const error = new APIError(new Response(null, { status }), null)
      assert.strictEqual(getAgentMergeErrorKind(error), expected, `${status}`)
    }
  })

  it('distinguishes fetch failures from unexpected errors', () => {
    const failure = new TypeError('Failed to fetch')
    assert.strictEqual(getAgentMergeErrorKind(failure), 'unavailable')
    assert.strictEqual(getAgentMergeErrorKind(new Error('boom')), 'unknown')
  })
})
