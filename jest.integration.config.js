module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/integration/**/*.test.js'],
  testTimeout: 60000, // Integration tests may take longer
  setupFiles: ['./src/integration/env-setup.js'], // Runs before test files load (for env vars)
  setupFilesAfterEnv: ['./src/integration/setup.js'], // Runs after test files load
  verbose: true,
  forceExit: true,
  detectOpenHandles: true,
};
