import { Recipe } from '../types/recipe';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Recipes whose title appears in the assistant's text (ignoring case, punctuation and **bold**),
 * in the order they appear. The server sends every recipe it looked at, so matching the text is what
 * tells us which ones were actually suggested.
 */
export function matchIdeas(text: string, candidates: Recipe[], max = 5): Recipe[] {
  const haystack = ` ${norm(text)} `;
  const found: { recipe: Recipe; at: number }[] = [];
  const seen = new Set<string>();
  for (const recipe of candidates) {
    if (seen.has(recipe.id)) continue;
    const title = norm(recipe.title);
    if (title.length < 4) continue;
    const at = haystack.indexOf(` ${title} `);
    if (at >= 0) {
      seen.add(recipe.id);
      found.push({ recipe, at });
    }
  }
  return found.sort((a, b) => a.at - b.at).slice(0, max).map((f) => f.recipe);
}
