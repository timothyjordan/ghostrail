import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BACKEND_KINDS, SOURCE_KINDS } from "../../src/config/schema.js";
import {
  AGENT_KINDS,
  ALLOWED_CHECK_IDS,
  ALLOWED_COMMANDS,
  DURATION_BUCKETS,
  EXIT_CODE_BUCKETS,
  OS_ARCHS,
  OS_PLATFORMS,
  RESPOND_OUTCOMES,
  RESPOND_TRIGGERS,
  RUN_OUTCOMES,
  TELEMETRY_EVENT_NAMES,
  TRIAGE_OUTCOMES,
  type TelemetryBaseProperties,
  type TelemetryEvent,
  bucketDurationMs,
  bucketExitCode,
  collectBaseProperties,
  sanitizeEvent,
} from "../../src/telemetry/schema.js";

const SAMPLE_BASE: TelemetryBaseProperties = {
  cli_version: "0.24.0",
  os_platform: "linux",
  os_arch: "x64",
  node_major: 22,
  is_tty: true,
};

const DISTINCT_ID = "11111111-2222-4333-8444-555555555555";
const API_KEY = "phc_test_key";
const NOW_ISO = "2026-04-20T12:00:00.000Z";

const BASE_KEYS = new Set(["$ip", "cli_version", "os_platform", "os_arch", "node_major", "is_tty"]);

const EVENT_ALLOWED_KEYS: Record<(typeof TELEMETRY_EVENT_NAMES)[number], ReadonlySet<string>> = {
  cli_command_completed: new Set(["command", "exit_code_bucket", "duration_ms_bucket"]),
  factory_init_completed: new Set([
    "agent_kind",
    "backend_kind",
    "source_kind",
    "has_reporig",
    "has_ci",
    "has_pr_review",
    "interactive",
  ]),
  factory_doctor_completed: new Set([
    "agent_kind",
    "backend_kind",
    "source_kind",
    "quick",
    "pass_count",
    "warn_count",
    "fail_count",
    "failed_check_ids",
  ]),
  factory_run_completed: new Set([
    "agent_kind",
    "backend_kind",
    "source_kind",
    "outcome",
    "duration_ms_bucket",
  ]),
  factory_respond_completed: new Set(["agent_kind", "trigger", "outcome"]),
  factory_triage_completed: new Set(["agent_kind", "outcome"]),
};

describe("bucketing helpers", () => {
  it("buckets durations into coarse ranges", () => {
    expect(bucketDurationMs(-5)).toBe("<1s");
    expect(bucketDurationMs(Number.NaN)).toBe("<1s");
    expect(bucketDurationMs(0)).toBe("<1s");
    expect(bucketDurationMs(999)).toBe("<1s");
    expect(bucketDurationMs(1000)).toBe("1-10s");
    expect(bucketDurationMs(9999)).toBe("1-10s");
    expect(bucketDurationMs(10_000)).toBe("10-60s");
    expect(bucketDurationMs(59_999)).toBe("10-60s");
    expect(bucketDurationMs(60_000)).toBe(">60s");
    expect(bucketDurationMs(600_000)).toBe(">60s");
  });

  it("buckets exit codes into 0, 1, and other", () => {
    expect(bucketExitCode(0)).toBe("0");
    expect(bucketExitCode(1)).toBe("1");
    expect(bucketExitCode(2)).toBe("other");
    expect(bucketExitCode(130)).toBe("other");
    expect(bucketExitCode(-1)).toBe("other");
  });

  it("collects allowlisted base properties", () => {
    expect(
      collectBaseProperties("0.24.0", true, {
        platform: "darwin",
        arch: "arm64",
        nodeVersion: "22.14.0",
      }),
    ).toEqual({
      cli_version: "0.24.0",
      os_platform: "darwin",
      os_arch: "arm64",
      node_major: 22,
      is_tty: true,
    });

    expect(
      collectBaseProperties("not-a-semver/secret", false, {
        platform: "freebsd",
        arch: "riscv64",
        nodeVersion: "bad",
      }),
    ).toEqual({
      cli_version: "unknown",
      os_platform: "other",
      os_arch: "other",
      node_major: 0,
      is_tty: false,
    });
  });
});

describe("sanitizeEvent", () => {
  it("builds a clean PostHog payload with $ip: null", () => {
    const payload = sanitizeEvent(
      {
        event: "factory_doctor_completed",
        properties: {
          agent_kind: "claude-code",
          backend_kind: "local-worktree",
          source_kind: "linear",
          quick: true,
          pass_count: 8,
          warn_count: 1,
          fail_count: 2,
          failed_check_ids: ["config", "probe:linear-auth"],
        },
      },
      SAMPLE_BASE,
      DISTINCT_ID,
      API_KEY,
      NOW_ISO,
    );

    expect(payload).toEqual({
      api_key: API_KEY,
      event: "factory_doctor_completed",
      distinct_id: DISTINCT_ID,
      timestamp: NOW_ISO,
      properties: {
        $ip: null,
        cli_version: "0.24.0",
        os_platform: "linux",
        os_arch: "x64",
        node_major: 22,
        is_tty: true,
        agent_kind: "claude-code",
        backend_kind: "local-worktree",
        source_kind: "linear",
        quick: true,
        pass_count: 8,
        warn_count: 1,
        fail_count: 2,
        failed_check_ids: ["config", "probe:linear-auth"],
      },
    });
  });

  it("rejects unknown event names", () => {
    expect(() =>
      sanitizeEvent(
        { event: "custom_secret_event", properties: {} } as unknown as TelemetryEvent,
        SAMPLE_BASE,
        DISTINCT_ID,
        API_KEY,
        NOW_ISO,
      ),
    ).toThrow(RangeError);
  });

  it("strips unknown keys, PII, repo URLs, file paths, prompts, and overrides $ip to null (property)", () => {
    const piiSampleArb = fc.oneof(
      fc.constant("https://github.com/acme-corp/secret-monorepo.git"),
      fc.constant("/Users/alice/work/secret-project/src/auth.ts"),
      fc.constant("alice@acme-corp.example"),
      fc.constant("Fix the OAuth token leak in billing.ts"),
      fc.constant("192.0.2.42"),
      fc.string({ minLength: 12, maxLength: 64 }).map((s) => `SENSITIVE_${s}`),
    );

    const extraPropsArb = fc.dictionary(
      fc.oneof(
        fc.constant("repo"),
        fc.constant("repo_url"),
        fc.constant("cwd"),
        fc.constant("email"),
        fc.constant("prompt"),
        fc.constant("code"),
        fc.constant("error"),
        fc.constant("stack"),
        fc.constant("hostname"),
        fc.constant("$ip"),
        fc.string({ minLength: 1, maxLength: 24 }),
      ),
      piiSampleArb,
      { minKeys: 1, maxKeys: 8 },
    );

    fc.assert(
      fc.property(
        fc.constantFrom(...TELEMETRY_EVENT_NAMES),
        extraPropsArb,
        piiSampleArb,
        fc.array(fc.oneof(fc.constantFrom(...ALLOWED_CHECK_IDS), piiSampleArb), { maxLength: 10 }),
        (eventName, extraProps, poisonedValue, rawCheckIds) => {
          const poisonedEvent = {
            event: eventName,
            properties: {
              ...extraProps,
              command: poisonedValue,
              exit_code_bucket: poisonedValue,
              duration_ms_bucket: poisonedValue,
              agent_kind: poisonedValue,
              backend_kind: poisonedValue,
              source_kind: poisonedValue,
              outcome: poisonedValue,
              trigger: poisonedValue,
              failed_check_ids: rawCheckIds,
              pass_count: -10,
              warn_count: Number.NaN,
              fail_count: 3.9,
              has_reporig: true,
              has_ci: false,
              has_pr_review: true,
              interactive: false,
              quick: true,
            },
          } as unknown as TelemetryEvent;

          const poisonedBase = {
            ...SAMPLE_BASE,
            $ip: "203.0.113.9",
            cli_version: poisonedValue,
            os_platform: poisonedValue,
            os_arch: poisonedValue,
            node_major: -42,
            repo_path: poisonedValue,
          } as unknown as TelemetryBaseProperties;

          const payload = sanitizeEvent(poisonedEvent, poisonedBase, DISTINCT_ID, API_KEY, NOW_ISO);

          // Exact allowlisted keys only
          const expectedKeys = new Set([...BASE_KEYS, ...EVENT_ALLOWED_KEYS[eventName]]);
          expect(new Set(Object.keys(payload.properties))).toEqual(expectedKeys);

          // IP is unconditionally nulled
          expect(payload.properties.$ip).toBeNull();

          // No poisoned string or PII can appear anywhere in serialized properties
          const serializedProps = JSON.stringify(payload.properties);
          expect(serializedProps).not.toContain(poisonedValue);
          for (const v of Object.values(extraProps)) {
            expect(serializedProps).not.toContain(v);
          }

          // Enum fields are strictly bounded to their allowlists
          expect(OS_PLATFORMS).toContain(payload.properties.os_platform);
          expect(OS_ARCHS).toContain(payload.properties.os_arch);
          expect(payload.properties.cli_version).toBe("unknown");
          expect(payload.properties.node_major).toBe(0);

          if (eventName === "cli_command_completed") {
            expect(ALLOWED_COMMANDS).toContain(payload.properties.command);
            expect(EXIT_CODE_BUCKETS).toContain(payload.properties.exit_code_bucket);
            expect(DURATION_BUCKETS).toContain(payload.properties.duration_ms_bucket);
          }
          if ("agent_kind" in payload.properties) {
            expect([...AGENT_KINDS, "other"]).toContain(payload.properties.agent_kind);
          }
          if ("backend_kind" in payload.properties) {
            expect([...BACKEND_KINDS, "other"]).toContain(payload.properties.backend_kind);
          }
          if ("source_kind" in payload.properties) {
            expect([...SOURCE_KINDS, "other"]).toContain(payload.properties.source_kind);
          }
          if (eventName === "factory_doctor_completed") {
            const ids = payload.properties.failed_check_ids as string[];
            for (const id of ids) {
              expect(ALLOWED_CHECK_IDS).toContain(id);
            }
          }
          if (eventName === "factory_run_completed") {
            expect(RUN_OUTCOMES).toContain(payload.properties.outcome);
          }
          if (eventName === "factory_respond_completed") {
            expect(RESPOND_TRIGGERS).toContain(payload.properties.trigger);
            expect(RESPOND_OUTCOMES).toContain(payload.properties.outcome);
          }
          if (eventName === "factory_triage_completed") {
            expect(TRIAGE_OUTCOMES).toContain(payload.properties.outcome);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
