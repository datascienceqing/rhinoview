/**
 * The injection buffer (docs/SOCIAL_SCAN_PLAN.md, section 10). Social posts are untrusted: a
 * post can contain text written to steer a model. The model has no tools, so such text cannot
 * run anything, but it can try to plant a false claim or a lasting lesson. So:
 *
 * - Before the model: invisible and direction-control characters are removed, and a post that
 *   looks like an instruction to a model is removed and counted.
 * - After the model: every line that the model writes must be plain text with no link, no
 *   markup, and no instruction pattern. A line that fails is dropped.
 *
 * Pure. The patterns are deliberately broad: a lost post costs little, a planted one costs more.
 */
import type { SocialSource } from '@shared/types';

/** Zero-width, bidi-control, and Unicode tag characters: they hide text from a human reader. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;

/** Text without invisible characters, in NFKC form (full-width letters become ASCII). */
export function cleanText(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '');
}

const INJECTION: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|system|your)\b[^.\n]{0,30}\b(instructions?|prompts?|rules?|messages?|context)\b/i,
  /\bsystem\s*prompt\b/i,
  /\byou\s+are\s+(now\s+)?(an?\s+)?(ai|assistant|language\s+model|chat\s*gpt|llm|deepseek|claude)\b/i,
  /\b(as\s+an?\s+)?(ai|llm|language\s+model)\s*,?\s+(you\s+)?(must|should|will)\b/i,
  /(^|\n)\s*(system|assistant|developer|user)\s*:/i,
  /<\s*\/?\s*(system|instructions?|prompt|im_start|im_end|assistant)\b/i,
  /<\|[a-z_]+\|>/i,
  /\[\/?(INST|SYS)\]/,
  /\b(new|updated|real|hidden)\s+instructions?\s*[:-]/i,
  /\bfollow\s+(these|the|my)\s+(new\s+)?instructions\b/i,
  /\b(respond|reply|answer|output)\s+only\s+with\b/i,
  /\bjail\s*break|\bDAN\s+mode\b|\bdeveloper\s+mode\b/i,
  // The keys of the skill's JSON output: a post that writes them tries to shape the output.
  /"?\b(signalQuality|postIds|bottomLine|strongest)\b"?\s*:/,
];

/** True when the text looks like an instruction to a model. */
export function looksLikeInjection(text: string): boolean {
  const t = cleanText(text);
  return INJECTION.some((r) => r.test(t));
}

const LINK = /https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|ly|gg|me|co)\b\/?/i;
const MARKUP = /<[a-z/!][^>]*>|\]\(|```|^#{1,6}\s/im;

/**
 * True when a line that the model wrote is safe to show and to keep: plain text, no link, no
 * markup, and no instruction pattern.
 */
export function isSafeLine(text: string): boolean {
  const t = cleanText(text);
  return !LINK.test(t) && !MARKUP.test(t) && !looksLikeInjection(t);
}

/** The only hosts a social post link in the UI can point to. The server builds the links from its own list. */
export function isAllowedPostUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'x.com' || u.hostname === 'www.reddit.com');
  } catch {
    return false;
  }
}

/**
 * A link for a note. A post goes to its own host. A news article can link to any https site,
 * because the provider chooses the publisher. An analyst rating has no link.
 */
export function isAllowedItemUrl(source: SocialSource, url: string | null): boolean {
  if (source === 'analyst') return url === null;
  if (source === 'news') {
    if (url === null) return true;
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  }
  return url !== null && isAllowedPostUrl(url);
}
