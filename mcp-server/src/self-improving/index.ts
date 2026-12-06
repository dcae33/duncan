/**
 * Self-improving loop — Phase 0 contracts (barrel export).
 *
 * This module ships *no behavior*. It locks the data-model contracts the rest of
 * the loop builds on: the proposal schema, provenance/lifecycle metadata, layer
 * routing, per-type autonomy, evidence gating, the telemetry store, and
 * constitution protection. See ./README.md for the full contract reference.
 */

export {
  PROPOSAL_TYPES,
  PROPOSAL_LAYERS,
  proposalSchema,
  validateProposal,
  type Proposal,
  type ProposalType,
  type ProposalLayer,
  type ProposalEvidence,
} from "./proposal.js";

export {
  lifecycleMetadataSchema,
  validateMetadata,
  splitFrontmatter,
  joinFrontmatter,
  readMetadata,
  updateMetadata,
  recordUse,
  type LifecycleMetadata,
} from "./metadata.js";

export { routeLayer, isLayerConsistent } from "./routing.js";

export {
  AUTONOMY_LEVELS,
  DEFAULT_AUTONOMY,
  AUTONOMY_CONFIG_PATH,
  parseAutonomyConfig,
  autonomyFor,
  type AutonomyLevel,
  type AutonomyConfig,
} from "./autonomy.js";

export {
  DEFAULT_EVIDENCE_THRESHOLD,
  gateEvidence,
  type ConfidenceLabel,
  type EvidenceInput,
  type GateDecision,
} from "./gating.js";

export {
  TELEMETRY_DB_PATH,
  openTelemetryDb,
  migrate,
  appendEvent,
  queryEvents,
  type TelemetryEvent,
  type EventFilter,
} from "./telemetry.js";

export {
  CONSTITUTION_FILES,
  isConstitutionTarget,
  checkConstitution,
  type ConstitutionCheck,
} from "./constitution.js";

// --- Phase 1 producer surface (behavior: propose → confirm → persist) ---

export {
  classifyAgainstSubstrate,
  type DedupClass,
  type DedupResult,
  type DedupQuery,
} from "./dedup.js";

export {
  propose,
  type Disposition,
  type ProposalEvaluation,
  type ProposeOptions,
  type ProposeResult,
  type KeyLookup,
} from "./propose.js";

export {
  applyProposal,
  type ApplyOptions,
  type ApplyResult,
} from "./apply.js";

export {
  FUNNEL_EVENTS,
  recordFunnel,
  queryFunnel,
  rejectedDedupKeys,
  type FunnelEvent,
  type FunnelRecord,
  type FunnelCounts,
} from "./funnel.js";

export {
  DEFAULT_PROMOTION_THRESHOLD,
  USAGE_EVENT,
  PROMOTE_EVENT,
  recordUsage,
  promote,
  type RecordUsageOptions,
  type RecordUsageResult,
  type PromoteOptions,
  type PromoteResult,
} from "./usage.js";

// --- skill-dedup-and-merge: map + flagger + retire ---

export {
  SKILLS_MAP_FILENAME,
  buildSkillsMap,
  renderSkillsMap,
  syncSkillsMap,
  skillsMapPath,
  readSkillsMap,
  tokenize,
  type SkillEntry,
} from "./skills-map.js";

export {
  DEFAULT_SIMILARITY_THRESHOLD,
  flagSimilar,
  type SimilarityMatch,
  type FlagOptions,
} from "./similarity.js";

export {
  ARCHIVE_DIRNAME,
  retireSkill,
  archiveFile,
  type RetireOptions,
  type RetireResult,
  type ArchiveFileResult,
} from "./retire.js";

export {
  DEFAULT_PROVISIONAL_TRIAL_DAYS,
  DEFAULT_STALENESS_DAYS,
  detectStale,
  type StaleItem,
  type DecayCandidate,
  type DetectOptions,
} from "./decay.js";

// --- producers-and-metric: violation telemetry + is-it-helping digest ---

export {
  VIOLATION_EVENT,
  recordViolation,
  topViolations,
  buildDigest,
  type ViolationRecord,
  type ViolationCount,
  type LoopDigest,
} from "./metrics.js";
