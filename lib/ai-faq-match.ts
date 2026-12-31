/**
 * Whole-word matching for FAQ and knowledge lookups.
 *
 * Plain substring matching let a greeting such as "hi" match any question containing "which".
 */

const FILLER_WORDS = new Set([
  "hello", "please", "thanks", "thank", "there", "which", "where", "about", "okay", "sasa", "mambo",
  "habari", "asante", "today", "would", "could",
]);

function words(text: string): string {
  return (text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function containsWords(haystack: string, needle: string): boolean {
  return Boolean(needle) && ` ${haystack} `.includes(` ${needle} `);
}

/** A customer message is specific enough to be looked up inside a longer text. */
function isSpecific(message: string): boolean {
  if (message.includes(" ")) return true;
  return message.length >= 4 && !FILLER_WORDS.has(message);
}

/** True when the message contains the whole title/question, or is a specific phrase found in `body`. */
export function matchesKnowledge(message: string, title: string, body: string = title): boolean {
  const m = words(message);
  if (!m) return false;
  if (containsWords(m, words(title))) return true;
  return isSpecific(m) && containsWords(words(body), m);
}
