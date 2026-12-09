// @ts-check
const { defineConfig, devices } = require('@playwright/test');
const path = require('path');
const fs = require('fs');

const E2E_PORT = 4099;
// Match the DB path that init.js computes: path.join(__dirname, '..', '..', 'data', 'blog.db')
// __dirname of init.js is src/db/, so the DB is at <project>/data/blog.db
const DATA_DIR = path.join(__dirname, 'data');
const E2E_DB = path.join(DATA_DIR, 'blog.db');

// Clean E2E database before tests for deterministic state
function cleanE2eDb() {
  try {
    if (fs.existsSync(E2E_DB)) fs.unlinkSync(E2E_DB);
    // Also clean WAL/SHM files if present
    for (const suffix of ['-wal', '-shm']) {
      const f = E2E_DB + suffix;
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  } catch (e) {
    // Ignore cleanup errors
  }
}

cleanE2eDb();

module.exports = defineConfig({
  testDir: './test/e2e',
  timeout: 60000,
  expect: {
    timeout: 10000,
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.05,
      threshold: 0.2,
    },
  },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['list'],
  ],
  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 10000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `PORT=${E2E_PORT} DATA_DIR=${path.join(__dirname, 'data')} node src/server.js`,
    port: E2E_PORT,
    reuseExistingServer: !process.env.CI,
    timeout: 15000,
    env: {
      NODE_ENV: 'e2e',
      DATA_DIR: path.join(__dirname, 'data'),
      PORT: String(E2E_PORT),
    },
  },
  snapshotPathTemplate: '{testDir}/screenshots/{testFilePath}/{arg}{ext}',
});
