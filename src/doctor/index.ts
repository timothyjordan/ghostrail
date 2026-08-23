export {
  checkBackend,
  checkClaudeAuthCredential,
  checkClaudeProbe,
  checkClaudeProfile,
  checkConfig,
  checkGate,
  checkGithubCredential,
  checkHistory,
  checkLinearCredential,
  checkLinearProbe,
  checkPrompt,
  type ClaudeProbeResult,
  classifyCredential,
  type CredentialShape,
  type LinearProbeResult,
  type PromptField,
  scriptNameOf,
  unresolvedGateCommands,
} from "./checks.js";
export {
  claudeProbeInvocation,
  isCommitted,
  isDockerAvailable,
  isImagePresent,
  interpretClaudeProbe,
  probeClaudeAuth,
  probeLinearAuth,
  readPackageScripts,
} from "./probes.js";
export { hasFailure, orderedFixes, renderDoctorJson, renderDoctorText } from "./report.js";
export { type DoctorDeps, type DoctorRunOptions, runDoctor } from "./run.js";
export type { DoctorCheck, DoctorReport, DoctorStatus } from "./types.js";
