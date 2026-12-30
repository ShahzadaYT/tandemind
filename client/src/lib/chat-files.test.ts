import { describe, expect, it } from 'vitest'
import { describeFile, estimateTokens, imageRefs, requestText, toMessageContent, toMessageFile, type Ingested } from './chat-files'

const video: Ingested = {
  id: 'v', ref: 'attachment:v', kind: 'video', filename: 'clip.mp4', mime: 'video/mp4', sizeBytes: 5e6, estimatedTokens: 1500, durationSec: 42,
  frames: [{ sha256: 'a', ref: 'attachment:a', url: '/a', timestampSec: 3 }, { sha256: 'b', ref: 'attachment:b', url: '/b', timestampSec: 21 }],
  transcript: '[0:03] hello',
}
const photo: Ingested = { id: 'p', ref: 'attachment:p', kind: 'image', filename: 'cat.png', mime: 'image/jpeg', sizeBytes: 120_000, estimatedTokens: 900 }
const doc: Ingested = { id: 'd', ref: 'text:d', kind: 'document', filename: 'plan.pdf', mime: 'application/pdf', sizeBytes: 9000, estimatedTokens: 4200, pageCount: 14, extractedText: 'has ``` in it', truncated: true }

describe('files in a message', () => {
  it('sends a video as its frames plus what is said, and tells the model which picture is which', () => {
    expect(imageRefs(video)).toEqual(['attachment:a', 'attachment:b'])
    const text = requestText({ content: 'What happens?', files: [toMessageFile(photo), toMessageFile(video)] })
    expect(text).toContain('What happens?\n\n[File: cat.png] It is picture 1.')
    expect(text).toContain('[File: clip.mp4, 0:42 long] Pictures 2 to 3 are frames of it, taken at 0:03, 0:21.')
    expect(text).toContain('What is said in it:\n```\n[0:03] hello\n```')
  })
  it('keeps a document inside its fence and says when it was shortened', () => {
    const text = requestText({ content: '', files: [toMessageFile(doc)] })
    expect(text).toBe('[File: plan.pdf, 14 pages, shortened]\n````\nhas ``` in it\n````')
  })
  it('describes each kind in one short line', () => {
    expect([video, photo, doc].map(f => describeFile(toMessageFile(f)))).toEqual(['2 frames · 0:42', '120 KB', '14 pages · ~4.2k tok'])
  })
  it('stays a plain string without pictures', () => {
    expect(toMessageContent('hi')).toBe('hi')
    expect(toMessageContent('hi', ['data:x'])).toHaveLength(2)
    expect(estimateTokens([{ content: 'x'.repeat(36), images: ['a'] }])).toBe(1010)
  })
})
