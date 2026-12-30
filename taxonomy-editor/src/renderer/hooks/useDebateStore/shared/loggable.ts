// t/3809: a Test my draft debate is made from the author's own text, so no line of it goes to analytics or a flight record.

/** `text` for an ordinary debate; a fixed label for a draft debate. Use for anything logged that may quote the topic or title. */
export const loggable = (session: { use?: string }, text: string): string => (session.use === 'test_draft' ? 'Test my draft' : text);
