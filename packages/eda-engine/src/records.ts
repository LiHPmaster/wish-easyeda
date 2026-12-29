export interface DocRecord {
  type: string
  id?: string
  payload: Record<string, unknown> | ''
}

export function serializeRecords(records: DocRecord[]): string {
  let out = ''
  for (let i = 0; i < records.length; i++) {
    const r = records[i]
    const head: Record<string, unknown> = { type: r.type, ticket: i + 1 }
    if (r.id !== undefined) head.id = r.id
    out += `${JSON.stringify(head)}||${JSON.stringify(r.payload)}|\n`
  }
  return out
}

export function docHead(opts: { docType: string; uuid: string; client?: string }): DocRecord {
  return {
    type: 'DOCHEAD',
    payload: { docType: opts.docType, uuid: opts.uuid, client: opts.client ?? opts.uuid },
  }
}
