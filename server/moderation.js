// Automated content checks. Deliberately conservative and explainable.
//
// Principles (from the product brief):
//  * Ordinary sadness, grief, anger and heartbreak are NOT a reason to hold anything.
//  * Someone describing their OWN pain is supported (care note), never silenced.
//  * Anything uncertain or risky (links, contact details, threats, encouragement of
//    self-harm) is HELD for a human look rather than published automatically.
//  * Keyword filters are weak against hate speech; that is why reports + review exist.

const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|co|in|me|ly|xyz|ru|cn|info|biz|link|top|click|shop|site)\b(?:\/\S*)?/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const HANDLE_RE = /(?<![\w@.])@[a-z0-9_.]{3,}/i;
const SOCIAL_RE = /\b(?:instagram|insta|snapchat|snap|telegram|whatsapp|discord|tiktok|kik|signal)\b[^.\n]{0,24}?(?:[:@]|\bme\b|\bid\b|\bhandle\b|\bdm\b|\badd\b)/i;
const ADDRESS_RE = /\b\d{1,5}[a-z]?\s+(?:[a-z]+\s+){1,3}(?:street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?|boulevard|blvd|colony|nagar|apartments?|apt\.?|flat)\b/i;
const SCAM_RE = /\b(?:bitcoin|crypto(?:currency)? (?:investment|trading)|forex|guaranteed returns?|investment opportunity|make money fast|earn \$?\d+|click (?:here|the link)|free (?:gift|iphone)|loan offer|casino|cashapp|paypal me|dm me for|work from home and earn)\b/i;
const THREAT_RE = /\b(?:i(?:'ll|’ll| will|'m going to|’m going to|'m gonna|’m gonna| am going to| am gonna)|(?:we(?:'re|’re| are) )?(?:going to|gonna))\s+(?:kill|hurt|find|beat|stab|shoot|destroy|rape|burn)\s+(?:you|u|him|her|them|your)\b/i;
const ENCOURAGE_RE = /\b(?:kill yourself|kys|go die|just die|you should die|end yourself|hang yourself|nobody would miss you)\b/i;
const NEGATED_BEFORE = /(?:don'?t|do not|never|won'?t|please don'?t|not|dont|n’t)\s+(?:ever\s+)?$/i;
const CARE_RE = /\b(?:kill(?:ing)? myself|end(?:ing)? my (?:own )?life|want(?:ed)? to die|wish i (?:was|were) dead|don'?t want to (?:be here|live|exist)|dont want to (?:be here|live|exist)|suicid\w*|self[- ]?harm\w*|hurt(?:ing)? myself|cut(?:ting)? myself|no reason to live|better off without me|abus(?:e|ed|ive)|he hits me|she hits me|hits me|beat(?:s|ing)? me|afraid to go home|not safe at home|molest\w*|assault(?:ed)?|raped)\b/i;

function digitsRunIsPhone(text) {
  const runs = text.match(/[+\d][\d\s().-]{8,}\d/g) || [];
  return runs.some((r) => {
    const digits = r.replace(/\D/g, '').length;
    return digits >= 10 && digits <= 15 && !/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(r.trim());
  });
}

function hasUnnegated(text, re) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let m;
  while ((m = g.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 24), m.index);
    if (!NEGATED_BEFORE.test(before)) return true;
  }
  return false;
}

/**
 * @returns {{verdict:'ok'|'hold'|'reject', reasons:string[], care:boolean, message?:string}}
 */
export function assess(text, { minChars = 0, holdLinks = true, blockedTerms = '' } = {}) {
  const reasons = [];
  const t = text.trim();
  const len = [...t].length;

  if (len < minChars) {
    return { verdict: 'reject', reasons: ['too_short'], care: false, message: 'That’s a little short for a letter. Say a bit more, even a few sentences.' };
  }
  if (/(.)\1{24,}/u.test(t) || /\b(\w+)(?:\s+\1\b){7,}/i.test(t)) {
    return { verdict: 'reject', reasons: ['repetition'], care: false, message: 'This looks like repeated text. Try writing it in your own words.' };
  }
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (len >= 12 && letters / len < 0.4) {
    return { verdict: 'reject', reasons: ['not_text'], care: false, message: 'This doesn’t look like a letter. Dear Stranger is for words.' };
  }

  const urls = t.match(URL_RE) || [];
  if (urls.length && holdLinks) reasons.push('link');
  if (EMAIL_RE.test(t)) reasons.push('email');
  if (HANDLE_RE.test(t) || SOCIAL_RE.test(t)) reasons.push('social_handle');
  if (digitsRunIsPhone(t)) reasons.push('phone_number');
  if (ADDRESS_RE.test(t)) reasons.push('street_address');
  if (SCAM_RE.test(t)) reasons.push('scam_pattern');
  if (THREAT_RE.test(t)) reasons.push('threat');
  if (hasUnnegated(t, ENCOURAGE_RE)) reasons.push('encourages_self_harm');

  const terms = String(blockedTerms || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (terms.length) {
    const lower = t.toLowerCase();
    if (terms.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(lower))) {
      reasons.push('blocked_term');
    }
  }

  const care = CARE_RE.test(t);
  return { verdict: reasons.length ? 'hold' : 'ok', reasons, care };
}

export const HOLD_MESSAGE =
  'Thank you. Your words are safe, and they’re waiting for a quick human look before they appear. That usually happens within a day. Nothing is wrong. We check anything that might contain contact details or links.';
