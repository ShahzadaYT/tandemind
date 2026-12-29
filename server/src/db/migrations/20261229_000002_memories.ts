// Migration: long-term memory (facts, corrections, lessons, what was built), searchable by words
// Created: 2026-12-29
//
// DOWN: reversible (drops the tables, and with them everything remembered)

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL, text TEXT NOT NULL, scope TEXT, status TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, source TEXT, evidence TEXT,
      created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL, used_at_ms INTEGER, uses INTEGER NOT NULL DEFAULT 0
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, content='memories', content_rowid='id', tokenize='porter unicode61');
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, text) VALUES (new.id, new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, text) VALUES ('delete', old.id, old.text);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF text ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, text) VALUES ('delete', old.id, old.text);
      INSERT INTO memories_fts(rowid, text) VALUES (new.id, new.text);
    END;`);
}

export function down(db: Db): void {
  db.exec('DROP TABLE IF EXISTS memories_fts; DROP TABLE IF EXISTS memories;');
}
