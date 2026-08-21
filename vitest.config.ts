import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only the committed suites under test/; the testbotpro work dir is ephemeral.
    include: ["test/**/*.test.ts"],
    // Redirects the global store to a temp dir so no test can write into the
    // developer's real ~/.config/ghostrail. See test/setup.ts.
    setupFiles: ["test/setup.ts"],
  },
});
