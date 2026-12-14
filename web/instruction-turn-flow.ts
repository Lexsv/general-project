import type { InstructionTurnOutcome } from '../shared/week3-session-api';

export function instructionOutcomeNotice(outcome:InstructionTurnOutcome):string|undefined {
  switch(outcome.status){
    case 'applied':case 'unchanged':case 'general_skipped':return undefined;
    case 'conflict':return 'Profile instructions changed during this turn; the detected update was not saved.';
    case 'clarification_required':return 'This instruction may conflict with an existing profile instruction. Please clarify or edit your profile; no change was saved.';
    case 'unknown_commit':return 'The profile instruction save could not be confirmed. Check the profile before making changes.';
    case 'invalid_token':return 'Profile instruction processing expired or was already used. Check the profile before making changes.';
    case 'detector_failure':return 'Profile instruction detection was unavailable; no instruction update was saved. Check the selected provider/model and its structured-output support. No alternative model was used.';
    case 'persistence_failure':return 'Profile instructions could not be saved.';
    default:return 'Profile instruction processing could not be completed for this turn.';
  }
}
