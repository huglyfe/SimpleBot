function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
    .replace(/[_./:@-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreNormalized(needle: string, haystack: string): number | null {
  if (haystack === needle) return 1000;
  if (haystack.startsWith(needle)) return 800 - Math.min(haystack.length, 99);
  const wordIndex = ` ${haystack}`.indexOf(` ${needle}`);
  if (wordIndex >= 0) return 700 - Math.min(wordIndex, 99);
  const substringIndex = haystack.indexOf(needle);
  if (substringIndex >= 0) return 600 - Math.min(substringIndex, 99);

  let cursor = 0;
  let gapCost = 0;
  let previous = -1;
  for (const character of needle) {
    const index = haystack.indexOf(character, cursor);
    if (index < 0) return null;
    if (previous >= 0) gapCost += index - previous - 1;
    previous = index;
    cursor = index + 1;
  }
  return 300 - gapCost - haystack.length / 100;
}

export function filterFuzzy<T>(
  items: readonly T[],
  query: string,
  searchableText: (item: T) => string | readonly string[],
): T[] {
  const tokens = normalize(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return [...items];

  const matches: { item: T; index: number; score: number }[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index] as T;
    const text = searchableText(item);
    const fields =
      typeof text === 'string' ? [normalize(text)] : text.map(normalize);
    let total = 0;
    let matchedAll = true;
    for (const token of tokens) {
      let best = -Infinity;
      for (const field of fields) {
        const value = scoreNormalized(token, field);
        if (value !== null && value > best) best = value;
      }
      if (best === -Infinity) {
        matchedAll = false;
        break;
      }
      total += best;
    }
    if (matchedAll) matches.push({ item, index, score: total });
  }
  return matches
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ item }) => item);
}
