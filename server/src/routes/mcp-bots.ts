import { getRun } from '../services/agent.js';
import { loadRecipes, saveRecipes } from '../services/recipes.js';
import { addSchedule, chatOf, fire, loadSchedules, MAX_SCHEDULES, talkToTeam, updateTeam, type Schedule } from '../services/schedules.js';
import type { McpTool } from './mcp.js';
import { createRecipe } from './recipes.js';
import { checkSchedule } from './schedules.js';

// Bots and teams for MCP clients: see them, set them up, start them, read what they wrote.
// Same checks as the form on the Bots page. Approvals stay with the person in
// Tandemind, and so do deleting a team and letting it read the whole PC.

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function teamOf(args: Record<string, unknown>): Schedule {
  const s = loadSchedules().find(x => x.id === text(args.team_id) && x.steps);
  if (!s) throw new Error('Team not found. list_bot_teams shows the team_id of every team.');
  return s;
}

function show(s: Schedule) {
  const recipes = loadRecipes();
  const run = s.runId ? getRun(s.runId) : undefined;
  return {
    team_id: s.id, name: s.name, when: s.when, on: s.enabled,
    status: run?.status === 'waiting' ? 'waiting for approval in Tandemind' : s.lastStatus ?? 'not run yet',
    ...(s.lastMessage ? { message: s.lastMessage } : {}),
    ...(s.question ? { question: s.question } : {}),
    ...(s.runId ? { run_id: s.runId } : {}),
    ...(s.step === undefined ? {} : { at_bot: s.step + 1 }),
    bots: s.steps!.map(b => {
      const r = recipes.find(x => x.id === b.recipeId);
      return { name: r?.name ?? '(its job was deleted)', recipe_id: b.recipeId, job: r?.prompt ?? '', values: b.values, note: b.note ?? '', model: b.model ?? 'auto', web: r?.allowWeb ?? false, max_steps: r?.maxSteps ?? 0, folder: r?.folder ?? '' };
    }),
  };
}

function save(args: Record<string, unknown>) {
  const old = args.team_id === undefined ? undefined : teamOf(args);
  if (args.bots !== undefined && !Array.isArray(args.bots)) throw new Error('bots must be a list');
  if (!old && loadSchedules().length >= MAX_SCHEDULES) throw new Error(`At most ${MAX_SCHEDULES} schedules`);
  const before = loadRecipes();
  try {
    const steps = (args.bots as Record<string, unknown>[] | undefined)?.map((b, i) => {
      if (!b || typeof b !== 'object') throw new Error(`Bot ${i + 1} is not filled in`);
      let recipeId = text(b.recipe_id);
      if (!recipeId) {
        const job = { name: text(b.name), prompt: text(b.job), folder: text(b.folder) || text(args.folder), allowWeb: b.web === true, maxSteps: b.max_steps === undefined ? 20 : b.max_steps };
        if (!Number.isInteger(job.maxSteps) || (job.maxSteps as number) < 1 || (job.maxSteps as number) > 200) throw new Error(`Bot ${i + 1}: max_steps is a whole number from 1 to 200`);
        if (!job.name || !job.prompt || !job.folder) throw new Error(`Bot ${i + 1} needs a name, a job and a folder (or a recipe_id)`);
        const same = loadRecipes().find(r => r.name === job.name && r.prompt === job.prompt && r.folder === job.folder && r.allowWeb === job.allowWeb && r.maxSteps === job.maxSteps && !r.mode && !r.skills && !r.extensions);
        recipeId = same?.id ?? createRecipe(job).id;
      }
      const model = text(b.model);
      return { recipeId, ...(b.values === undefined ? {} : { values: b.values }), ...(text(b.note) ? { note: text(b.note) } : {}), ...(model && model !== 'auto' ? { model } : {}) };
    });
    const s = checkSchedule({ name: args.name ?? old?.name, steps: steps ?? old?.steps, when: args.when ?? old?.when ?? { every: 'never' } });
    return show(old ? updateTeam(old.id, s) : addSchedule(s));
  } catch (e) {
    saveRecipes(before); // nothing half saved
    throw e;
  }
}

const TEAM_ID = { type: 'string', description: 'The team_id from list_bot_teams' };

export const BOT_TOOLS: Record<string, McpTool> = {
  list_bot_teams: {
    title: 'List bots and teams',
    description: "The user's bots and teams in Tandemind: every bot's job, values, note and model, when the team runs, how the last round went, and the question it is waiting on.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    run: () => loadSchedules().filter(s => s.steps).map(show),
  },
  save_bot_team: {
    title: 'Create or change a bot or team',
    description: 'Create a bot or team, or change one (give team_id; what you leave out stays as it is, but bots replaces the whole list). Bots work one after another and each one reads what the bots before it wrote. Saving does not start it: use run_bot_team.',
    inputSchema: {
      type: 'object',
      properties: {
        team_id: { type: 'string', description: 'Only to change a team that exists' },
        name: { type: 'string', description: 'Team name (at most 60 characters)' },
        folder: { type: 'string', description: 'Absolute path of an existing working folder, for bots without their own' },
        bots: {
          type: 'array', minItems: 1, maxItems: 6,
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              job: { type: 'string', description: 'What the bot does. May hold {words} in braces that values fills in' },
              values: { type: 'object', additionalProperties: { type: 'string' }, description: 'A text for every {word} in the job' },
              note: { type: 'string', description: 'Extra instruction for this bot (at most 1000 characters)' },
              model: { type: 'string', description: "'cloud' = best cloud model, 'auto' = as Tandemind is set, or an id from list_models" },
              web: { type: 'boolean', description: 'May search and read the web (default false)' },
              max_steps: { type: 'integer', minimum: 1, maximum: 200, description: 'Most steps in one round (default 20)' },
              folder: { type: 'string' },
              recipe_id: { type: 'string', description: 'Use a saved job instead of name, job, web and folder' },
            },
          },
        },
        when: {
          type: 'object',
          description: "When it runs by itself. Default {every:'never'} = only when started by hand",
          properties: {
            every: { type: 'string', enum: ['never', 'once', 'hours', 'day', 'weekdays', 'week', 'month'] },
            at: { type: 'string', description: 'once: YYYY-MM-DDTHH:MM' },
            hours: { type: 'integer', description: 'hours: 1-168' },
            time: { type: 'string', description: 'day, weekdays, week, month: HH:MM' },
            day: { type: 'integer', description: 'week: 0 = Sunday to 6 = Saturday' },
            date: { type: 'integer', description: 'month: 1-31' },
          },
          required: ['every'],
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: save,
  },
  run_bot_team: {
    title: 'Start a bot or team',
    description: 'Start a new round of a team. With message: answer the question it is waiting on, or give the round a special request. With bot too: only that bot works. Protected steps wait for the user in Tandemind. Follow it with bot_team_reports; stop_agent_run with its run_id stops it.',
    inputSchema: {
      type: 'object',
      properties: { team_id: TEAM_ID, message: { type: 'string' }, bot: { type: 'integer', minimum: 1, maximum: 6, description: 'Bot number, from 1; needs a message' } },
      required: ['team_id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: (args, req) => {
      const s = teamOf(args);
      const message = text(args.message);
      if (message.length > 4000) throw new Error('The message is too long (at most 4000 characters)');
      if (args.bot !== undefined && (!Number.isInteger(args.bot) || !message)) throw new Error('bot is a whole number from 1, and needs a message');
      const port = req.socket.localPort!;
      if (message) talkToTeam(s.id, message, args.bot === undefined ? undefined : (args.bot as number) - 1, port);
      else fire(s.id, port);
      const { team_id, status, run_id, at_bot } = show(teamOf(args));
      return { team_id, status, run_id, at_bot };
    },
  },
  bot_team_reports: {
    title: 'Read what a team wrote',
    description: "A team's chat, oldest first: what the user asked, every bot's full report, the files it made and how often it searched and opened pages, plus how the round stands now.",
    inputSchema: { type: 'object', properties: { team_id: TEAM_ID, last: { type: 'integer', minimum: 1, maximum: 100, description: 'How many lines (default 10)' } }, required: ['team_id'] },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    run: args => {
      const s = teamOf(args);
      const { bots: _bots, ...now } = show(s);
      const last = Number.isInteger(args.last) ? Math.min(100, Math.max(1, args.last as number)) : 10;
      return { ...now, chat: chatOf(s).slice(-last) };
    },
  },
};
