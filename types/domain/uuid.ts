import type { DomainId } from './ids';

/**
 * Canonical UUID shape checks. Use these instead of hand-rolled UUID regexes.
 *
 * - `isUuid`: an RFC 9562 UUID: version nibble 1-8 and an RFC variant (8, 9, a, b).
 *   The nil UUID (version 0) and the max UUID (version f) are rejected.
 *   Use it for ids the platform generates or validates as UUIDs.
 * - `isUuidLike`: any 8-4-4-4-12 hexadecimal string, with no version or variant check.
 *   Use it only where the version/variant is not meaningful for the value.
 *
 * Both are case-insensitive, accept no surrounding whitespace, and never throw.
 * Zod schemas keep their own `z.uuid()` / `.regex()` contract patterns (see docs/zod-contract-ownership.md).
 */

const UUID_LIKE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Plain booleans: `value is string` would narrow a string argument to `never` in the false branch.
export function isUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isUuidLike(value: unknown): boolean {
  return typeof value === 'string' && UUID_LIKE_PATTERN.test(value);
}

/** Narrow a validated application UUID at a route or form boundary. */
export function isDomainUuid<Id extends DomainId<string, string>>(value: unknown): value is Id {
  return isUuid(value);
}

/** Narrow a legacy hexadecimal UUID without imposing a version or variant. */
export function isDomainUuidLike<Id extends DomainId<string, string>>(value: unknown): value is Id {
  return isUuidLike(value);
}
