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
  const t = words(title);
  // A one-word filler title ("About") must not capture every message that happens to contain it.
  if (containsWords(m, t) && (m === t || !FILLER_WORDS.has(t))) return true;
  return isSpecific(m) && containsWords(words(body), m);
}

/** True when `phrase` appears as whole words in `text`. */
export function mentions(text: string, phrase: string): boolean {
  return containsWords(words(text), words(phrase));
}

const GREETING = /^(?:(hi|hello|hey|hallo|good (?:morning|afternoon|evening))(?: there)?|(habari(?: yako| za (?:asubuhi|mchana|jioni))?|mambo(?: vipi)?|sasa|niaje|jambo|hujambo))$/;
const THANKS = /^(?:(thanks|thank you|thanks a lot|thank you so much|thank you very much)|(asante(?: sana)?))$/;

/** A reply for a message that is only a greeting or a thank-you; null when it asks for anything. */
export function smallTalkReply(message: string, businessName: string): string | null {
  const m = words(message);
  const greeting = GREETING.exec(m);
  if (greeting) {
    return greeting[2]
      ? `Habari! Karibu ${businessName}. Naweza kukusaidia aje?`
      : `Hello! Welcome to ${businessName}. How can I help you?`;
  }
  const thanks = THANKS.exec(m);
  if (thanks) return thanks[2] ? "Karibu! Kuna kitu kingine?" : "You're welcome! Is there anything else I can help with?";
  return null;
}
