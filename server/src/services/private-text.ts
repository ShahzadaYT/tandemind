// Text that must stay on this PC even in Automatic. A false hit only costs waiting for the local model.
// ponytail: a word list, so hinted-at content is missed; the Private switch is the sure way.
const PRIVATE = /\b(uncensored|nsfw|18\+|xxx|porn\w*|erotic\w*|nud(?:e|es|ity)|naked|topless|sex(?:ual\w*|y)?|intercourse|fetish\w*|keep (?:this |it )?(?:private|local)|do not send (?:this |it )?to the cloud)(?!\w)/i;

/** Looks at the whole conversation, so one private message keeps the rest of the chat local too. */
export function looksPrivate(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return messages.some(m => {
    if (m?.role === 'system' || m?.role === 'developer') return false; // the app's own words, not the person's
    const c = m?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join(' ') : '';
    return PRIVATE.test(text);
  });
}
