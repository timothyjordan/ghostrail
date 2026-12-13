export {
  type GatherCommentsOptions,
  type GatherCommentsResult,
  gatherHumanComments,
  isNotFoundError,
} from "./comments.js";
export {
  type CommitMeta,
  type EligibleDiffResult,
  buildEligibleDiff,
  findBaselineCommit,
  findBaselinesByFile,
  isBaselineCommit,
  isEligibleHumanCommit,
} from "./diff.js";
export {
  type DiscoverOptions,
  type LearnCandidate,
  type LearnFileDiff,
  discoverLearnCandidates,
  extractItemIdentifier,
  matchesOnlyFilter,
} from "./discover.js";
export {
  type AlreadyHandledOptions,
  LEARN_INPUTS_MARKER_PREFIX,
  LEARN_KEY_VERSION,
  LEGACY_IMPROVE_MARKER_PREFIX,
  computeGitFingerprint,
  computeInputsKey,
  formatLearnInputsMarker,
  isAlreadyHandled,
  isAlreadyHandledInGit,
} from "./idempotency.js";
export {
  LEARN_CONTEXT_PATH,
  LEARN_NOTES_PATH,
  LEARN_PR_LABEL,
  type LearnDeps,
  type LearnItemResult,
  type LearnItemState,
  type LearnRunConfig,
  type LearnTickOptions,
  type LearnTickResult,
  learnTick,
} from "./learn.js";
export {
  type DetectPrivilegedOptions,
  PRIVILEGED_AGENT_KEYS,
  PRIVILEGED_CONFIG_SECTIONS,
  PRIVILEGED_LEARN_KEYS,
  detectPrivilegedChanges,
  formatPrivilegedWarningBanner,
} from "./privileged.js";
export {
  DEFAULT_LEARN_COMMENT_REFRESH_MS,
  DEFAULT_LEARN_DISCOVERY_TTL_MS,
  DEFAULT_LEARN_FAILED_BACKOFF_MS,
  DEFAULT_LEARN_MAX_FAILED_ATTEMPTS,
  FileLearnStateStore,
  type LearnCandidateCache,
  type LearnDiscoveryCache,
  type LearnStateEntry,
  type LearnStateStore,
  MAX_DISCOVERY_CACHE_BYTES,
  MemoryLearnStateStore,
  type RecordedLearnState,
  type ShouldSkipOptions,
  shouldSkipRecordedOutcome,
} from "./store.js";
