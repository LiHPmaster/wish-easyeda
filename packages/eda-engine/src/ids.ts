import { createHash } from 'node:crypto'

export function createIdGen(seed = 'wish-easyeda'): () => string {
  let n = 0
  return () => createHash('sha256').update(`${seed}:${n++}`).digest('hex').slice(0, 16)
}

export function isValidDocId(id: string): boolean {
  return /^[0-9a-f]{16}$/.test(id)
}
