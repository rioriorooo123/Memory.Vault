const { defineConfig } = require("@playwright/test");
const dataDir = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "mv-sync-"));
module.exports = defineConfig({
  testMatch: "browser-test.cjs",
  timeout: 60000,
  use: { headless: true },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: [
    {
      command: "python3 -m http.server 8000 --bind 127.0.0.1",
      url: "http://127.0.0.1:8000",
      reuseExistingServer: false,
    },
    {
      command: "node server/index.js",
      url: "http://127.0.0.1:8787/health",
      reuseExistingServer: false,
      env: { HOST: "127.0.0.1", PORT: "8787", DATA_DIR: dataDir },
    },
  ],
});
