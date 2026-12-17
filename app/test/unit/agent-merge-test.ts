import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  agentMergeActions,
  getAgentMergeActionLabel,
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
