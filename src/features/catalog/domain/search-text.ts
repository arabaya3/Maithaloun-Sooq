/**
 * Text primitives for product search: normalization, tokenizing, light Arabic stemming
 * and a bounded Damerau-Levenshtein distance. Pure and dependency-free.
 */

const ARABIC_INDIC_ZERO = 0x0660;
const PERSIAN_ZERO = 0x06f0;

export function normalizeSearchText(value: string): string {
  return value
    .trim()
    .normalize("NFKC")
    .toLocaleLowerCase("ar-PS")
    .replace(/[\u0660-\u0669]/g, (d) =>
      String(d.charCodeAt(0) - ARABIC_INDIC_ZERO),
    )
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - PERSIAN_ZERO))
    .replace(/[\u0640\u064b-\u065f\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[٫,]/g, ".")
    .replace(/\s+/g, " ");
}

const ARABIC_LETTER = /[\u0621-\u064a]/;

/** Normalized words: Arabic, Latin and numbers; punctuation splits words. */
export function tokenize(value: string): string[] {
  return normalizeSearchText(value)
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .replace(/(^|\s)\.+|\.+(\s|$)/g, " ")
    .split(" ")
    .filter(Boolean);
}

const DEFINITE_PREFIXES = ["وال", "بال", "كال", "فال", "لل", "ال"];

/**
 * Surface forms worth comparing for one word: the word itself, without the article or a
 * leading و/ب/ل, and without common plural endings. Short words are left alone so that
 * «ليف» does not lose its ل.
 */
export function wordForms(word: string): string[] {
  const forms = new Set([word]);
  if (!ARABIC_LETTER.test(word)) {
    if (word.length > 4 && word.endsWith("s")) forms.add(word.slice(0, -1));
    return [...forms];
  }
  let base = word;
  for (const prefix of DEFINITE_PREFIXES) {
    if (base.startsWith(prefix) && base.length - prefix.length >= 2) {
      base = base.slice(prefix.length);
      break;
    }
  }
  if (base === word && /^[وبل]/.test(base) && base.length >= 5) {
    forms.add(base.slice(1));
  }
  forms.add(base);
  for (const form of [...forms]) {
    if (form.length >= 5 && /(ات|ين|ون)$/.test(form))
      forms.add(form.slice(0, -2));
    if (form.length >= 4 && form.endsWith("ه")) forms.add(form.slice(0, -1));
  }
  return [...forms];
}

/**
 * Typo budget for a word. Arabic words are short and mostly consonants, so one edit
 * changes more of the word than in English; Arabic gets a second edit only from 8 letters.
 */
export function allowedEdits(word: string, length = word.length): number {
  if (length <= 3) return 0;
  if (length >= (ARABIC_LETTER.test(word) ? 8 : 6)) return 2;
  return 1;
}

/**
 * Optimal string alignment distance (Damerau-Levenshtein with adjacent swaps), stopping
 * early once every path exceeds `max`. Returns max + 1 for "too far".
 */
export function editDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const width = b.length + 1;
  let prevPrev = new Array<number>(width).fill(0);
  let prev = Array.from({ length: width }, (_, j) => j);
  let current = new Array<number>(width).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, current[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, prevPrev[j - 2] + 1);
      }
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    [prevPrev, prev, current] = [prev, current, prevPrev];
  }
  return prev[b.length] <= max ? prev[b.length] : max + 1;
}

/** Character bigrams with word padding, for the «closest products» fallback. */
export function bigrams(value: string): Set<string> {
  const grams = new Set<string>();
  for (const word of tokenize(value)) {
    const padded = ` ${word} `;
    for (let i = 0; i < padded.length - 1; i += 1)
      grams.add(padded.slice(i, i + 2));
  }
  return grams;
}

export function diceSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return (2 * shared) / (a.size + b.size);
}
