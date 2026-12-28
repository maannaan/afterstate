import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { vitest: fileURLToPath(new URL("./node_modules/vitest", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "../../tests/fault-injection/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 20000,
  },
});
