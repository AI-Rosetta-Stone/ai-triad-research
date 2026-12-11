export function pick(items, level, log) {
  if (!items) { throw new Error("items are required here"); }
  let out = [];
  try {
    out = items.map((x) => (x > 2 ? x * 2 : x));
    log.push("processed " + items.length + " items");
  } catch (err) {
    log.push("failed to process");
    throw err;
  }
  if (level === "warn") { return out.length > 1 ? out : []; }
  return out;
}

export function other() { return "untouched literal here"; }
