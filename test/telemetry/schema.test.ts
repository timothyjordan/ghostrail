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
  formatFailedCheckIds,
  sanitizeEvent,
} from "../../src/telemetry/schema.js";

const SAMPLE_BASE: TelemetryBaseProperties = {
  cli_version: "0.24.0",
  os_platform: "linux",
  os_arch: "x64",
  node_major: 22,
  is_tty: true,
};

const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const SESSION_ID = "0123456789abcdef";

const BASE_KEYS = new Set([
  "app_name",
  "cli_version",
  "os_platform",
  "os_arch",
  "node_major",
  "is_tty",
  "session_id",
  "engagement_time_msec",
]);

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

describe("bucketing and formatting helpers", () => {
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

  it("formats failed_check_ids deterministically within GA4 100-char limit without slicing IDs", () => {
    expect(formatFailedCheckIds(undefined)).toBe("none");
    expect(formatFailedCheckIds([])).toBe("none");
    expect(formatFailedCheckIds(["not-a-check", "/etc/passwd"])).toBe("none");
    expect(formatFailedCheckIds(["probe:linear-auth", "config", "config", "bad"])).toBe(
      "config,probe:linear-auth",
    );

    const allFormatted = formatFailedCheckIds([...ALLOWED_CHECK_IDS]);
    expect(allFormatted.length).toBeLessThanOrEqual(100);
    expect(allFormatted).not.toBe("none");
    const tokens = allFormatted.split(",");
    expect(tokens.length).toBeGreaterThan(1);
    for (const token of tokens) {
      expect(ALLOWED_CHECK_IDS).toContain(token);
    }
    expect(tokens).toEqual([...tokens].sort());
  });
});

describe("sanitizeEvent", () => {
  it("builds a clean GA4 Measurement Protocol payload with stringified booleans and session metadata", () => {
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
          failed_check_ids: ["probe:linear-auth", "config"],
        },
      },
      SAMPLE_BASE,
      CLIENT_ID,
      SESSION_ID,
    );

    expect(payload).toEqual({
      client_id: CLIENT_ID,
      events: [
        {
          name: "factory_doctor_completed",
          params: {
            app_name: "cli",
            cli_version: "0.24.0",
            os_platform: "linux",
            os_arch: "x64",
            node_major: 22,
            is_tty: "true",
            session_id: SESSION_ID,
            engagement_time_msec: 1,
            agent_kind: "claude-code",
            backend_kind: "local-worktree",
            source_kind: "linear",
            quick: "true",
            pass_count: 8,
            warn_count: 1,
            fail_count: 2,
            failed_check_ids: "config,probe:linear-auth",
          },
        },
      ],
    });
  });

  it("serializes init booleans as 'true' and 'false' strings", () => {
    const payload = sanitizeEvent(
      {
        event: "factory_init_completed",
        properties: {
          agent_kind: "claude-code",
          backend_kind: "local-worktree",
          source_kind: "github-issues",
          has_reporig: true,
          has_ci: false,
          has_pr_review: true,
          interactive: false,
        },
      },
      { ...SAMPLE_BASE, is_tty: false },
      CLIENT_ID,
      SESSION_ID,
    );

    const params = payload.events[0]?.params;
    expect(params?.is_tty).toBe("false");
    expect(params?.has_reporig).toBe("true");
    expect(params?.has_ci).toBe("false");
    expect(params?.has_pr_review).toBe("true");
    expect(params?.interactive).toBe("false");
  });

  it("rejects unknown event names", () => {
    expect(() =>
      sanitizeEvent(
        { event: "custom_secret_event", properties: {} } as unknown as TelemetryEvent,
        SAMPLE_BASE,
        CLIENT_ID,
        SESSION_ID,
      ),
    ).toThrow(RangeError);
  });

  it("strips unknown keys, PII, repo URLs, paths, and enforces GA4 limits (property)", () => {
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
        fc.constant("api_key"),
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
        fc.array(fc.oneof(fc.constantFrom(...ALLOWED_CHECK_IDS), piiSampleArb), { maxLength: 25 }),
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

          const payload = sanitizeEvent(poisonedEvent, poisonedBase, CLIENT_ID, SESSION_ID);
          expect(payload.client_id).toBe(CLIENT_ID);
          expect(payload.events).toHaveLength(1);

          const ev = payload.events[0];
          expect(ev?.name).toBe(eventName);
          expect(ev?.name).toMatch(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/);

          const params = ev?.params ?? {};
          const expectedKeys = new Set([...BASE_KEYS, ...EVENT_ALLOWED_KEYS[eventName]]);
          expect(new Set(Object.keys(params))).toEqual(expectedKeys);
          expect(Object.keys(params).length).toBeLessThanOrEqual(25);

          for (const [k, v] of Object.entries(params)) {
            expect(k.length).toBeLessThanOrEqual(40);
            expect(typeof v === "string" || typeof v === "number").toBe(true);
            if (typeof v === "string") {
              expect(v.length).toBeLessThanOrEqual(100);
            }
          }

          const serializedParams = JSON.stringify(params);
          expect(serializedParams).not.toContain(poisonedValue);
          for (const v of Object.values(extraProps)) {
            expect(serializedParams).not.toContain(v);
          }

          expect(OS_PLATFORMS).toContain(params.os_platform);
          expect(OS_ARCHS).toContain(params.os_arch);
          expect(params.cli_version).toBe("unknown");
          expect(params.node_major).toBe(0);
          expect(params.app_name).toBe("cli");
          expect(params.engagement_time_msec).toBe(1);

          if (eventName === "cli_command_completed") {
            expect(ALLOWED_COMMANDS).toContain(params.command);
            expect(EXIT_CODE_BUCKETS).toContain(params.exit_code_bucket);
            expect(DURATION_BUCKETS).toContain(params.duration_ms_bucket);
          }
          if ("agent_kind" in params) {
            expect([...AGENT_KINDS, "other"]).toContain(params.agent_kind);
          }
          if ("backend_kind" in params) {
            expect([...BACKEND_KINDS, "other"]).toContain(params.backend_kind);
          }
          if ("source_kind" in params) {
            expect([...SOURCE_KINDS, "other"]).toContain(params.source_kind);
          }
          if (eventName === "factory_doctor_completed") {
            const formatted = String(params.failed_check_ids);
            expect(formatted.length).toBeLessThanOrEqual(100);
            if (formatted !== "none") {
              for (const id of formatted.split(",")) {
                expect(ALLOWED_CHECK_IDS).toContain(id);
              }
            }
          }
          if (eventName === "factory_run_completed") {
            expect(RUN_OUTCOMES).toContain(params.outcome);
          }
          if (eventName === "factory_respond_completed") {
            expect(RESPOND_TRIGGERS).toContain(params.trigger);
            expect(RESPOND_OUTCOMES).toContain(params.outcome);
          }
          if (eventName === "factory_triage_completed") {
            expect(TRIAGE_OUTCOMES).toContain(params.outcome);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
