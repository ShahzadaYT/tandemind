// Migration: every chat remembers its own route (cloud only, this PC only, ...)
// Created: 2026-12-31
//
// DOWN: reversible (drops the column)

import type { Db } from '../types.js';

export function up(db: Db): void {
  const have = (db.prepare('PRAGMA table_info(playground_conversations)').all() as { name: string }[]).some(c => c.name === 'hub_mode');
  if (!have) db.exec('ALTER TABLE playground_conversations ADD COLUMN hub_mode TEXT');
}

export function down(db: Db): void {
  db.exec('ALTER TABLE playground_conversations DROP COLUMN hub_mode');
}
