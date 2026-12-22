import fs from 'fs';
import path from 'path';
import { renderPromptTemplate, restoreEscapes, type RenderOptions } from '../topic/promptRender.js';

const promptCache = new Map<string, string>();

const SAFE_NAME = /^[a-zA-Z0-9_-]+$/;

/**
 * Loads a prompt file and expands its fragments. With `topic` (t/2787), the platform tokens of grammar v1 (t/2744#4) are rendered for that topic first, through
 * `renderPromptTemplate`, the twin of PowerShell's renderer; the fragments are expanded after, as PowerShell does. A render result is NOT cached (it depends on the
 * topic), only the raw file text is. Without `topic` the behaviour is unchanged. The platform tokens never reach the model unrendered when a topic is given.
 */
export function loadPromptWithFragments(
  promptsDir: string,
  promptName: string,
  topic?: Pick<RenderOptions, 'context' | 'registry' | 'replacements'> & { onWarn?: (message: string) => void },
): string {
  if (!SAFE_NAME.test(promptName)) {
    throw new Error(`Invalid prompt name: ${promptName}`);
  }
  const cacheKey = `${promptsDir}:${promptName}`;
  const cached = promptCache.get(cacheKey);
  if (cached !== undefined && !topic) return cached;

  const promptPath = path.join(promptsDir, `${promptName}.prompt`);
  if (!fs.existsSync(promptPath)) {
    throw new Error(`Prompt file not found: ${promptPath}`);
  }

  let text = fs.readFileSync(promptPath, 'utf-8');
  if (topic) {
    const rendered = renderPromptTemplate(text, { context: topic.context, registry: topic.registry, replacements: topic.replacements, promptName, deferEscapes: true });
    for (const w of rendered.warnings) topic.onWarn?.(w);
    text = rendered.text;
  }

  text = text.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (match, key: string) => {
    const fragmentPath = path.join(promptsDir, `${key}.fragment.prompt`);
    if (fs.existsSync(fragmentPath)) {
      return fs.readFileSync(fragmentPath, 'utf-8').trimEnd();
    }
    return match;
  });

  // The renderer left a marker for every literal double brace; restore it only after the fragment pass, so an escape or a wording value stays literal.
  if (topic) return restoreEscapes(text);
  promptCache.set(cacheKey, text);
  return text;
}

export function clearPromptCache(): void {
  promptCache.clear();
}
