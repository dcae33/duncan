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
  testSequencer: '<rootDir>/jest.sequencer.cjs',
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  // Each file is only turned into JavaScript here, and no types are checked: `npm run test:types` checks
  // them once for all files. ts-jest does that one file at a time only with these options.
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      diagnostics: false,
      tsconfig: { isolatedModules: true, module: 'CommonJS', moduleResolution: 'Node10', ignoreDeprecations: '5.0', declaration: false, declarationMap: false },
    }],
  },
};
