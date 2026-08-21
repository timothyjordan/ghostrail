export {
  type InstallOutcome,
  type ManagerKind,
  type ServiceManager,
  detectManager,
  disableAndStop,
  enableAndStart,
  installUnit,
  reload,
  removeUnit,
  systemdManager,
  systemdUnitDir,
  unitStates,
} from "./manager.js";
export {
  type UnitSpec,
  parseUnitStates,
  renderSystemdUnit,
  stopTimeoutSeconds,
  unitName,
} from "./unit.js";
