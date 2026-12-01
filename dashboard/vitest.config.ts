import { defineConfig } from "vitest/config";

// Each test file starts the Worker in workerd, which takes a few seconds.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], hookTimeout: 60_000, testTimeout: 30_000 } });
