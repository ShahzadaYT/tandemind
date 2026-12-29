import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { MediaError, runSpeech } from '../services/media.js';
import { installWhisper, whisperStatus } from '../services/local-whisper.js';
import { routePref } from '../services/route-pref.js';

export const voiceRouter = Router();

/** Whether a cloud model of this kind is switched on and has a key. */
const usable = (modality: 'audio' | 'transcription') => !!getDb().prepare(`
  SELECT 1 FROM media_models m WHERE m.modality = ? AND m.enabled = 1 AND (m.platform = 'freetts' OR EXISTS (
    SELECT 1 FROM api_keys k WHERE k.platform = m.platform AND k.enabled = 1 AND k.status IN ('healthy', 'unknown'))) LIMIT 1`).get(modality);

voiceRouter.get('/status', (_req, res) => {
  res.json({ localWhisper: whisperStatus(), cloudSttAvailable: usable('transcription'), ttsAvailable: usable('audio'), localOnly: routePref() === 'local-only' });
});

// {model: 'fast' | 'all'}: 25 European languages, or every language at half the speed.
voiceRouter.post('/install-whisper', (req, res) => {
  installWhisper(req.body?.model === 'all' ? 'all' : 'fast');
  res.status(202).json(whisperStatus());
});

const ttsSchema = z.object({ text: z.string().trim().min(1).max(5000), voice: z.string().max(100).optional(), model: z.string().max(200).optional() });

// Cloud voices only: the app reads aloud with the voices of Windows unless the person picks one of these.
voiceRouter.post('/tts', async (req, res) => {
  const body = ttsSchema.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: { message: 'Send between 1 and 5,000 characters of text.' } }); return; }
  if (routePref() === 'local-only') { res.status(403).json({ error: { message: 'Local only is on, so text is not sent to a cloud voice. Use a voice of this PC.' } }); return; }
  try {
    const { text, voice, model } = body.data;
    const out = await runSpeech(model, { input: text, voice });
    res.type(out.contentType).send(out.audio);
  } catch (err) {
    res.status(err instanceof MediaError ? err.status : 502).json({ error: { message: `The text could not be read aloud: ${(err as Error).message}` } });
  }
});
