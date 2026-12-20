/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * @deprecated Import token/JWT helpers from `./jwt` instead. This module is kept
 * as a compatibility alias and will be removed in a future release.
 */
export {
  type TokenClaims,
  type IntrospectionResult,
  type TokenRevocationStore,
  issueToken,
  verifyToken,
  createMemoryRevocationStore,
  introspectToken,
  isAuthorizedIntrospectionCaller,
  REVOKED_PREFIX,
} from './jwt';

/** @deprecated Use TokenRevocationStore. */
export type { TokenRevocationStore as RevocationStore } from './jwt';
