import { PLURAL_IES_MIN_LENGTH, PLURAL_S_MIN_LENGTH } from "./constants.js";

function singular(word: string): string {
  if (word.length >= PLURAL_IES_MIN_LENGTH && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (/(sses|xes|ches|shes)$/.test(word) || (word.endsWith("uses") && !/(auses|ouses)$/.test(word)))
    return word.slice(0, -2);
  if (word.length >= PLURAL_S_MIN_LENGTH && word.endsWith("s") && !/(ss|us|is)$/.test(word))
    return word.slice(0, -1);
  return word;
}

export function tokens(text: string): string[] {
  return text
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(singular);
}

export function propertyKey(property: string): string {
  return tokens(property).join(" ");
}
