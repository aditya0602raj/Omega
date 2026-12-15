export {
  DEFAULT_POSTHOG_API_KEY,
  DEFAULT_POSTHOG_HOST,
  FIRST_RUN_TELEMETRY_NOTICE,
  bumpTelemetryConfigEpoch,
  ensureTelemetryInstallId,
  getTelemetryConfigEpoch,
  isCiEnvironment,
  isTestEnvironment,
  maybeConsumeFirstRunTelemetryNotice,
  omegaHomeDirectory,
  readTelemetryState,
  resolveTelemetryConfig,
  setTelemetryEnabled,
  telemetryStatePath,
  writeTelemetryState,
  type ResolveTelemetryOptions,
  type ResolvedTelemetryConfig,
  type TelemetryDisableReason,
  type TelemetryStateFile,
} from "./config.js";
export {
  buildScrubbedCrashReport,
  scrubCrashText,
  type CrashScrubOptions,
  type ScrubbedCrashReport,
} from "./crash-scrub.js";
export {
  clearTelemetryQueue,
  loadTelemetryQueue,
  MAX_TELEMETRY_EVENT_AGE_MS,
  MAX_TELEMETRY_QUEUE_BYTES,
  MAX_TELEMETRY_QUEUE_EVENTS,
  saveTelemetryQueue,
  telemetryQueuePath,
  type QueuedTelemetryEvent,
} from "./queue.js";
export {
  COMMON_TELEMETRY_PROPERTIES,
  EVENT_PROPERTY_ALLOWLIST,
  KNOWN_CLI_SUBCOMMANDS,
  bucketDurationMs,
  classifyEndpointKind,
  classifyTelemetryErrorClass,
  sanitizeCliSubcommand,
  sanitizeTelemetryProperties,
  type TelemetryEventName,
  type TelemetryPrimitive,
} from "./schema.js";
export {
  DEFAULT_EXIT_FLUSH_TIMEOUT_MS,
  createTelemetryClient,
  getTelemetryClient,
  resetTelemetryClientForTests,
  type TelemetryClient,
  type TelemetryClientOptions,
} from "./client.js";
export { telemetryCommand, type TelemetryCommandIo } from "./telemetry-command.js";
