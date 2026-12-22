// t/2853 E: the slot the PLAN and DRAFT prompts leave for the targeted-claims block (empty when the stage has none).
// A function, not an inline `?? ''`, so the prompt builders do not gain a branch (complexity budget).
export function targetedClaimsSlot(input: { targetedClaims?: string }): string {
  return input.targetedClaims ?? '';
}
