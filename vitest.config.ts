import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only the committed suites under test/; the testbotpro work dir is ephemeral.
    include: ["test/**/*.test.ts"],
  },
});
