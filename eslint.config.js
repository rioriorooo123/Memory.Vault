const browserGlobals = {
  console: "readonly",
  crypto: "readonly",
  TextEncoder: "readonly",
  TextDecoder: "readonly",
  CompressionStream: "readonly",
  DecompressionStream: "readonly",
  ReadableStream: "readonly",
  Blob: "readonly",
  FileReader: "readonly",
  indexedDB: "readonly",
  localStorage: "readonly",
  sessionStorage: "readonly",
  document: "readonly",
  window: "readonly",
  navigator: "readonly",
  location: "readonly",
  confirm: "readonly",
  setTimeout: "readonly",
  setInterval: "readonly",
  btoa: "readonly",
  atob: "readonly",
  URL: "readonly",
  fetch: "readonly",
  Event: "readonly",
  Portable: "readonly",
  Vault: "readonly",
  Imports: "readonly",
  Sync: "readonly",
  module: "readonly",
  require: "readonly",
  globalThis: "readonly",
};

module.exports = [
  {
    ignores: ["node_modules/**", "test-results/**", "playwright-report/**", "server/data/**"],
  },
  {
    files: ["app.js", "vault.js", "portable.js", "imports.js", "sync.js", "csp.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "script", globals: browserGlobals },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrors: "none", varsIgnorePattern: "^(lockTimer|clearAccountSecrets|base)$" },
      ],
    },
  },
  {
    files: ["sw.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: { self: "readonly", caches: "readonly", fetch: "readonly", URL: "readonly" },
    },
    rules: { "no-undef": "error" },
  },
  {
    files: ["**/*.cjs", "test.js", "benchmark.cjs", "server/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...browserGlobals,
        process: "readonly",
        Buffer: "readonly",
        __dirname: "readonly",
        global: "readonly",
        structuredClone: "readonly",
        performance: "readonly",
        require: "readonly",
        module: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrors: "none", varsIgnorePattern: "^(TOKEN_RE|dummyHash|base)$" },
      ],
    },
  },
];
