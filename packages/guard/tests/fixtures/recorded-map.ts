import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WRITTEN_RECORD_FILE, writtenRecordValue } from '@veilio-inc/engine'

const sha = (t: string) => createHash('sha256').update(t).digest('hex')

/** The project's map as `guard install` leaves it: written, and entered in
 *  the record of maps Veilio wrote (spec 085), so its names restore without
 *  first being shown in this session. */
export function writeRecordedMap(root: string, home: string, map: Record<string, string>): void {
  const mapText = JSON.stringify({ version: 1, map })
  mkdirSync(join(root, '.veilio'), { recursive: true })
  writeFileSync(join(root, '.veilio', 'map.json'), mapText)
  mkdirSync(join(home, '.veilio'), { recursive: true })
  writeFileSync(
    join(home, '.veilio', WRITTEN_RECORD_FILE),
    JSON.stringify({ [root]: writtenRecordValue(sha(mapText), sha('')) })
  )
}
