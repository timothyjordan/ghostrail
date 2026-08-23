export {
  type ClaudeMdSection,
  classifyClaudeMdSections,
  classifySettingsKeys,
  composeFactoryClaudeMd,
  composeFactorySettings,
  type Section,
  type SettingsKeyReport,
  splitSections,
  type Verdict,
} from "./classify.js";
export {
  buildProposal,
  DEFAULT_CLAUDE_PINS,
  type SetupProposal,
  type SkillReport,
  writeProfile,
} from "./setup.js";
