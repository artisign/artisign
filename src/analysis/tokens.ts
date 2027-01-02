import { PLURAL_S_MIN_LENGTH } from "./constants.js";

export function singularCandidates(word: string): string[] {
  if (word.length < PLURAL_S_MIN_LENGTH || !word.endsWith("s") || /(ss|us|is)$/.test(word))
    return [];
  const forms = [word.slice(0, -1)];
  if (word.endsWith("es")) forms.push(word.slice(0, -2));
  if (word.endsWith("ies")) forms.push(word.slice(0, -3) + "y");
  return forms;
}

export function singular(word: string, vocabulary: Set<string>, text?: Set<string>): string {
  return singularCandidates(word).find((form) => vocabulary.has(form) || text?.has(form)) ?? word;
}

export function tokens(text: string): string[] {
  return text
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function normalizedNames(
  names: Iterable<string>,
  extraWords?: Iterable<string>,
): Map<string, string[]> {
  const words = new Map<string, string[]>();
  const vocabulary = new Set(extraWords);
  for (const name of names) {
    if (words.has(name)) continue;
    const parts = tokens(name);
    words.set(name, parts);
    for (const word of parts) vocabulary.add(word);
  }
  for (const [name, parts] of words) {
    words.set(
      name,
      parts.map((word) => singular(word, vocabulary)),
    );
  }
  return words;
}
