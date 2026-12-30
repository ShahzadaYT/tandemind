import type { AgentRun, AgentStep, ChatMessage } from './agent.js';
import { keywords } from './memory.js';

// Long jobs. When the history no longer fits, the model writes notes on it, and from then on sees those notes and the
// last part of the work. Nothing is thrown away: every result stays with the run, and look_back finds it again.

/** Notes that stand for the messages before `upTo` (an index in the full history, which a follow-up message continues). */
export interface Notes { upTo: number; text: string }

/** What a picture takes in a prompt, counted in characters. */
const PICTURE = 3500;
export const messageSize = (m: ChatMessage): number =>
  (m.content?.length ?? 0) + (m.images?.length ?? 0) * PICTURE + (m.tool_calls ?? []).reduce<number>((t, c) => t + String((c as any)?.function?.arguments ?? '').length, 0);
export const historySize = (messages: ChatMessage[]): number => messages.reduce((t, m) => t + messageSize(m), 0);

export const NOTES_REQUEST = `[This conversation is getting too long. Write the notes you need to go on with the job; the messages above will be replaced by them, only the newest stay. Do not call a tool and do not go on with the job now.
Use these headings, and write "none" where there is nothing:
GOAL: what the person wants in the end.
REQUESTS: every request, rule and limit the person gave, in their own words.
FACTS: what you found out and still need, with exact names, paths, numbers and line numbers.
DECISIONS: what was decided, and why.
DONE: what is finished, and how you know that it works.
FAILED: what was tried and did not work, with the reason, so it is not tried again.
OPEN: what is still to do.
NEXT: the one next step.
Copy names and numbers exactly. Do not guess: leave out what you did not see. At most 900 words.]`;

/** The model's answer as notes, or null when it is not usable. */
export function readNotes(reply: { content: string | null; toolCalls: unknown[]; cut?: boolean }): string | null {
  const text = (reply.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return reply.toolCalls.length || reply.cut || text.length < 150 || !/\bGOAL\b/i.test(text) || !/\bNEXT\b/i.test(text) ? null : text.slice(0, 9000);
}

/** Where the part starts that stays as it is: about a third of the budget, and never between a call and its result. Null: nothing worth folding. */
export function cutPoint(messages: ChatMessage[], from: number, budget: number): number | null {
  const starts = (m: ChatMessage) => m.role === 'assistant' || (m.role === 'user' && !m.images && !m.content?.startsWith('Tool result for'));
  let size = 0, at: number | null = null;
  for (let i = messages.length - 1; i > from; i--) {
    size += messageSize(messages[i]!);
    if (size > budget * 0.35 && at !== null) break;
    if (starts(messages[i]!)) at = i;
  }
  return at !== null && historySize(messages.slice(Math.max(1, from), at)) >= budget * 0.3 ? at : null;
}

/** What the program itself knows for certain, added under the model's notes. */
export function knownFacts(run: AgentRun, earlier: string[] = []): string {
  return [
    earlier.length ? `Earlier messages of the person:\n${earlier.slice(-8).map(t => `- ${t.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}` : '',
    run.changed?.length ? `Files changed so far: ${run.changed.slice(0, 40).join(', ')}` : '',
    run.plan ? `Plan:\n${run.plan.map(i => `${i.done ? '[x]' : '[ ]'} ${i.text}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

/** The history as the model gets it. `taskAt`: where the message stands that started this run; it is never lost to the notes. */
export function withNotes(messages: ChatMessage[], notes: Notes | undefined, taskAt: number, budget: number): ChatMessage[] {
  if (!notes || notes.upTo >= messages.length) return messages;
  const task = taskAt < notes.upTo ? messages[taskAt]?.content ?? '' : '';
  const room = Math.max(1500, Math.floor(budget * 0.15));
  return [
    messages[0]!,
    { role: 'user', content: `[Your own notes on the work so far. The messages they stand for are no longer shown; look_back finds the full result of an earlier step.]\n${notes.text}${task ? `\n\n[The task, word for word:]\n${task.length > room ? `${task.slice(0, room)}\n…[shortened]` : task}` : ''}` },
    ...messages.slice(notes.upTo),
  ];
}

/** An earlier result of this conversation: by the number of its step, or the ones that fit some words best. */
export function lookBack(run: AgentRun, earlier: AgentRun[], ask: { step?: number; query?: string }): string {
  const usable = (s: AgentStep) => s.kind === 'tool' && !!s.result && s.tool !== 'look_back' && s.tool !== 'plan';
  const title = (s: AgentStep, old: boolean) => `${old ? 'Earlier message, step' : 'Step'} ${s.id}: ${s.tool} ${JSON.stringify(s.args ?? {}).slice(0, 200)} (${s.status === 'failed' ? 'failed' : 'worked'})`;
  if (ask.step) {
    const s = run.steps.find(x => x.id === ask.step && usable(x));
    return s ? `${title(s, false)}\n${s.result}` : `Step ${ask.step} has no result to show.`;
  }
  const want = keywords(ask.query ?? '');
  if (!want.length) return 'Say which step (a number) or a few words to look for.';
  const all = [...earlier.flatMap(r => r.steps.filter(usable).map(s => ({ s, old: true }))), ...run.steps.filter(usable).map(s => ({ s, old: false }))];
  const found = all.map((x, i) => {
    // Whole words count: "f1" is not "f10". A part of a word is still a hint.
    const text = `${x.s.tool} ${JSON.stringify(x.s.args ?? {})}`.toLowerCase(), low = x.s.result!.toLowerCase();
    const head = new Set(keywords(text)), body = new Set(keywords(low));
    const worth = (w: string) => (head.has(w) ? 2 : text.includes(w) ? 0.5 : 0) + (body.has(w) ? 1 : low.includes(w) ? 0.25 : 0);
    return { ...x, i, score: want.reduce((n, w) => n + worth(w), 0) };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || b.i - a.i).slice(0, 3);
  if (!found.length) return `Nothing in the earlier steps fits "${ask.query}".`;
  return found.map(({ s, old }) => {
    const text = s.result!, low = text.toLowerCase();
    if (text.length <= 3000) return `${title(s, old)}\n${text}`;
    // The part where most of the words stand together.
    const spots = want.flatMap(w => { const at = low.indexOf(w); return at < 0 ? [] : [at]; });
    const near = (at: number) => want.filter(w => low.slice(Math.max(0, at - 1000), at + 2000).includes(w)).length;
    const best = Math.max(0, (spots.sort((a, b) => near(b) - near(a) || a - b)[0] ?? 0) - 1000);
    return `${title(s, old)}\n${best ? '…' : ''}${text.slice(best, best + 3000)}…${old ? '' : `\n[part of it; look_back with step ${s.id} for all of it]`}`;
  }).join('\n\n');
}
