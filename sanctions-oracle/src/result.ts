/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * Typed `Result` helpers (issue #1033). The core union and constructors live
 * in `@compliance-adapters/shared`; sanctions-oracle re-exports them as the
 * pilot package and adds a few combinators.
 */
import { ok, err, isOk, isErr, type Result } from '@compliance-adapters/shared';

export { ok, err, isOk, isErr, type Result };

/** Success variant of {@link Result}. */
export type Ok<T> = { readonly ok: true; readonly value: T };
/** Failure variant of {@link Result}. */
export type Err<E> = { readonly ok: false; readonly error: E };

/** Returns the success value, or throws the error (wrapped if not an `Error`). */
export function unwrap<T, E>(result: Result<T, E>): T {
  if (result.ok) return result.value;
  const { error } = result;
  throw error instanceof Error ? error : new Error(String(error));
}

/** Returns the success value, or `fallback` on failure. */
export function unwrapOr<T, E>(result: Result<T, E>, fallback: T): T {
  return result.ok ? result.value : fallback;
}

/** Maps the success value, passing failures through unchanged. */
export function mapResult<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  return result.ok ? ok(fn(result.value)) : result;
}

/** Maps the error, passing successes through unchanged. */
export function mapErr<T, E, F>(result: Result<T, E>, fn: (error: E) => F): Result<T, F> {
  return result.ok ? result : err(fn(result.error));
}
