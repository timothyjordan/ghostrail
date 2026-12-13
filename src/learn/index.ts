export { type GatherCommentsOptions, gatherHumanComments } from "./comments.js";
export {
  type CommitMeta,
  type EligibleDiffResult,
  buildEligibleDiff,
  findBaselineCommit,
  isBaselineCommit,
  isEligibleHumanCommit,
} from "./diff.js";
export {
  type DiscoverOptions,
  type LearnCandidate,
  type LearnFileDiff,
  discoverLearnCandidates,
  extractItemIdentifier,
} from "./discover.js";
export {
  type AlreadyHandledOptions,
  LEARN_INPUTS_MARKER_PREFIX,
  LEARN_KEY_VERSION,
  LEGACY_IMPROVE_MARKER_PREFIX,
  computeInputsKey,
  formatLearnInputsMarker,
  isAlreadyHandled,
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
  PRIVILEGED_CONFIG_SECTIONS,
  detectPrivilegedChanges,
  formatPrivilegedWarningBanner,
} from "./privileged.js";
