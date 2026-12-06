module.exports = {
  // Core-command tests perform a real metrics capture on completion: the first capture in a test
  // file transforms the eval and graph subtrees, which is marginal against the 5s default under
  // parallel load and was the proven cause of one-run flakes. The ceiling reflects what a
  // completion really does.
  testTimeout: 15000,
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      diagnostics: { ignoreCodes: [151002] },
    }],
  },
};
