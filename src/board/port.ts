/**
 * The board's default port.
 *
 * It was 4369 until TJ-1507, which is the IANA-registered port for EPMD, the
 * Erlang Port Mapper Daemon. Any machine running RabbitMQ, CouchDB, or Elixir
 * tooling already holds it, so the board failed to start through no fault of
 * the user. 5050 is unassigned.
 */
export const DEFAULT_BOARD_PORT = 5050;

/** How many ports to try before giving up, when the port was not named. */
export const PORT_FALLBACK_ATTEMPTS = 20;

/** The highest valid TCP port. */
const MAX_PORT = 65535;

/**
 * The ports to try, in order: `start`, `start + 1`, and so on. Stops at the top
 * of the port range rather than proposing invalid ports, so a start near the
 * ceiling simply yields a shorter list. Pure.
 */
export function portCandidates(start: number, attempts: number): number[] {
  const ports: number[] = [];
  for (let i = 0; i < attempts; i++) {
    const port = start + i;
    if (port > MAX_PORT) break;
    ports.push(port);
  }
  return ports;
}

/**
 * True for a value that can actually be bound: a whole number in 1..65535.
 * Guards the flag, so `--port -5` or `--port 99999` is rejected with a clear
 * message rather than reaching `listen` and failing obscurely.
 */
export function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_PORT;
}

/** True for the error a busy port produces, the only one worth retrying. */
export function isAddressInUse(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "EADDRINUSE";
}
