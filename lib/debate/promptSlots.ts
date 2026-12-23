// t/2853 E: the slot the PLAN and DRAFT prompts leave for the targeted-claims block (empty when the stage has none).
// A function, not an inline `?? ''`, so the prompt builders do not gain a branch (complexity budget).
export function targetedClaimsSlot(input: { targetedClaims?: string }): string {
  return input.targetedClaims ?? '';
}

const BACKGROUND_INSTRUCTION = 'The user provided the following supporting context. Use it to inform your analysis, but keep it separate from the debate question itself.';

/**
 * The BACKGROUND CONTEXT block, or '' when there is nothing a model can use (t/2924 item 5, CL 2 t/2841 review). A background that is only a URL
 * (or only URLs) is text the model cannot read, yet the prompt told it to "use it to inform your analysis"; that line is dropped. A background
 * with any word besides URLs is kept as written, however short ("Context: EU" is a usable background). `lead` is what goes before the block ("\n\n" after the topic, '' as a section).
 */
export function backgroundBlock(background: string | undefined, lead = ''): string {
  if (!background) return '';
  const words = background.replace(/https?:\/\/\S+/gi, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
  if (words.length === 0) return '';
  return `${lead}=== BACKGROUND CONTEXT ===\n${BACKGROUND_INSTRUCTION}\n${background}`;
}
