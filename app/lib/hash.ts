// 署名の対象と記録の名前に使うハッシュ。同じ中身なら、キーの順番によらず同じハッシュになる。
import { createHash } from 'node:crypto';

/** キーを辞書順に並べた JSON。undefined の値は落とす。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 中身のハッシュ。記録の名前と、署名の対象に使う。 */
export function contentHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
