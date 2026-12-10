// Test helper (t/1812): the texts of the sub-crumbs a component posted.
export const crumbsOf = (c: unknown): string[] => ((c as { text: string }[] | null) ?? []).map(x => x.text);
