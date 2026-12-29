import {
  getProductDisplayName,
  isInCategory,
  productCategoryCodes,
  type CategoryId,
  type Product,
} from "./product";
import { synonymGroups } from "./search-synonyms";
import {
  allowedEdits,
  bigrams,
  diceSimilarity,
  editDistance,
  normalizeSearchText,
  tokenize,
  wordForms,
} from "./search-text";

export { normalizeSearchText } from "./search-text";

export interface SearchCategoryName {
  code: string;
  nameAr: string;
  nameEn?: string | null;
}

export interface ProductFilter {
  query: string;
  categoryId: CategoryId;
  /** Category names make «منظفات المطبخ» or «kitchen» find the products listed there. */
  categories?: readonly SearchCategoryName[];
}

/**
 * - `all`: no query, every product in the category.
 * - `exact`: every word of the query matched, best first.
 * - `closest`: nothing matched every word; these are the nearest products, best first.
 * - `none`: nothing came close.
 */
export type SearchMatch = "all" | "exact" | "closest" | "none";

export interface SearchResult {
  products: readonly Product[];
  match: SearchMatch;
}

const CLOSEST_LIMIT = 12;
const CLOSEST_MIN_SIMILARITY = 0.3;

const stopWords = new Set(
  [
    "من",
    "في",
    "مع",
    "على",
    "عن",
    "او",
    "و",
    "ب",
    "ل",
    "the",
    "and",
    "for",
    "with",
    "of",
    "a",
  ].map(normalizeSearchText),
);

// ---- Synonyms -------------------------------------------------------------------------

const groupsByWord = new Map<string, number[]>();
synonymGroups.forEach((group, id) => {
  for (const word of group) {
    for (const form of wordForms(normalizeSearchText(word))) {
      const ids = groupsByWord.get(form) ?? [];
      if (!ids.includes(id)) ids.push(id);
      groupsByWord.set(form, ids);
    }
  }
});
const synonymVocabulary = [...groupsByWord.keys()];

function exactGroups(forms: readonly string[]): Set<number> {
  const ids = new Set<number>();
  for (const form of forms)
    for (const id of groupsByWord.get(form) ?? []) ids.add(id);
  return ids;
}

/** Groups of the word, also through a misspelling of a listed word («فنيش», «pamprs»). */
function queryGroups(forms: readonly string[]): Set<number> {
  const ids = exactGroups(forms);
  for (const form of forms) {
    const budget = allowedEdits(form);
    if (!budget) continue;
    for (const word of synonymVocabulary) {
      if (editDistance(form, word, budget) <= budget) {
        for (const id of groupsByWord.get(word)!) ids.add(id);
      }
    }
  }
  return ids;
}

// ---- Index ----------------------------------------------------------------------------

interface IndexedField {
  weight: number;
  /** Descriptions only count exact and prefix hits; typos there bring noise. */
  fuzzy: boolean;
  forms: string[];
  groups: Set<number>;
}

interface IndexedProduct {
  product: Product;
  name: string;
  nameGrams: Set<string>;
  fields: IndexedField[];
}

function indexField(
  text: string,
  weight: number,
  fuzzy: boolean,
): IndexedField {
  const forms = [...new Set(tokenize(text).flatMap(wordForms))];
  return { weight, fuzzy, forms, groups: exactGroups(forms) };
}

function indexProduct(
  product: Product,
  categoryNames: ReadonlyMap<string, string>,
): IndexedProduct {
  const name = normalizeSearchText(
    `${getProductDisplayName(product)} ${product.nameEn ?? ""}`,
  );
  return {
    product,
    name,
    nameGrams: bigrams(name),
    fields: [
      indexField(name, 1, true),
      indexField(product.brand ?? "", 1, true),
      indexField(
        productCategoryCodes(product)
          .map((code) => categoryNames.get(code) ?? "")
          .join(" "),
        0.7,
        true,
      ),
      indexField(
        product.variants.map((variant) => variant.labelAr).join(" "),
        0.6,
        true,
      ),
      indexField(
        `${product.description ?? ""} ${product.descriptionEn ?? ""}`,
        0.35,
        false,
      ),
    ],
  };
}

const indexCache = new WeakMap<
  readonly Product[],
  Map<string, IndexedProduct[]>
>();

function indexCatalog(
  products: readonly Product[],
  categories: readonly SearchCategoryName[] = [],
): IndexedProduct[] {
  const key = categories
    .map((c) => `${c.code}:${c.nameAr}:${c.nameEn ?? ""}`)
    .join("|");
  let byCategories = indexCache.get(products);
  if (!byCategories) {
    byCategories = new Map();
    indexCache.set(products, byCategories);
  }
  const cached = byCategories.get(key);
  if (cached) return cached;
  const names = new Map(
    categories.map((c) => [c.code, `${c.nameAr} ${c.nameEn ?? ""}`] as const),
  );
  const indexed = products.map((product) => indexProduct(product, names));
  byCategories.set(key, indexed);
  return indexed;
}

// ---- Scoring --------------------------------------------------------------------------

interface QueryWord {
  forms: string[];
  numeric: boolean;
  groups: Set<number>;
}

function parseQuery(query: string): QueryWord[] {
  const words = tokenize(query);
  const meaningful = words.filter((word) => !stopWords.has(word));
  return (meaningful.length ? meaningful : words).map((word) => {
    const forms = wordForms(word);
    const numeric = /^[\d.]+$/.test(word);
    return { forms, numeric, groups: numeric ? new Set() : queryGroups(forms) };
  });
}

function formScore(
  query: string,
  target: string,
  fuzzy: boolean,
  numeric: boolean,
): number {
  if (query === target) return 1;
  if (numeric) return 0;
  if (target.startsWith(query) && query.length >= 2) return 0.9;
  if (query.length >= 3 && target.includes(query)) return 0.7;
  if (!fuzzy) return 0;
  const budget = allowedEdits(query, Math.min(query.length, target.length));
  if (budget) {
    const distance = editDistance(query, target, budget);
    if (distance <= budget) return 0.8 - 0.1 * distance;
    // A misspelled start of a longer word: «فريشنير» for «فريشنرات».
    if (query.length >= 5 && target.length > query.length) {
      const head = editDistance(query, target.slice(0, query.length), budget);
      if (head <= budget) return 0.6 - 0.1 * head;
    }
  }
  return 0;
}

function wordScore(word: QueryWord, field: IndexedField): number {
  let best = 0;
  for (const query of word.forms) {
    for (const target of field.forms) {
      const score = formScore(query, target, field.fuzzy, word.numeric);
      if (score > best) best = score;
      if (best === 1) return field.weight;
    }
  }
  if (best < 0.85 && field.fuzzy) {
    for (const id of word.groups) {
      if (field.groups.has(id)) {
        best = 0.85;
        break;
      }
    }
  }
  return best * field.weight;
}

interface Scored {
  entry: IndexedProduct;
  score: number;
  matched: number;
}

function scoreProduct(
  entry: IndexedProduct,
  words: QueryWord[],
  phrase: string,
): Scored {
  let score = 0;
  let matched = 0;
  for (const word of words) {
    let best = 0;
    for (const field of entry.fields) {
      const value = wordScore(word, field);
      if (value > best) best = value;
    }
    if (best > 0) matched += 1;
    score += best;
  }
  if (phrase.length >= 2 && entry.name.includes(phrase)) {
    score += entry.name.startsWith(phrase) ? 1.5 : 1;
  }
  return { entry, score, matched };
}

const byScore = (left: Scored, right: Scored) =>
  right.matched - left.matched || right.score - left.score;

// ---- Public API -----------------------------------------------------------------------

/** Ranked, forgiving search. Never empty while something in the category resembles the query. */
export function searchProducts(
  products: readonly Product[],
  filter: ProductFilter,
): SearchResult {
  const inCategory = (product: Product) =>
    filter.categoryId === "all" || isInCategory(product, filter.categoryId);
  const words = parseQuery(filter.query);
  if (!words.length) {
    return { products: products.filter(inCategory), match: "all" };
  }
  const phrase = normalizeSearchText(filter.query);
  const scored = indexCatalog(products, filter.categories)
    .filter((entry) => inCategory(entry.product))
    .map((entry) => scoreProduct(entry, words, phrase));

  const exact = scored
    .filter((item) => item.matched === words.length)
    .sort(byScore);
  if (exact.length) {
    return {
      products: exact.map((item) => item.entry.product),
      match: "exact",
    };
  }

  const partial = scored.filter((item) => item.matched > 0).sort(byScore);
  if (partial.length) {
    return {
      products: partial
        .slice(0, CLOSEST_LIMIT)
        .map((item) => item.entry.product),
      match: "closest",
    };
  }

  const grams = bigrams(phrase);
  const similar = scored
    .map((item) => ({
      item,
      similarity: diceSimilarity(grams, item.entry.nameGrams),
    }))
    .filter(({ similarity }) => similarity >= CLOSEST_MIN_SIMILARITY)
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, CLOSEST_LIMIT)
    .map(({ item }) => item.entry.product);
  return similar.length
    ? { products: similar, match: "closest" }
    : { products: [], match: "none" };
}

/** Products matching every word of the query (typos, synonyms and both scripts allowed), best first. */
export function filterProducts(
  products: readonly Product[],
  filter: ProductFilter,
): readonly Product[] {
  const result = searchProducts(products, filter);
  return result.match === "closest" ? [] : result.products;
}

/** One product against a query, with the same forgiving rules; for lists that keep their own order. */
export function productMatchesQuery(product: Product, query: string): boolean {
  return filterProducts([product], { query, categoryId: "all" }).length > 0;
}
