module.exports = {
  testEnvironment: 'node',
  // Exclude integration tests from default test run
  // Use `npm run test:integration` to run integration tests
  testPathIgnorePatterns: ['/node_modules/', '/integration/'],
  verbose: true,
  // TypeScript support via ts-jest
  preset: 'ts-jest',
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: 'tsconfig.json',
      },
    ],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  // Module name mapper for path aliases
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
};
