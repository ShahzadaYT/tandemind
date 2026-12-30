// Does the model on this PC write a useful skill from a job? Plays a hard job through the real agent and prints what it wants to keep.
//   HUB_KEY=... node --import tsx scripts/learn-check.mts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDb } from '../src/db/index.js'
import { answerApproval, hubChat, learnFrom, startRun } from '../src/services/agent.js'
import { worthLearning } from '../src/services/agent-learn.js'

initDb()
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-check-'))
// The tool wants its input sorted, without a header, and with ; between the fields, and tells so one at a time.
fs.writeFileSync(path.join(root, 'load.py'), `import sys
rows = open(sys.argv[1], encoding="utf-8").read().splitlines()
if any("," in r for r in rows): sys.exit("E17: bad separator")
if rows[0].startswith("id"): sys.exit("E23: line 1 is not a record")
ids = [int(r.split(";")[0]) for r in rows]
if ids != sorted(ids): sys.exit("E31: ids must go up")
open("loaded.ok", "w").write(str(len(rows))); print("loaded", len(rows))
`)
fs.writeFileSync(path.join(root, 'people.csv'), 'id,name\n3,Cy\n1,Al\n2,Bo\n')
const chat = hubChat(process.env.HUB_URL ?? 'http://127.0.0.1:31416', process.env.HUB_KEY!)
const run = startRun({ task: 'Load people.csv with "python load.py <file>". Start by just trying it. Do not change load.py or people.csv: make a copy.', folder: root, mode: 'private' }, chat)
while (run.status === 'running' || run.status === 'waiting') { const p = run.steps.find(s => s.status === 'pending'); if (p) answerApproval(run.id, p.id, true); await new Promise(r => setTimeout(r, 100)) }
console.log(run.status, 'loaded:', fs.existsSync(path.join(root, 'loaded.ok')), 'steps:', run.steps.filter(s => s.kind === 'tool').map(s => `${s.tool}:${s.status}`).join(' '), 'would offer by itself:', worthLearning(run))
const at = Date.now()
console.log(JSON.stringify((await learnFrom(run.id, chat))?.lesson, null, 1).replace(/\\n/g, '\n'), Math.round((Date.now() - at) / 1000), 's')
process.exit(0)
