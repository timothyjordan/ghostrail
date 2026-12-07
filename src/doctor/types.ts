/**
 * `ghostrail doctor` diagnoses a setup and names the fix. See
 * specs/doctor-command.spec.md for the checks and their rules.
 */

export type DoctorStatus = "pass" | "warn" | "fail";

export type FactoryComponent = "tracker" | "agent" | "vcs" | "ci" | "pr-review" | "workflow";

/** One check's outcome. `fix` is omitted for a check with nothing to do. */
export interface DoctorCheck {
  id: string;
  label: string;
  component?: FactoryComponent;
  status: DoctorStatus;
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
}
