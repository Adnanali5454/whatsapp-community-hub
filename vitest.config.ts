import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], fileParallelism: false, testTimeout: 30000, hookTimeout: 60000, env: {
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/commhub_test",
  MASTER_KEY: "test-master-key-0123456789abcdef0123456789abcdef",
} } });
