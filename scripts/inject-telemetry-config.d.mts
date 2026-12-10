export function loadEnvLocal(filePath: string, env?: Record<string, string | undefined>): void;

export function injectTelemetryConfig(
  rootDir?: string,
  env?: Record<string, string | undefined>,
): {
  target: string;
  measurementId: string | null;
  apiSecret: string | null;
};
