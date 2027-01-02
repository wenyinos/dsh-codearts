/**
 * Persisted model-catalogue snapshot.
 *
 * Discovery is account-scoped and runs on every start, so the live answer always
 * wins. The snapshot only bridges the gap before/without a successful refresh:
 * a cold start with stored credentials but a flaky gateway can still show the
 * last known list instead of an empty picker. Ported from opencode-codearts,
 * where the same file backs the next process start.
 *
 * The snapshot is bound to the current account set (and, for manual token / AK/SK
 * accounts, to the credential generation), expires after 24 hours, and never
 * stores any credential material — only model metadata.
 *
 * @module dsh-codearts/model-snapshot
 */

import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CodeArtsModelInfo } from './catalog.ts'

/** 冷启动快照的有效期：24 小时。 */
export const MODEL_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000

const SNAPSHOT_VERSION = 1

export function codeartsModelsPath(home?: string): string {
  const base = home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(base, '.codearts-models.json')
}

function normalizedAccountIds(accountIds: readonly string[]): readonly string[] {
  return [...new Set(accountIds.map(id => id.trim()).filter(id => id !== ''))].sort()
}

/** 账号集合顺序不影响指纹；指纹不可逆，快照里不出现账号 ID 原文。 */
export function modelSnapshotAccountFingerprint(accountIds: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(normalizedAccountIds(accountIds))).digest('hex')
}

interface SnapshotFile {
  version?: unknown
  savedAt?: unknown
  accountFingerprint?: unknown
  models?: unknown
}

export interface ModelsSnapshot {
  savedAt: number
  models: readonly CodeArtsModelInfo[]
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asModel(value: unknown): CodeArtsModelInfo | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (id === '') return null
  return {
    ...record,
    id,
    name: typeof record.name === 'string' && record.name !== '' ? record.name : id,
    contextWindow: finiteNumber(record.contextWindow),
    maxTokens: finiteNumber(record.maxTokens),
    supportsImages: record.supportsImages === true,
  } as CodeArtsModelInfo
}

/**
 * 读取与当前账号集合匹配且未过期的快照。缺文件、损坏、换号、登出和过期都视为没有。
 */
export function loadModelsSnapshot(
  accountIds: readonly string[],
  file: string = codeartsModelsPath(),
  now: number = Date.now(),
): ModelsSnapshot | null {
  const ids = normalizedAccountIds(accountIds)
  if (ids.length === 0) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as SnapshotFile
    if (parsed.version !== SNAPSHOT_VERSION) return null
    if (parsed.accountFingerprint !== modelSnapshotAccountFingerprint(ids)) return null
    if (typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt)) return null
    const age = now - parsed.savedAt
    if (age < 0 || age > MODEL_SNAPSHOT_TTL_MS) return null
    const list = Array.isArray(parsed.models) ? parsed.models : []
    const models = list.map(asModel).filter((model): model is CodeArtsModelInfo => model !== null)
    if (models.length === 0) return null
    return { savedAt: parsed.savedAt, models }
  } catch {
    return null
  }
}

/** 写入与账号集合绑定的 0600 快照；失败时保留旧文件，不用非原子直写兜底。 */
export function persistModelsSnapshot(
  models: readonly CodeArtsModelInfo[],
  accountIds: readonly string[],
  file: string = codeartsModelsPath(),
  now: number = Date.now(),
): boolean {
  const ids = normalizedAccountIds(accountIds)
  if (ids.length === 0 || models.length === 0) return false
  const body = JSON.stringify({
    version: SNAPSHOT_VERSION,
    savedAt: now,
    accountFingerprint: modelSnapshotAccountFingerprint(ids),
    models,
  }, null, 2)
  const tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 10)}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, body, { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, file)
    return true
  } catch {
    try { unlinkSync(tmp) } catch { /* 临时文件可能尚未创建。 */ }
    return false
  }
}
