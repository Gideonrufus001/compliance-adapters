/**
 * Shared Jest base config. Each workspace's jest.config.js spreads this and
 * adds package-specific options, so common settings live in one place.
 *
 * @stellar/stellar-sdk pulls in ESM-only dependencies (@noble/*,
 * uint8array-extras) and fastify's light-my-request ships an ESM-only
 * `cookie`. Those are transpiled with babel-jest using the root
 * babel.config.js (`rootMode: 'upward'`, so it is found from any package).
 */
const ESM_PACKAGES = ['@stellar', '@noble', 'uint8array-extras', 'light-my-request', 'cookie'];

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/test/**/*.test.ts'],
  collectCoverageFrom: ['src/**/*.ts'],
  coverageReporters: ['text', 'lcov', 'json-summary'],
  transformIgnorePatterns: [`/node_modules/(?!(${ESM_PACKAGES.join('|')})/)`],
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    '^.+\\.m?jsx?$': ['babel-jest', { rootMode: 'upward' }],
  },
};
