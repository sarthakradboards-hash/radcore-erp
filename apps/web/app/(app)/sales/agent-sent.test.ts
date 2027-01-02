import { describe, expect, it } from 'vitest';
import { agentSent, NO_AGENT } from './agent-sent.ts';

describe('the agent an invoice form sends', () => {
  it('leaves the order’s agent to the server on an untouched new invoice', () => {
    expect(agentSent('', true)).toEqual({});
    expect(agentSent(NO_AGENT, true)).toEqual({ agentId: null });
    expect(agentSent('a1', true)).toEqual({ agentId: 'a1' });
  });
  it('sends an emptied box as nobody on an edit', () => {
    expect(agentSent('', false)).toEqual({ agentId: null });
  });
});
