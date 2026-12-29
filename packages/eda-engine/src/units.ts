export const SCH_UNIT_MIL = 10

export function milToSchUnit(mil: number): number {
  if (!Number.isFinite(mil)) throw new Error(`invalid mil: ${mil}`)
  return mil / SCH_UNIT_MIL
}
