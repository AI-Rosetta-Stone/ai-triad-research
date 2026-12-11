// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1885 (PI bug t/1883): the reader-facing reason of a desktop save refusal. The desktop signals one with an ActionableError whose text reaches
// the renderer as "Error invoking remote method 'x': ActionableError: Goal: .. Error: <problem> Location: ..". Wording approved by Design (p/14#564).

export const LINK_KINDS_OFF = "Linking to organizations and vocabulary isn't available in this version of the app.";
export const COULD_NOT_SAVE = "Couldn't save this term. Your text is still here.";

/** Plain language only: no code or stack text (a newline, 'Error:' or a path). */
function plainSentence(problem: string): string | null {
  const first = /^.*?[.!?](?=\s|$)/.exec(problem)?.[0] ?? problem;
  const sentence = first.trim();
  if (!sentence || /[\r\n]|Error:|[\/]/.test(sentence)) return null;
  const capped = sentence.charAt(0).toUpperCase() + sentence.slice(1);
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
}

/** The message to show for a desktop ActionableError, or null when the error is not one (a transport failure keeps its retry wording). */
export function actionableReason(message: string): string | null {
  if (!/ActionableError/.test(message)) return null;
  const problem = /^[ \t]*Error:[ \t]+(.+)$/m.exec(message)?.[1]?.trim();
  if (!problem) return COULD_NOT_SAVE;
  if (/GLOSSARY_LINK_KINDS/.test(problem)) return LINK_KINDS_OFF;
  return plainSentence(problem) ?? COULD_NOT_SAVE;
}
