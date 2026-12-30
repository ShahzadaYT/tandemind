// Migration: how the jobs that used a memory ended, so good ones rank higher and bad ones drop out
// Created: 2026-12-29
//
// DOWN: reversible (drops the two counters)

import type { Db } from '../types.js';

export function up(db: Db): void {
  const have = new Set((db.prepare('PRAGMA table_info(memories)').all() as { name: string }[]).map(c => c.name));
  for (const c of ['worked', 'failed']) if (!have.has(c)) db.exec(`ALTER TABLE memories ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`);
}

export function down(db: Db): void {
  db.exec('ALTER TABLE memories DROP COLUMN worked; ALTER TABLE memories DROP COLUMN failed;');
}
