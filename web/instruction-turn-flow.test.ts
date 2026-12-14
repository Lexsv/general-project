import { expect, it } from 'vitest';
import { instructionOutcomeNotice } from './instruction-turn-flow';

it('reports structured failures without claiming a save',()=>{
  expect(instructionOutcomeNotice({status:'unchanged',revision:1})).toBeUndefined();
  for(const status of ['conflict','detector_failure','persistence_failure','unknown_commit','invalid_token'] as const)expect(instructionOutcomeNotice({status})).toBeTruthy();
  expect(instructionOutcomeNotice({status:'unknown_commit'})).toContain('could not be confirmed');
});
