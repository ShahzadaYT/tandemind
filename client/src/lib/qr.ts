// A QR code for one short web address: version 4 (33 x 33), error level M, up to 62 characters.
// ponytail: one size and one mask; add versions when something longer has to fit.

const SIZE = 33, DATA = 64, BLOCKS = 2, EC = 18
export const QR_MAX = 62

const EXP: number[] = [], LOG: number[] = []
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x << 1 ^ (x & 128 ? 0x11d : 0) }
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0)

function errorCodes(data: number[]): number[] {
  let gen = [1]
  for (let i = 0; i < EC; i++) gen = [...gen, 0].map((c, j) => c ^ mul(gen[j - 1] ?? 0, EXP[i]))
  const rest = [...data, ...Array<number>(EC).fill(0)]
  for (let i = 0; i < data.length; i++) { const f = rest[i]; gen.forEach((g, j) => { rest[i + j] ^= mul(g, f) }) }
  return rest.slice(data.length)
}

/** Rows of dark (true) and light squares, without the white edge a reader also needs. */
export function qrSquares(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)]
  if (bytes.length > QR_MAX) throw new Error('Too long for this QR code')
  const bits = ['0100', bytes.length.toString(2).padStart(8, '0'), ...bytes.map(b => b.toString(2).padStart(8, '0')), '0000'].join('')
  const words = bits.match(/.{8}/g)!.map(b => parseInt(b, 2))
  for (let i = 0; words.length < DATA; i++) words.push(i % 2 ? 0x11 : 0xec)
  const per = DATA / BLOCKS
  const blocks = Array.from({ length: BLOCKS }, (_, b) => words.slice(b * per, (b + 1) * per))
  const codes = blocks.map(errorCodes)
  const stream = [
    ...Array.from({ length: per }, (_, i) => blocks.map(b => b[i])),
    ...Array.from({ length: EC }, (_, i) => codes.map(c => c[i])),
  ].flat().map(w => w.toString(2).padStart(8, '0')).join('')

  const grid: (boolean | null)[][] = Array.from({ length: SIZE }, () => Array<boolean | null>(SIZE).fill(null))
  const put = (r: number, c: number, on: boolean) => { if (r >= 0 && c >= 0 && r < SIZE && c < SIZE) grid[r][c] = on }
  for (const [r0, c0] of [[0, 0], [0, SIZE - 7], [SIZE - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3))
      put(r0 + r, c0 + c, ring === 3 || ring <= 1)
    }
  }
  for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) put(26 + r, 26 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1)
  for (let i = 8; i < SIZE - 8; i++) { put(6, i, i % 2 === 0); put(i, 6, i % 2 === 0) }
  put(SIZE - 8, 8, true)
  // Level M with mask 0, with its own check bits: always this value.
  const format = '101010000010010'
  for (let i = 0; i < 15; i++) {
    const on = format[i] === '1'
    if (i < 6) put(8, i, on); else if (i === 6) put(8, 7, on); else if (i === 7) put(8, 8, on); else if (i === 8) put(7, 8, on); else put(14 - i, 8, on)
    if (i < 7) put(SIZE - 1 - i, 8, on); else put(8, SIZE - 15 + i, on)
  }
  let at = 0
  for (let right = SIZE - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5
    for (let i = 0; i < SIZE; i++) {
      const r = up ? SIZE - 1 - i : i
      for (const c of [right, right - 1]) if (grid[r][c] === null) grid[r][c] = (stream[at++] === '1') !== ((r + c) % 2 === 0)
    }
  }
  return grid as boolean[][]
}
