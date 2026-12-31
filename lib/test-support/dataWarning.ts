// What a test says about the real AI data is a WARN, not a failure (t/3842#5, t/2811#12): the data is read at its latest commit and a code change cannot fix it.
// Test support only; never imported by an app.

// GitHub reads a workflow command from one line, with these three characters escaped.
const annotationText = (text: string): string => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** A WARN with the summary and up to five examples, in the log and, in CI, as a GitHub warning annotation. */
export function warnAboutData(title: string, summary: string, examples: string[]): void {
  const text = [summary, ...examples.slice(0, 5).map(e => `  ${e}`)].join('\n');
  console.warn(`WARN: ${text}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=${title}::${annotationText(text)}`);
}

/** Warns once with whatever is wrong; says nothing when nothing is. */
export function expectOfData(title: string, problems: string[]): void {
  if (problems.length > 0) warnAboutData(title, `${problems.length} expectation(s) of the AI data not met`, problems);
}
