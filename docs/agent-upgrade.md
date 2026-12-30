# Tandemind agent upgrade (design, 2026-12-29)

Aim: the built-in agent does long, real jobs on this PC with one local model (Qwen4 35B), and uses free cloud models
only for the parts that may leave the PC. No Claude Code, no Codex, no new dependency.

## What was learned

| From | Lesson | What Tandemind does with it |
|---|---|---|
| qwen-code, ECC, ai-agent-book | A long job needs a structured summary, with "what failed, do not retry" | 1. Long-job memory |
| DeepSeek-Reasonix, caveman | Shorten what the model reads, keep the original so it can be looked up | 1. `look_back` |
| qwen-code, Reasonix | Pictures go in a user message after the tool results; keep only the newest few | 2. Eyes |
| qwen-code, ai-agent-book | A read-only helper with few tools and a fresh start keeps the main job small | 3. Helpers |
| opencodex, ai-agent-book | A cloud model is a good second worker when it gets only what it needs | 3. Cloud helpers |
| ruflo, roampal-core, plur | A memory is as good as its results: tests that passed, thumbs up or down | 4. Learning from proof |
| Reasonix, locally-uncensored (idea only) | Start a program, wait for a line of its output, test it, stop it | 5. Background programs |
| qwen-code | "Read-only" is only believed for extensions the person trusts | 6. Trusted extensions |
| ai-agent-book, openevolve | Easy tests prove nothing | 7. Harder test jobs |
| llama.cpp notes | Newer engine code for this kind of model exists; gain on this card unknown | Later: measure in a separate folder, needs a download |

## What changes, in short

| The agent | The Tandemind app |
|---|---|
| Writes notes in long jobs, can look back at old results | A "trust" switch per extension: tools that only read stop asking |
| Sees pictures, only on this PC | Asks before a cloud helper gets text from a job that has read this PC |
| Uses helpers: Qwen for files, free cloud models for general questions | Shows the new steps in plain words in the chat |
| Learns from checks that passed and from thumbs up or down | Keeps how well each memory worked |
| Keeps programs running while it tests them | Harder test jobs; later a hidden browser and a newer llama.cpp |

## Who does which part

| Work | Runs on | Rule |
|---|---|---|
| The main job, files, commands, pictures | Qwen on this PC | Always the first choice |
| Search and reading in the project | A helper: Qwen with a fresh start, one at a time | Read-only, few steps |
| General questions and web research | Up to 3 cloud helpers at the same time | They get only the text of the question. If the job has read this PC, the person sees that text and says yes. Never on Private |
| Checking the finished work | The other side in the checking modes; a fresh Qwen on Private | Bigger jobs with changed files only |
| Stuck job | Cloud takeover, as before | Asks first, as before |

## Parts

1. **Long-job memory.** When the history no longer fits, the model writes notes (goal, requests, facts, decisions, done,
   failed, next). The model then sees: system prompt, notes, the last part of the job. Everything stays in the database;
   `look_back` finds an old result by words or step number. If the notes fail, the old shortening takes over.
2. **Eyes.** `view_image` opens a picture in the folder; attached pictures and pictures from extensions are shown too. Only the
   model on this PC gets them, scaled to 1024 px, the newest ones only.
3. **Helpers.** One tool, `helper`, with a list of questions and `where: pc | cloud`.
4. **Learning from proof.** A run that ends with passing checks (and did not edit the tests) credits the memories it used;
   checks that still fail, or a thumbs down, count against them. Good ones rank higher, bad ones drop out.
5. **Background programs.** `start_program`, `read_program`, `stop_program`. Starting asks like a command. All stop when the job ends.
6. **Trusted extensions.** Per extension, off by default: tools that say they only read run without asking.
7. **Harder test jobs** in `server/scripts/agent-bench.mts`, compared per job.

Left out on purpose: swarms of agents, invented confidence scores, fixed taste rules, a second model in memory.
Later: hidden browser, page-reader fallback, cooldowns of cloud models kept over a restart, newer llama.cpp.

## State (2026-12-29)

All seven parts are built and tested with a scripted model. Not yet measured with the real Qwen, so no claim about better or faster.

Measure (graphics card free, own data folder; `--against` compares with an older result, job by job):
`HUB_KEY=... LOCALHUB_DATA_DIR=... FREEAPI_DB_PATH=... node --import tsx scripts/agent-bench.mts --out=new.json --against=old.json`

Known limits: trust believes what an extension says about its own tools; skills get no credit from results yet; the second
look by the same Qwen stays only if the measurement shows that it helps.

## Second round (2026-12-29): sharing the card, own files, proof

1. **Sharing the graphics card** (`services/card-watch.ts`, `engine.ts`). Every 3 s Tandemind asks the driver who works on the
   card (NVIDIA only). Three signs within 24 s mean another program works there: the running answer is finished, the model
   leaves, and comes back when the card is quiet. A render works in pulses, so memory that comes and goes is a sign too.
   Safeguards: a longer quiet time for a program that keeps coming back, jobs wait at most 2 hours and can be continued, and
   "Use it now" said twice for the same program leaves that program alone for good. Switch: Models > Overview.
2. **Own project files** (`services/agent-notebook.ts`). One Markdown file per folder, in Tandemind's own data folder. The agent
   writes it with `project_notes` and reads it before the next job there. The person can read, change and delete it
   (Agent > Memory). `AGENTS.md` in the folder is read only; the files of other assistants are never changed by the file tools
   (a command that the person approves still could).
3. **Proof before "done"** (`services/agent-proof.ts`). After changes the agent must have run or read back its work. It is asked once
   when it did not, and the answer lists what was and was not checked.
4. **Always allow, per folder** (`services/agent-allowed.ts`). One exact command, or changing files. Never installs, pushes or
   deletes, and never after the job read outside text. List: Agent > Projects.
5. **Window.** The model list no longer walks the added folders at every look (1.6 s of standstill every few seconds with a
   whole workspace added, now 13 ms); new files are searched for in the background every 10 minutes. Steps of a long job are drawn again only when they change; the model's process runs below normal priority.

The agent has no model name in its logic: history size follows the context of whichever model is loaded.
