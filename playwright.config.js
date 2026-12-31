import { defineConfig, devices } from "@playwright/test";
import { FAKE_PORT, FAKE_SETTINGS, FAKE_OLLAMA_URL } from "./tests/fixtures/fake-ollama.js";

const port = Number(process.env.TEST_PORT ?? 4174);
const baseURL = `http://localhost:${port}`;

// Every test starts with the app pointed at the fake Ollama, never the real one.
const storageState = {
  cookies: [],
  origins: [
    { origin: baseURL, localStorage: [{ name: "study-partner:settings", value: JSON.stringify(FAKE_SETTINGS) }] },
  ],
};

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    storageState,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "light", use: { colorScheme: "light" } },
    { name: "dark", use: { colorScheme: "dark" } },
  ],
  webServer: [
    {
      command: "node tests/static-server.js",
      env: { PORT: String(port) },
      url: baseURL,
      reuseExistingServer: false,
    },
    {
      command: "node tests/fixtures/fake-ollama.js",
      env: { FAKE_OLLAMA_PORT: String(FAKE_PORT) },
      url: `${FAKE_OLLAMA_URL}/api/version`,
      reuseExistingServer: false,
    },
  ],
});
