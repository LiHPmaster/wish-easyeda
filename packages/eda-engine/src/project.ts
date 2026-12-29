import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createIdGen } from './ids.ts'
import { serializeRecords, type DocRecord } from './records.ts'

export type RecordsInput = string | DocRecord[]

export interface ProjectInput {
  name: string
  boardUuid: string
  boardTitle?: string
  schematicUuid: string
  sheetUuid: string
  schematicName: string
  sheetName: string
  sheetTitle: string
  schRecords: RecordsInput
  pcbUuid: string
  pcbTitle: string
  pcbRecords: RecordsInput
  ownerUuid?: string
  createdAt?: string
  updatedAt?: string
  schUpdateTime?: number
  pcbUpdateTime?: number
  ecfgUpdateTime?: number
  schClient?: string
  pcbClient?: string
  evarUuid?: string
}

export interface ProjectIndex {
  name: string
  owner_uuid: string
  creator_uuid: string
  created_at: string
  updated_at: string
  modifier_uuid: string
  content: string
  archive: boolean
  cbb_project: number
  thumb: string
  ticket: number
  g_ticket: number
  boards: unknown[]
  block_symbol_attrs_groups: Record<string, unknown>
  default_sheet: string
  branch_uuid: string
  pcb_count: number
  format: 'folder'
  profile: {
    boards: Record<string, unknown>
    schematics: Record<string, unknown>
    sheets: Record<string, unknown>
    pcbs: Record<string, unknown>
    panels: Record<string, unknown>
    blockSymbols: Record<string, unknown>
    owner: { uuid: string }
    simSchematics: Record<string, unknown>
    simulations: Record<string, unknown>
  }
  config: { defaultSheet: string; settings: Record<string, unknown> }
}

const DEFAULT_OWNER = '70fdbe422b754f5088c0a554a06ba72b'
const DEFAULT_TIME = 1798515853190
const DEFAULT_CLIENT = 'ecab056ca49c02e8'
const DEFAULT_EVAR_CLIENT = 'ecab056ca49c02e8'

function formatDateTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function asText(records: RecordsInput): string {
  return typeof records === 'string' ? records : serializeRecords(records)
}

export function generateEprj3(input: ProjectInput): ProjectIndex {
  const owner = input.ownerUuid ?? DEFAULT_OWNER
  const schTime = input.schUpdateTime ?? DEFAULT_TIME
  const pcbTime = input.pcbUpdateTime ?? DEFAULT_TIME
  const createdAt = input.createdAt ?? formatDateTime(schTime)
  const updatedAt = input.updatedAt ?? createdAt
  return {
    name: input.name,
    owner_uuid: owner,
    creator_uuid: owner,
    created_at: createdAt,
    updated_at: updatedAt,
    modifier_uuid: owner,
    content: '',
    archive: false,
    cbb_project: 0,
    thumb: '',
    ticket: 1,
    g_ticket: 1,
    boards: [],
    block_symbol_attrs_groups: {},
    default_sheet: '',
    branch_uuid: '',
    pcb_count: 0,
    format: 'folder',
    profile: {
      boards: {
        [input.boardUuid]: {
          uuid: input.boardUuid,
          title: input.boardTitle ?? 'Board1',
          zIndex: 1,
        },
      },
      schematics: {
        [input.schematicUuid]: {
          uuid: input.schematicUuid,
          name: input.schematicName,
          board: input.boardUuid,
          source: '',
          version: String(schTime),
          updateTime: schTime,
        },
      },
      sheets: {
        [input.sheetUuid]: {
          uuid: input.sheetUuid,
          title: input.sheetTitle,
          schematic_uuid: input.schematicUuid,
          zIndex: 1,
          source: '',
          version: String(schTime),
          updateTime: schTime,
        },
      },
      pcbs: {
        [input.pcbUuid]: {
          uuid: input.pcbUuid,
          title: input.pcbTitle,
          board: input.boardUuid,
          parent_uuid: '',
          source: '',
          version: String(pcbTime),
          updateTime: pcbTime,
        },
      },
      panels: {},
      blockSymbols: {},
      owner: { uuid: owner },
      simSchematics: {},
      simulations: {},
    },
    config: {
      defaultSheet: '',
      settings: {},
    },
  }
}

export function generateEcfg(input: ProjectInput): string {
  const time = input.ecfgUpdateTime ?? input.schUpdateTime ?? DEFAULT_TIME
  const client = input.schClient ?? DEFAULT_CLIENT
  const head = {
    docType: 'SCH',
    client,
    uuid: input.schematicUuid,
    updateTime: time,
    version: String(time),
    editVersion: '2.3.0',
    user: {},
  }
  const meta = {
    title: input.schematicName,
    source: '',
    board: input.boardUuid,
    zIndex: null,
  }
  return (
    `{"type":"DOCHEAD"}||${JSON.stringify(head)}|\n` +
    `{"type":"META","ticket":1,"id":"META"}||${JSON.stringify(meta)}|\n`
  )
}

export function generateEvar(input: ProjectInput): string {
  const time = input.ecfgUpdateTime ?? input.schUpdateTime ?? DEFAULT_TIME
  const uuid = input.evarUuid ?? createIdGen(`variant:${input.schematicUuid}`)()
  const head = {
    docType: 'VARIANT',
    client: DEFAULT_EVAR_CLIENT,
    uuid,
    updateTime: time,
    version: String(time),
    editVersion: '2.3.0',
    user: {},
  }
  const meta = {
    title: 'Variant1',
    schematicId: input.schematicUuid,
    description: '',
  }
  return (
    `{"type":"DOCHEAD"}||${JSON.stringify(head)}|\n` +
    `{"type":"META","ticket":1,"id":"META"}||${JSON.stringify(meta)}|\n` +
    `{"type":"META_Z_INDEX","ticket":2,"id":"META_Z_INDEX"}||{"zIndex":1}|\n`
  )
}

export interface WrittenProject {
  eprj3Path: string
  ecfgPath: string
  sheetPath: string
  evarPath: string
  pcbPath: string
}

export function writeProject(dir: string, input: ProjectInput): WrittenProject {
  const schDir = join(dir, 'sch', input.schematicName)
  const pcbDir = join(dir, 'pcb')
  mkdirSync(schDir, { recursive: true })
  mkdirSync(pcbDir, { recursive: true })

  const eprj3Path = join(dir, `${input.name}.eprj3`)
  const ecfgPath = join(schDir, `${input.schematicName}.ecfg`)
  const evarPath = join(schDir, `${input.schematicName}.evar`)
  const sheetPath = join(schDir, `${input.sheetName}.esch2`)
  const pcbPath = join(pcbDir, `${input.pcbTitle}.epcb2`)

  writeFileSync(eprj3Path, JSON.stringify(generateEprj3(input), null, 2))
  writeFileSync(ecfgPath, generateEcfg(input))
  writeFileSync(evarPath, generateEvar(input))
  writeFileSync(sheetPath, asText(input.schRecords))
  writeFileSync(pcbPath, asText(input.pcbRecords))

  return { eprj3Path, ecfgPath, sheetPath, evarPath, pcbPath }
}
