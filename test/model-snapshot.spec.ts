import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  loadModelsSnapshot,
  MODEL_SNAPSHOT_TTL_MS,
  modelSnapshotAccountFingerprint,
  persistModelsSnapshot,
} from '../src/model-snapshot.ts'
import type { CodeArtsModelInfo } from '../src/catalog.ts'

let dir = ''
const scope = ['account-a']

const model = (id: string, patch: Partial<CodeArtsModelInfo> = {}): CodeArtsModelInfo => ({
  id,
  name: id,
  contextWindow: 128_000,
  maxTokens: 8_000,
  supportsImages: true,
  ...patch,
})

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codearts-models-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('model snapshot', () => {
  it('persists owner-only, account-scoped JSON and loads it back', () => {
    const file = join(dir, '.codearts-models.json')
    const models = [
      model('GLM-5.2', { benefit: true, ratio: '0.18x', upstream: { model_desc: '旗舰' } }),
      model('Qwen3-VL-235B', { contextWindow: 0, maxTokens: 0 }),
    ]
    expect(persistModelsSnapshot(models, scope, file)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      accountFingerprint: modelSnapshotAccountFingerprint(scope),
      models,
    })

    const snapshot = loadModelsSnapshot(scope, file)
    expect(snapshot?.models).toEqual(models)
    expect(snapshot?.savedAt).toBeGreaterThan(0)
  })

  it('does not load a snapshot written for another account set', () => {
    const file = join(dir, '.codearts-models.json')
    expect(persistModelsSnapshot([model('GLM-5.2')], ['account-a', 'account-b'], file)).toBe(true)

    expect(loadModelsSnapshot(['account-a'], file)).toBeNull()
    expect(loadModelsSnapshot(['account-a', 'account-b'], file)?.models).toHaveLength(1)
    // 账号顺序不影响作用域。
    expect(loadModelsSnapshot(['account-b', 'account-a'], file)?.models).toHaveLength(1)
  })

  it('expires after 24 hours', () => {
    const file = join(dir, '.codearts-models.json')
    const savedAt = 1_800_000_000_000
    expect(persistModelsSnapshot([model('GLM-5.2')], scope, file, savedAt)).toBe(true)
    expect(loadModelsSnapshot(scope, file, savedAt + MODEL_SNAPSHOT_TTL_MS)?.models).toHaveLength(1)
    expect(loadModelsSnapshot(scope, file, savedAt + MODEL_SNAPSHOT_TTL_MS + 1)).toBeNull()
    expect(loadModelsSnapshot(scope, file, savedAt - 1)).toBeNull()
  })

  it('refuses to write an empty catalogue or an empty account scope', () => {
    const file = join(dir, '.codearts-models.json')
    expect(persistModelsSnapshot([], scope, file)).toBe(false)
    expect(persistModelsSnapshot([model('GLM-5.2')], [], file)).toBe(false)
    expect(loadModelsSnapshot(scope, file)).toBeNull()
    expect(loadModelsSnapshot([], file)).toBeNull()
  })

  it('treats a malformed or empty snapshot as absent', () => {
    const file = join(dir, '.codearts-models.json')
    writeFileSync(file, '{not json')
    expect(loadModelsSnapshot(scope, file)).toBeNull()
    writeFileSync(file, JSON.stringify({ version: 1, accountFingerprint: modelSnapshotAccountFingerprint(scope), savedAt: 1, models: [{ name: 'no id' }] }))
    expect(loadModelsSnapshot(scope, file)).toBeNull()
  })

  it('fills the required fields on records written by older versions', () => {
    const file = join(dir, '.codearts-models.json')
    const now = 1_800_000_000_000
    writeFileSync(file, JSON.stringify({
      version: 1,
      accountFingerprint: modelSnapshotAccountFingerprint(scope),
      savedAt: now,
      models: [{ id: 'legacy' }],
    }))
    chmodSync(file, 0o600)
    expect(loadModelsSnapshot(scope, file, now)?.models[0]).toMatchObject({
      id: 'legacy',
      name: 'legacy',
      contextWindow: 0,
      maxTokens: 0,
      supportsImages: false,
    })
  })
})
