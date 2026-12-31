import { Router, type Request, type Response } from 'express';
import fs from 'node:fs';
import multer from 'multer';
import { getDb } from '../db/index.js';
import { keepFile } from '../services/agent-media.js';
import { ACCEPTED_EXTENSIONS, IngestError, ingestFile, uploadFolder, type IngestedAttachment } from '../services/attachment-ingest.js';

export const attachmentsRouter = Router();

const MAX_FILES = 10;
const MAX_FILE_BYTES = 250 * 1024 * 1024;

attachmentsRouter.get('/types', (_req, res) => { res.json({ extensions: ACCEPTED_EXTENSIONS, maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES }); });

// Uploads go to a folder on disk, not to RAM, and the folder is gone when the answer is sent.
attachmentsRouter.post('/ingest', (req: Request, res: Response) => {
  const folder = uploadFolder();
  const done = () => fs.rm(folder, { recursive: true, force: true }, () => undefined);
  let n = 0;
  const storage = multer.diskStorage({ destination: folder, filename: (_req, _file, cb) => cb(null, String(n++)) });
  multer({ storage, limits: { files: MAX_FILES, fileSize: MAX_FILE_BYTES }, defParamCharset: 'utf8' }).array('files', MAX_FILES)(req, res, async (err: unknown) => {
    try {
      if (err) {
        const code = err instanceof multer.MulterError ? err.code : '';
        res.status(code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: { message: code === 'LIMIT_FILE_SIZE' ? 'A file can be 250 MB at most.' : /LIMIT/.test(code) ? `Attach ${MAX_FILES} files at most at a time.` : 'The files could not be read.' } });
        return;
      }
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (!files.length) { res.status(400).json({ error: { message: 'No files were sent.' } }); return; }
      const local = (req.query.targetMode ?? (req.body as { targetMode?: string } | undefined)?.targetMode) === 'local';
      const attachments: IngestedAttachment[] = [];
      const failed: { filename: string; message: string }[] = [];
      for (const f of files) {
        if (res.destroyed) return; // the person took it back: stop working on it
        try {
          const read = await ingestFile(getDb(), f.path, f.originalname, f.mimetype, local, req.query.private === '1');
          // The Agent hands files on to other programs, which need the file itself.
          if (req.query.keep === '1') keepFile(read, f.path);
          attachments.push(read);
        }
        catch (e) { failed.push({ filename: f.originalname, message: e instanceof IngestError ? e.message : `${f.originalname} could not be read.` }); }
      }
      res.status(attachments.length ? 200 : 422).json({ attachments, failed, ...(attachments.length ? {} : { error: { message: failed.map(f => f.message).join(' ') } }) });
    } finally { done(); }
  });
});
