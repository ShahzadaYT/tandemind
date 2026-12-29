// Migration: attachments can be videos, documents, code and audio, not only images
// Created: 2026-12-29
//
// DOWN: reversible (drops the four columns; rows that are not images lose their extracted text)

import type { Db } from '../types.js';

const COLUMNS = { kind: "TEXT NOT NULL DEFAULT 'image'", filename: 'TEXT', meta_json: 'TEXT', extracted_text: 'TEXT' };
const existing = (db: Db) => (db.prepare('PRAGMA table_info(playground_attachments)').all() as { name: string }[]).map(c => c.name);

export function up(db: Db): void {
  const have = existing(db);
  for (const [name, type] of Object.entries(COLUMNS)) if (!have.includes(name)) db.exec(`ALTER TABLE playground_attachments ADD COLUMN ${name} ${type}`);
}

export function down(db: Db): void {
  const have = existing(db);
  if (have.includes('kind')) db.exec("DELETE FROM playground_attachments WHERE kind <> 'image'");
  for (const name of Object.keys(COLUMNS)) if (have.includes(name)) db.exec(`ALTER TABLE playground_attachments DROP COLUMN ${name}`);
}
