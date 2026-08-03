import { LocalWorktreeBackend } from "../../src/backend/local-worktree.js";
import { backendConformance } from "./conformance.js";

backendConformance("local-worktree", () => new LocalWorktreeBackend());
