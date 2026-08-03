import { describe, it } from "vitest";
import { ContainerBackend } from "../../src/backend/container.js";
import { backendConformance } from "./conformance.js";

// The container backend needs a reachable Docker daemon. Probe once; if it is
// unavailable, register a visible skip rather than silently passing.
const dockerAvailable = await ContainerBackend.isAvailable();

if (dockerAvailable) {
  backendConformance("container", () => new ContainerBackend(), "alpine:3", 120_000);
} else {
  describe("container backend conformance", () => {
    it.skip("skipped: Docker is not available in this environment", () => {});
  });
}
