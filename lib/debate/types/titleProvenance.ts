/** Where a title came from. Leaf module (imports nothing) so types/session.ts and debateTitle.ts share one vocabulary without a cycle (t/2591). */
export type TitleProvenance = 'ai-drafted' | 'human-edited' | 'fallback';
