/**
 * Match what a user pasted into the bulk download box (DC codes and/or product names)
 * against the product list.
 *
 * One entry per line, as when pasting an Excel column:
 *   3010145                        -> DC code
 *   3010145, 3010142 3001449       -> several DC codes on one line
 *   3010145  Fogg Body Spray 120ML -> DC code (the name is used only if the code isn't found)
 *   Sunquick Fruit Cocktail 700ML  -> product name
 */

const CODE_RE = /^\d{4,10}$/;

/** Lower-case, drop punctuation, and join "700 ml" -> "700ml" so spacing/case differences still match. */
export function normaliseName(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/(\d) +(?=[a-z])/g, '$1')
    .trim();
}

/** Split pasted text into unique entries: { kind: 'code', code, name? } | { kind: 'name', name }. */
export function parseEntries(text) {
  const entries = [];
  const seen = new Set();
  const add = (entry, key) => {
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const tokens = line.split(/[\s,;|]+/).filter(Boolean);
    if (tokens.every((t) => CODE_RE.test(t))) {
      tokens.forEach((code) => add({ kind: 'code', code, label: code }, `code:${code}`));
      continue;
    }

    const codeThenName = line.match(/^(\d{4,10})[\s,;|\-–]+(.*\S)$/);
    if (codeThenName) {
      const [, code, name] = codeThenName;
      add({ kind: 'code', code, name, label: `${code} ${name}` }, `code:${code}`);
      continue;
    }

    const key = normaliseName(line);
    if (key) add({ kind: 'name', name: line, label: line }, `name:${key}`);
  }
  return entries;
}

/** Build lookups once per product list. */
export function buildIndex(products) {
  const byCode = new Map();
  const named = [];
  for (const p of products || []) {
    const code = String(p.dc_code || '').trim();
    if (code) {
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(p);
    }
    named.push({ product: p, norm: normaliseName(p.product_name) });
  }
  return { byCode, named };
}

/** Exact (normalised) name match first; otherwise every product whose name contains all the typed words. */
function matchName(name, index) {
  const query = normaliseName(name);
  if (!query) return { matches: [], how: 'none' };

  const exact = index.named.filter((n) => n.norm === query).map((n) => n.product);
  if (exact.length) return { matches: exact, how: 'exact' };

  if (query.length < 3) return { matches: [], how: 'none' }; // too short to search loosely
  const words = query.split(' ');
  const partial = index.named.filter((n) => words.every((w) => n.norm.includes(w))).map((n) => n.product);
  return { matches: partial, how: partial.length ? 'partial' : 'none' };
}

/**
 * @returns {{
 *   results: { entry, matches: object[], how: 'code'|'exact'|'partial'|'none' }[],
 *   products: object[],   // unique matched products, in the order entered
 *   missing: object[],    // results with no match
 *   several: object[],    // name results that matched more than one product
 * }}
 */
export function matchEntries(entries, index) {
  const results = entries.map((entry) => {
    if (entry.kind === 'code') {
      const byCode = index.byCode.get(entry.code);
      if (byCode) return { entry, matches: byCode, how: 'code' };
      // Code not in the library: fall back to the name written next to it, if any.
      if (entry.name) return { entry, ...matchName(entry.name, index) };
      return { entry, matches: [], how: 'none' };
    }
    return { entry, ...matchName(entry.name, index) };
  });

  const unique = new Map();
  for (const r of results) for (const p of r.matches) if (!unique.has(p.id)) unique.set(p.id, p);

  return {
    results,
    products: [...unique.values()],
    missing: results.filter((r) => r.matches.length === 0),
    several: results.filter((r) => r.how !== 'code' && r.matches.length > 1),
  };
}
