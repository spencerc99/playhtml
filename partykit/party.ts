// ABOUTME: Hosts the playhtml PartyServer Durable Object for Yjs sync and room-to-room sharing.
// ABOUTME: Persists room documents, coordinates shared element bridges, and handles admin operations.
import type * as Party from "partyserver";
import { getServerByName, routePartykitRequest } from "partyserver";
import { YServer } from "y-partyserver";
import { syncedStore, getYjsValue } from "@syncedstore/core";
import { deepReplaceIntoProxy } from "@playhtml/common";
import { env } from "cloudflare:workers";
import {
  getDocumentsTableError,
  parseDocumentsTable,
} from "./documentsTable";
import { Buffer } from "node:buffer";
import * as Y from "yjs";
import { supabase } from "./db";
import { AdminHandler } from "./admin";
import {
  docToJson,
  jsonToDoc,
  encodeDocToBase64,
  documentContainsSnapshot,
  replaceDocFromSnapshot,
  setDocResetEpoch,
  getDocResetEpoch,
  REPLACE_DOC_ORIGIN,
} from "./docUtils";
import {
  startWithCoalescedBroadcasts,
  type BroadcastCoalescer,
} from "./broadcastCoalescer";
import { DOCUMENT_VERSION_COLUMN, RoomDocumentCopy } from "./roomDocumentCopy";
import {
  createAdminSnapshotFromPlayData,
  resolveRoomResetEpoch,
} from "./adminMutation";
import {
  STORAGE_KEYS,
  DEFAULT_EMPTY_ROOM_COMPACT_DELAY_MS,
  DEFAULT_EMERGENCY_COMPACT_CHECK_BYTES,
  DEFAULT_EMERGENCY_COMPACT_RECHECK_DELAY_MS,
  DEFAULT_DOCUMENT_WARNING_BYTES,
  DEFAULT_MAX_CONNECTIONS_PER_ROOM,
  DEFAULT_MAX_REQUEST_BYTES,
  DEFAULT_MESSAGE_RATE_LIMIT,
  DEFAULT_MESSAGE_RATE_WINDOW_MS,
  DEFAULT_PERSISTED_DOCUMENT_COMPACT_BYTES,
  DEFAULT_QUARANTINE_DOCUMENT_BYTES,
  DEFAULT_QUARANTINE_FAILURE_THRESHOLD,
  DEFAULT_FAILURE_BACKOFF_MS,
  DEFAULT_FAILURE_BACKOFF_MAX_MS,
  DEFAULT_DOCUMENT_COPY_LOOKUP_TIMEOUT_MS,
  DEFAULT_SUPABASE_LOAD_ATTEMPTS,
  DEFAULT_SUPABASE_LOAD_RETRY_DELAY_MS,
  DEFAULT_SUPABASE_LOAD_TIMEOUT_MS,
  DEFAULT_SUPABASE_RECOVERY_RETRY_DELAY_MS,
  DEFAULT_SUPABASE_RECOVERY_RETRY_MAX_DELAY_MS,
  DEFAULT_DOCUMENT_SAVE_RETRY_MS,
  DEFAULT_PRUNE_INTERVAL_MS,
  DEFAULT_SUBSCRIBER_LEASE_MS,
  ORIGIN_S2C,
  ORIGIN_C2S,
  Subscriber,
  SharedRefEntry,
  ensureExists,
} from "./const";
import {
  SubscribeRequest,
  ApplySubtreesImmediateRequest,
  SubscribeResponse,
  ExportPermissionsRequest,
  ExportPermissionsResponse,
  ApplySubtreesResponse,
  isSubscribeRequest,
  isExportPermissionsRequest,
  isApplySubtreesImmediateRequest,
} from "./request";
import {
  checkEdgeRateLimit,
  checkMessageRate,
  DEFAULT_MAX_SHARED_PERMISSION_ENTRIES,
  getOverloadWarning,
  isDurableObjectOverloadError,
  type OverloadLogState,
  countOtherConnections,
  isRoomAtConnectionLimit,
  ROOM_FULL_CLOSE_CODE,
  ROOM_FULL_CLOSE_REASON,
  shouldAcceptRequestBody,
  shouldWarnForDocumentSize,
  type MessageLimitState,
  type ServerLimits,
} from "./serverLimits";
import {
  getSourceRoomId,
  parseSharedElementsFromUrl,
  parseSharedReferencesFromUrl,
  SharedElementPermissions,
} from "./sharing";
import {
  getCompactionCommitDecision,
  getNextAlarmTime,
  getPrunedBridgeLeases,
  isCompactionAutosave,
  shouldSetAlarm,
  shouldCheckEmergencyCompaction,
  shouldUseEmergencyCompactedDocument,
  shouldCommitEmptyRoomCompaction,
} from "./compactionPolicy";
import {
  getAutosaveResetEpochDecision,
  getHeldConnectionMessageDecision,
  getResetEpochNoticeMessage,
  isDocumentChangeMessage,
  isResetEpochStale,
  parseClientResetEpoch,
  createSyncStep2Message,
  readSyncStep1StateVectorSize,
} from "./resetEpochPolicy";
import { BridgeHealth } from "./bridgeHealth";
import { collectChangedPlayElementIds, touchesAny } from "./bridgeDirty";
import { getBridgeApplyTargetResetEpoch } from "./bridgeEpochPolicy";
import {
  getPermittedSharedElementIds,
  getSharedElementPermission,
  replaceSharedElementPermissions,
  setSharedElementPermission,
  type SharedElementPermissionMap,
  type SharedPermissionsUpdate,
} from "./bridgePermissionPolicy";
import { createBridgeRequest, getBridgeAuthFailure } from "./bridgeAuth";
import { getBridgeApplyRelationship } from "./bridgeRequestPolicy";
import { mergeSharedReferenceLeases } from "./bridgeLeasePolicy";
import {
  createPersistenceUnavailableResponse,
  formatPersistenceFailureLog,
  getErrorMessage,
  retryWithinTimeout,
  withTimeout,
  type PersistenceMode,
} from "./persistenceMode";
import { getConnectionCloseDiagnostic } from "./connectionDiagnostics";
import { isDocumentOversized } from "./quarantinePolicy";
import { RoomCircuitBreaker } from "./roomCircuitBreaker";
import { handleQuarantineControlRequest } from "./quarantineControl";
export { PresenceServer } from "./presenceServer";

const ACCEPTED_RESET_EPOCH_STATE_KEY = "__playhtmlAcceptedResetEpoch";
const MESSAGE_LIMIT_STATE_KEY = "__playhtmlMessageLimit";
const CONNECTION_OPENED_AT_STATE_KEY = "__playhtmlConnectionOpenedAt";
const CONNECTION_ADMISSION_STATE_KEY = "__playhtmlAdmission";
const SENT_DOCUMENT_RESET_EPOCH_STATE_KEY = "__playhtmlSentDocumentResetEpoch";

// "pending": opened with a stale reset epoch, waiting for its first sync
// message to show whether it carries document history.
// "held": carries stale history; kept open and silent so it cannot merge into
// the room and does not fall into a reconnect loop.
type ConnectionAdmission = "pending" | "held";

type PartyServerConnectionState = Record<string, unknown> & {
  [ACCEPTED_RESET_EPOCH_STATE_KEY]?: number | null;
  [CONNECTION_ADMISSION_STATE_KEY]?: ConnectionAdmission;
  [SENT_DOCUMENT_RESET_EPOCH_STATE_KEY]?: number | null;
  [MESSAGE_LIMIT_STATE_KEY]?: MessageLimitState;
  [CONNECTION_OPENED_AT_STATE_KEY]?: number;
};

// A stored document copy, with the protocol version its database row has now.
type CopiedDocumentRow = {
  document: string;
  protocol_version: number | null;
};

type CompactedDocument = {
  base64: string;
  sourceBase64: string;
  sourceGeneration: number;
  beforeSize: number;
  afterSize: number;
  resetEpoch: number;
};

type CommitCompactedDocumentOptions = {
  compactedDocument: CompactedDocument;
  validatePersistedSource?: boolean;
  beforeCommit?: () => Promise<boolean>;
  afterReplace?: () => Promise<void>;
};

type PersistLiveDocumentOptions = {
  allowCompaction: boolean;
};

type RoomState =
  | "quarantined"
  | "loading"
  | "migrated-read-only"
  | "transient"
  | "save-paused"
  | "ready";

type SaveDocumentOptions = {
  operation?: "shared-data" | "reset" | "quarantine-repair";
};

type DocumentSaveRetry = {
  retryAt: number;
};

type AdminPlayDataMutation<T> =
  | { kind: "commit"; result: T }
  | { kind: "skip"; result: T };

type AdminPlayDataMutationResult<T> = {
  result: T;
  committed: {
    documentSize: number;
    resetEpoch: number;
    closedConnections: number;
  } | null;
};

type UsefulCompactedDocumentOptions = {
  sourceBase64?: string;
  documentSize: number;
  thresholdBytes: number;
  recheckAfter: number;
  setRecheckAfter: (timestamp: number) => Promise<void>;
  onMissingPlayData?: () => void;
  onNotUseful: (compactedDocument: CompactedDocument) => void;
};

type AutomaticCompactionOptions<T> = {
  run: () => Promise<T>;
  onDeferred: (retryAt: number) => Promise<void>;
  onDisabled: () => Promise<void>;
};

// Build a JSON POST request for room-to-room (DO-to-DO) RPC.
// The URL is synthetic — the target server's onRequest reads the body, not the path.
function internalRequest(path: string, body: unknown): Request {
  return createBridgeRequest(path, body, env.PARTYKIT_BRIDGE_SECRET);
}

function readPositiveNumberEnv(name: string, fallback: number): number {
  const value = (env as unknown as Record<string, string | undefined>)[name];
  if (value === undefined || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  console.warn(
    `[PartyServer] Ignoring invalid numeric env ${name}=${value}; using ${fallback}`
  );
  return fallback;
}

export class PartyServer extends YServer {
  static options = {
    hibernate: true,
  };

  private documentMaintenanceInProgress = false;
  // Socket edits that arrived while saves were paused. y-partyserver ignores
  // them (isReadOnly), and the sender is not told, so they are counted here
  // and logged when the compaction that paused saves finishes.
  private documentChangesDroppedWhileSavesPaused = 0;
  // True between a snapshot restore saving to the database and that snapshot
  // replacing the live document. Saves must stay paused for that whole span,
  // or an autosave of the stale live document would overwrite the commit.
  private committedSnapshotAwaitingLoad = false;
  private documentWriteTail: Promise<void> = Promise.resolve();
  private documentGeneration = 0;
  private persistenceObserverAttached = false;
  private emptyRoomCompactionPromise: Promise<void> | null = null;
  private compactionAutosaveSnapshot: string | null = null;
  private lastRoomFullWarningAt = 0;
  private cachedResetEpoch: number | null | undefined;
  // Request URLs of pending connections, needed to finish admitting them. Lost
  // on hibernation, which only drops the URL-declared sharing parameters.
  private pendingConnectionUrls = new Map<string, string>();
  // Connections that were sent the whole document as they connected and have
  // not asked for it yet, with the state vector it was sent at. Lost on
  // hibernation, which only sends the document once more.
  private sentDocumentOnConnect = new Map<string, Uint8Array>();
  private lastKnownDocumentBytes = 0;
  private hasWarnedDocumentSize = false;

  // In-memory caches for hot-path data that rarely changes.
  // Invalidated on writes via the set* methods.
  private cachedSubscribers: Subscriber[] | null = null;
  private cachedSharedRefs: SharedRefEntry[] | null = null;
  private cachedSharedPerms: Record<string, SharedElementPermissions> | null =
    null;
  private persistenceMode: PersistenceMode = { kind: "available" };
  private roomCircuitBreakerInstance: RoomCircuitBreaker | null = null;
  // Tracks the two startup phases separately because a deferred room hydrates
  // after the platform's one-time onStart hook has already returned.
  private realtimeSyncStarted = false;
  private broadcastCoalescer: BroadcastCoalescer | null = null;
  private documentLoadCompleted = false;
  private migratedReadOnly = false;

  // Pending bridge flush timer — batches bridge fan-out across rapid updates
  private bridgeFlushTimer: ReturnType<typeof setTimeout> | null = null;
  // Play element ids changed since the last bridge flush ("*" = can't narrow).
  // Only peers that share one of these get an apply, so edits to elements
  // nobody shares never fan out.
  private pendingBridgeChanges = new Set<string>();
  // The subset of pendingBridgeChanges whose whole record a client created.
  private pendingBridgeCreations = new Set<string>();
  private static readonly BRIDGE_DEBOUNCE_MS = 500;

  // Per-peer circuit breaker: stops re-sending bridge applies to a peer that
  // keeps rejecting them (e.g. a misconfigured peer stuck on a stale reset
  // epoch). In-memory, so a DO reload re-enables every bridge.
  private bridgeHealth = new BridgeHealth();

  // Debounce for YServer's onSave persistence callback.
  static callbackOptions = {
    debounceWait: 3000,
    debounceMaxWait: 15000,
  };

  private observersAttached = false;
  private adminHandler = new AdminHandler(this);

  get circuitBreaker(): RoomCircuitBreaker {
    if (!this.roomCircuitBreakerInstance) {
      this.roomCircuitBreakerInstance = new RoomCircuitBreaker({
        roomName: this.name,
        storage: this.ctx.storage,
        getQuarantineControl: () => env.QUARANTINE_CONTROL ?? null,
        readPositiveNumber: readPositiveNumberEnv,
        defaults: {
          documentWarningBytes: DEFAULT_QUARANTINE_DOCUMENT_BYTES,
          failureThreshold: DEFAULT_QUARANTINE_FAILURE_THRESHOLD,
          failureBackoffMs: DEFAULT_FAILURE_BACKOFF_MS,
          failureBackoffMaxMs: DEFAULT_FAILURE_BACKOFF_MAX_MS,
          observedLoadFailureBackoffMs:
            DEFAULT_SUPABASE_RECOVERY_RETRY_DELAY_MS,
          observedLoadFailureBackoffMaxMs:
            DEFAULT_SUPABASE_RECOVERY_RETRY_MAX_DELAY_MS,
        },
        activateTransientPersistence: (quarantine) => {
          this.persistenceMode = {
            kind: "transient",
            reason: `room quarantined (${quarantine.reason})`,
            failedAt: quarantine.quarantinedAt,
          };
        },
        startRealtimeSync: () => this.startRealtimeSync(),
        reloadRoom: async () => {
          this.documentLoadCompleted = false;
          if (this.realtimeSyncStarted) {
            await this.onLoad();
          } else {
            await this.startRealtimeSync();
          }

          const remainingFailures =
            await this.circuitBreaker.getFailureCount("load");
          if (remainingFailures !== 0 || !this.documentLoadCompleted) {
            return false;
          }

          await this.completeRoomStartup();
          return true;
        },
        prepareGuardedReload: () => {
          this.documentLoadCompleted = false;
        },
        clearCompactionSchedule: () => this.clearEmptyRoomCompactAfter(),
        scheduleRoomWork: () => this.scheduleNextAlarm(),
      });
    }
    return this.roomCircuitBreakerInstance;
  }

  /**
   * Every entry path (fetch, websocket, alarm) funnels through the platform's
   * initialization, which calls onStart() -> onLoad() and hydrates. So this is
   * the ONLY place a guard can sit and still run before hydration. Guards placed
   * in onAlarm are downstream of the crash they are meant to prevent and never
   * execute for a room that dies during hydration.
   */
  override async onStart(): Promise<void> {
    // Operator control plane first: a room that crashes during hydration can
    // never be reached by an admin route, so an external flag is the only way to
    // take it out of service.
    await this.circuitBreaker.applyExternalQuarantineFlag();

    if (this.circuitBreaker.isQuarantined()) {
      await this.circuitBreaker.enterQuarantineRuntimeState();
      await this.startRealtimeSync();
      return;
    }

    if (await this.circuitBreaker.shouldDeferLoad()) {
      return;
    }

    await this.startRealtimeSync();
    await this.completeRoomStartup();
  }

  private async startRealtimeSync(): Promise<void> {
    if (this.realtimeSyncStarted) return;
    this.broadcastCoalescer = await startWithCoalescedBroadcasts(
      this.document,
      () => super.onStart(),
      { replaceOrigin: REPLACE_DOC_ORIGIN }
    );
    this.realtimeSyncStarted = true;
  }

  // Edits made before a custom message must reach people before it does. A
  // room-reset in particular tells them to drop the history those edits are in.
  override broadcastCustomMessage(
    message: string,
    excludeConnection?: Party.Connection
  ): void {
    this.broadcastCoalescer?.flush();
    super.broadcastCustomMessage(message, excludeConnection);
  }

  private async completeRoomStartup(): Promise<void> {
    this.attachPersistenceObserver();
    await this.attachImmediateBridgeObservers();
    await this.pruneBridgeLeases();
    await this.scheduleNextAlarm();
  }

  async getSubscribers(): Promise<Subscriber[]> {
    if (this.cachedSubscribers !== null) return this.cachedSubscribers;
    const subs =
      ((await this.ctx.storage.get(STORAGE_KEYS.subscribers)) as
        | Subscriber[]
        | undefined) || [];
    this.cachedSubscribers = subs;
    return subs;
  }

  async setSubscribers(subscribers: Subscriber[]): Promise<void> {
    this.cachedSubscribers = subscribers;
    await this.ctx.storage.put(STORAGE_KEYS.subscribers, subscribers);
  }

  async getSharedReferences(): Promise<SharedRefEntry[]> {
    if (this.cachedSharedRefs !== null) return this.cachedSharedRefs;
    const refs =
      ((await this.ctx.storage.get(STORAGE_KEYS.sharedReferences)) as
        | SharedRefEntry[]
        | undefined) || [];
    this.cachedSharedRefs = refs;
    return refs;
  }

  async setSharedReferences(references: SharedRefEntry[]): Promise<void> {
    this.cachedSharedRefs = references;
    await this.ctx.storage.put(STORAGE_KEYS.sharedReferences, references);
  }

  async getSharedPermissions(): Promise<
    Record<string, SharedElementPermissions>
  > {
    if (this.cachedSharedPerms !== null) return this.cachedSharedPerms;
    const perms =
      ((await this.ctx.storage.get(STORAGE_KEYS.sharedPermissions)) as
        | Record<string, SharedElementPermissions>
        | undefined) || {};
    // A write that landed during the read is newer than what was read.
    if (this.cachedSharedPerms !== null) return this.cachedSharedPerms;
    this.cachedSharedPerms = perms;
    return perms;
  }

  async setSharedPermissions(
    permissions: Record<string, SharedElementPermissions>
  ): Promise<void> {
    this.cachedSharedPerms = permissions;
    await this.ctx.storage.put(STORAGE_KEYS.sharedPermissions, permissions);
  }

  // Applies a change to the stored permissions map. The cache is read after
  // the await, with no await before the write, so a connect and a register
  // that overlap each apply to the other's result instead of a stale copy.
  private async updateSharedPermissions<T extends SharedPermissionsUpdate>(
    update: (existing: SharedElementPermissionMap, maxEntries: number) => T
  ): Promise<T> {
    await this.getSharedPermissions();
    const existing = this.cachedSharedPerms ?? {};
    const maxEntries = readPositiveNumberEnv(
      "MAX_SHARED_PERMISSION_ENTRIES",
      DEFAULT_MAX_SHARED_PERMISSION_ENTRIES
    );
    const result = update(existing, maxEntries);
    const { permissions, changed, ignoredForCap } = result;
    if (ignoredForCap > 0) {
      console.warn(
        `[Bridge] Ignoring ${ignoredForCap} shared element id(s) for room ${this.name}: the room already stores the maximum of ${maxEntries} shared-element permissions.`
      );
    }
    if (changed) await this.setSharedPermissions(permissions);
    return result;
  }

  private getOpenConnectionCount(): number {
    return Array.from(this.getConnections()).length;
  }

  // Pending and held connections never joined the room, so they are excluded
  // from every broadcast, connection count, and reset fan-out.
  override getConnections<TState = unknown>(
    tag?: string
  ): Iterable<Party.Connection<TState>> {
    const connections = super.getConnections<TState>(tag);
    const getAdmission = (connection: Party.Connection) =>
      this.getConnectionAdmission(connection);
    return {
      *[Symbol.iterator]() {
        for (const connection of connections) {
          if (getAdmission(connection) === null) yield connection;
        }
      },
    };
  }

  markDocumentPersisted(documentBase64: string): void {
    this.lastKnownDocumentBytes = documentBase64.length;
  }

  private async getDocumentSaveRetry(): Promise<DocumentSaveRetry | null> {
    const value = await this.ctx.storage.get(STORAGE_KEYS.documentSaveRetry);
    if (
      typeof value === "object" &&
      value !== null &&
      "retryAt" in value &&
      typeof value.retryAt === "number"
    ) {
      return { retryAt: value.retryAt };
    }
    return null;
  }

  private async scheduleDocumentSaveRetry(): Promise<void> {
    await this.ctx.storage.put(STORAGE_KEYS.documentSaveRetry, {
      retryAt: Date.now() + DEFAULT_DOCUMENT_SAVE_RETRY_MS,
    } satisfies DocumentSaveRetry);
    await this.scheduleNextAlarm();
  }

  private async clearDocumentSaveRetry(): Promise<void> {
    await this.ctx.storage.delete(STORAGE_KEYS.documentSaveRetry);
  }

  private async getEmptyRoomCompactAfter(): Promise<number | null> {
    const value = await this.ctx.storage.get(
      STORAGE_KEYS.emptyRoomCompactAfter
    );
    return typeof value === "number" ? value : null;
  }

  private async clearEmptyRoomCompactAfter(): Promise<void> {
    await this.ctx.storage.delete(STORAGE_KEYS.emptyRoomCompactAfter);
  }

  private async setEmptyRoomCompactAfter(timestamp: number): Promise<void> {
    await this.ctx.storage.put(STORAGE_KEYS.emptyRoomCompactAfter, timestamp);
  }

  private async getEmergencyCompactCheckAfter(): Promise<number | null> {
    const value = await this.ctx.storage.get(
      STORAGE_KEYS.emergencyCompactCheckAfter
    );
    return typeof value === "number" ? value : null;
  }

  private async setEmergencyCompactCheckAfter(
    timestamp: number
  ): Promise<void> {
    await this.ctx.storage.put(
      STORAGE_KEYS.emergencyCompactCheckAfter,
      timestamp
    );
  }

  private async getPersistedDocumentCompactCheckAfter(): Promise<
    number | null
  > {
    const value = await this.ctx.storage.get(
      STORAGE_KEYS.persistedDocumentCompactCheckAfter
    );
    return typeof value === "number" ? value : null;
  }

  private async setPersistedDocumentCompactCheckAfter(
    timestamp: number
  ): Promise<void> {
    await this.ctx.storage.put(
      STORAGE_KEYS.persistedDocumentCompactCheckAfter,
      timestamp
    );
  }

  private getEmergencyCompactCheckBytes(): number {
    return readPositiveNumberEnv(
      "EMERGENCY_COMPACT_CHECK_BYTES",
      DEFAULT_EMERGENCY_COMPACT_CHECK_BYTES
    );
  }

  private getEmergencyCompactRecheckDelayMs(): number {
    return readPositiveNumberEnv(
      "EMERGENCY_COMPACT_RECHECK_DELAY_MS",
      DEFAULT_EMERGENCY_COMPACT_RECHECK_DELAY_MS
    );
  }

  private getPersistedDocumentCompactBytes(): number {
    return readPositiveNumberEnv(
      "PERSISTED_DOCUMENT_COMPACT_BYTES",
      DEFAULT_PERSISTED_DOCUMENT_COMPACT_BYTES
    );
  }

  // Worker env bindings are fixed for the isolate's lifetime, so the limits
  // are read once per room instance instead of on every message.
  private serverLimits: ServerLimits | undefined;

  private getServerLimits(): ServerLimits {
    this.serverLimits ??= {
      maxMessagesPerWindow: readPositiveNumberEnv(
        "MESSAGE_RATE_LIMIT",
        DEFAULT_MESSAGE_RATE_LIMIT
      ),
      messageRateWindowMs: readPositiveNumberEnv(
        "MESSAGE_RATE_WINDOW_MS",
        DEFAULT_MESSAGE_RATE_WINDOW_MS
      ),
      maxRequestBytes: readPositiveNumberEnv(
        "MAX_REQUEST_BYTES",
        DEFAULT_MAX_REQUEST_BYTES
      ),
      documentWarningBytes: readPositiveNumberEnv(
        "DOCUMENT_WARNING_BYTES",
        DEFAULT_DOCUMENT_WARNING_BYTES
      ),
    };
    return this.serverLimits;
  }

  private checkConnectionMessageRate(connection: Party.Connection) {
    const limitConnection =
      connection as Party.Connection<PartyServerConnectionState>;
    const decision = checkMessageRate({
      limits: this.getServerLimits(),
      now: Date.now(),
      state: limitConnection.state?.[MESSAGE_LIMIT_STATE_KEY],
    });

    limitConnection.setState((previousState) => {
      const state =
        previousState && typeof previousState === "object" ? previousState : {};
      return {
        ...(state as Record<string, unknown>),
        [MESSAGE_LIMIT_STATE_KEY]: decision.state,
      };
    });

    return { violation: decision.violation };
  }

  private getDocumentCopyLookupTimeoutMs(): number {
    return readPositiveNumberEnv(
      "DOCUMENT_COPY_LOOKUP_TIMEOUT_MS",
      DEFAULT_DOCUMENT_COPY_LOOKUP_TIMEOUT_MS
    );
  }

  private getSupabaseLoadTimeoutMs(): number {
    return readPositiveNumberEnv(
      "SUPABASE_LOAD_TIMEOUT_MS",
      DEFAULT_SUPABASE_LOAD_TIMEOUT_MS
    );
  }

  private getSupabaseLoadAttempts(): number {
    return Math.max(
      1,
      Math.floor(
        readPositiveNumberEnv(
          "SUPABASE_LOAD_ATTEMPTS",
          DEFAULT_SUPABASE_LOAD_ATTEMPTS
        )
      )
    );
  }

  private getSupabaseLoadRetryDelayMs(): number {
    return readPositiveNumberEnv(
      "SUPABASE_LOAD_RETRY_DELAY_MS",
      DEFAULT_SUPABASE_LOAD_RETRY_DELAY_MS
    );
  }

  isPersistenceAvailable(): boolean {
    return this.persistenceMode.kind === "available";
  }

  private runDocumentWrite<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.documentWriteTail ?? Promise.resolve();
    const result = previous.then(work, work);
    this.documentWriteTail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private attachPersistenceObserver(): void {
    if (this.persistenceObserverAttached) return;
    this.documentGeneration ??= 0;
    this.document.on("update", () => {
      this.documentGeneration += 1;
    });
    this.persistenceObserverAttached = true;
  }

  private roomState(): RoomState {
    if (this.circuitBreaker.isQuarantined()) return "quarantined";
    if (!this.documentLoadCompleted) return "loading";
    if (this.migratedReadOnly) return "migrated-read-only";
    if (!this.isPersistenceAvailable()) return "transient";
    if (this.documentMaintenanceInProgress) return "save-paused";
    return "ready";
  }

  private canWriteSharedData(): boolean {
    return this.roomState() === "ready";
  }

  override isReadOnly(_connection: Party.Connection): boolean {
    return !this.canWriteSharedData();
  }

  markPersistenceAvailable(): void {
    // A quarantined room's transient mode IS the write park. Lifting it here
    // would re-enable autosave against a document that was never hydrated.
    if (this.circuitBreaker.isQuarantined()) return;

    if (this.persistenceMode.kind === "transient") {
      console.log(
        `[PartyServer] Supabase persistence restored for room=${this.name}; leaving transient mode.`
      );
    }
    this.persistenceMode = { kind: "available" };
  }

  markDocumentHydrated(): void {
    this.documentLoadCompleted = true;
    this.markPersistenceAvailable();
  }

  getSharedDataWriteUnavailableResponse(): Response | null {
    const state = this.roomState();
    if (state === "ready") return null;
    if (state === "migrated-read-only") {
      return new Response(
        JSON.stringify({
          error: "room_migrated_to_protocol_v2",
          message:
            "This room migrated to protocol v2; the v1 server is read-only and refuses admin writes.",
          roomId: this.name,
        }),
        {
          status: 409,
          headers: { "content-type": "application/json" },
        }
      );
    }
    if (this.persistenceMode.kind === "transient") {
      return createPersistenceUnavailableResponse({
        ...this.persistenceMode,
        roomName: this.name,
      });
    }
    return new Response(
      JSON.stringify({
        error: "shared_data_unavailable",
        message:
          "Shared-data and admin writes are unavailable until the room document has loaded.",
        roomId: this.name,
      }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      }
    );
  }

  private enterTransientPersistenceMode(error: unknown): void {
    const timeoutMs = this.getSupabaseLoadTimeoutMs();
    const attempts = this.getSupabaseLoadAttempts();
    this.persistenceMode = {
      kind: "transient",
      reason: getErrorMessage(error),
      failedAt: Date.now(),
    };
    console.error(
      formatPersistenceFailureLog({
        roomName: this.name,
        timeoutMs,
        attempts,
        error,
      })
    );
  }

  private async schedulePersistenceRecovery(
    loadAttempts: number
  ): Promise<void> {
    try {
      await this.ctx.storage.put(STORAGE_KEYS.persistenceRecoveryPending, true);
    } catch (error) {
      console.error(
        `[PartyServer] Could not persist recovery intent for room=${this.name}: ${getErrorMessage(error)}`
      );
    }

    try {
      await this.circuitBreaker.deferObservedLoadFailure(loadAttempts);
      await this.scheduleNextAlarm();
    } catch (error) {
      console.error(
        `[PartyServer] Could not schedule persistence recovery for room=${this.name}: ${getErrorMessage(error)}`
      );
    }
  }

  private async readLimitedJson(request: Request): Promise<unknown | Response> {
    const limits = this.getServerLimits();
    const contentLength = request.headers.get("content-length");
    const declaredBodySize =
      contentLength === null ? null : Number(contentLength);
    const declaredTooLarge =
      declaredBodySize !== null &&
      (!Number.isFinite(declaredBodySize) ||
        !shouldAcceptRequestBody(declaredBodySize, limits));

    const bodyText = await this.readLimitedRequestText(
      request,
      limits,
      declaredTooLarge
    );
    if (bodyText instanceof Response) {
      return bodyText;
    }

    return JSON.parse(bodyText);
  }

  private async readLimitedRequestText(
    request: Request,
    limits: ServerLimits,
    alreadyTooLarge: boolean
  ): Promise<string | Response> {
    if (!request.body) {
      return alreadyTooLarge
        ? new Response("Payload Too Large", { status: 413 })
        : "";
    }

    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let bodyText = "";
    let bodySizeBytes = 0;
    let isTooLarge = alreadyTooLarge;

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      bodySizeBytes += value.byteLength;
      if (isTooLarge || !shouldAcceptRequestBody(bodySizeBytes, limits)) {
        isTooLarge = true;
        continue;
      }

      bodyText += decoder.decode(value, { stream: true });
    }

    if (isTooLarge) {
      return new Response("Payload Too Large", { status: 413 });
    }

    bodyText += decoder.decode();
    return bodyText;
  }

  private async waitForEmptyRoomCompaction(): Promise<void> {
    const pending = this.emptyRoomCompactionPromise;
    if (pending) {
      await pending;
    }
  }

  private consumeCompactionAutosave(documentBase64: string): boolean {
    const compactionSnapshot = this.compactionAutosaveSnapshot;
    this.compactionAutosaveSnapshot = null;
    return isCompactionAutosave(documentBase64, compactionSnapshot);
  }

  private buildCompactedDocument(
    doc: Y.Doc,
    sourceDocumentBase64?: string
  ): CompactedDocument | null {
    const sourceBase64 = sourceDocumentBase64 ?? encodeDocToBase64(doc);
    const beforeSize = sourceBase64.length;

    const currentPlayData = docToJson(doc);
    if (!currentPlayData) {
      return null;
    }

    const resetEpoch = Date.now();
    const compactDoc = jsonToDoc(currentPlayData);
    try {
      setDocResetEpoch(compactDoc, resetEpoch);
      const base64 = encodeDocToBase64(compactDoc);

      return {
        base64,
        sourceBase64,
        sourceGeneration: this.documentGeneration ?? 0,
        beforeSize,
        afterSize: base64.length,
        resetEpoch,
      };
    } finally {
      compactDoc.destroy();
    }
  }

  private async runAutomaticCompaction<T>({
    run,
    onDeferred,
    onDisabled,
  }: AutomaticCompactionOptions<T>): Promise<T | null> {
    const admission = await this.circuitBreaker.getCompactionAdmission();
    if (admission.kind === "defer") {
      await onDeferred(admission.retryAt);
      return null;
    }
    if (admission.kind === "disabled") {
      await onDisabled();
      return null;
    }

    await this.circuitBreaker.beginCompactionAttempt();
    try {
      const result = await run();
      await this.circuitBreaker.completeCompactionAttempt();
      return result;
    } catch (error) {
      // A caught exception proves the isolate survived. Only work that vanishes
      // mid-flight is evidence of an OOM, so observed failures do not advance
      // the compaction failure counter.
      await this.circuitBreaker.completeCompactionAttempt();
      throw error;
    }
  }

  private async getPersistedDocumentBase64(): Promise<string | null> {
    const { data, error } = await supabase
      .from(parseDocumentsTable(env.DOCUMENTS_TABLE))
      .select("document")
      .eq("name", this.name)
      .maybeSingle();

    if (error) {
      throw new Error(error.message);
    }

    return typeof data?.document === "string" ? data.document : null;
  }

  async saveLiveDocument(): Promise<boolean> {
    return this.persistLiveDocument({ allowCompaction: false });
  }

  private async saveDocumentBase64Now(
    documentBase64: string,
    options: SaveDocumentOptions = {}
  ): Promise<void> {
    this.assertDocumentSaveAllowed(options);

    const { data, error } = await supabase
      .from(parseDocumentsTable(env.DOCUMENTS_TABLE))
      .upsert(
        {
          name: this.name,
          document: documentBase64,
        },
        { onConflict: "name" }
      )
      .select(DOCUMENT_VERSION_COLUMN)
      .single();

    if (error) {
      throw new Error(error.message);
    }

    this.markDocumentPersisted(documentBase64);
    await this.updateDocumentCopy(documentBase64, data.version);
  }

  // The copy only makes waking faster. The database already has the document,
  // so a failure here must not turn a finished save or load into a failed one.
  private async updateDocumentCopy(
    documentBase64: string,
    version: string
  ): Promise<void> {
    try {
      await new RoomDocumentCopy(this.ctx.storage).write(
        documentBase64,
        version
      );
    } catch (error) {
      console.warn(
        `[PartyServer] Could not update the stored document copy for room=${this.name}: ${getErrorMessage(error)}`
      );
    }
  }

  // An error or a slow answer only means the document gets downloaded. It must
  // not use up the download's own time and retries.
  private async findCurrentDocumentCopy(): Promise<CopiedDocumentRow | null> {
    const timeoutMs = this.getDocumentCopyLookupTimeoutMs();
    try {
      return await withTimeout(
        (signal) => this.readCurrentDocumentCopy(signal),
        {
          timeoutMs,
          errorMessage: `Document copy lookup timed out after ${timeoutMs}ms`,
        }
      );
    } catch (error) {
      console.warn(
        `[PartyServer] Could not use the stored document copy for room=${this.name}, downloading instead: ${getErrorMessage(error)}`
      );
      return null;
    }
  }

  // Returns the stored copy when the database still has the version it was made
  // from, and null when the document has to be downloaded. The row's protocol
  // version comes along, because a copy says nothing about which protocol owns
  // the room.
  private async readCurrentDocumentCopy(
    signal: AbortSignal
  ): Promise<CopiedDocumentRow | null> {
    const copy = new RoomDocumentCopy(this.ctx.storage);
    const version = await copy.getVersion();
    if (version === null) return null;

    const [row, documentBase64] = await Promise.all([
      supabase
        .from(parseDocumentsTable(env.DOCUMENTS_TABLE))
        .select(`${DOCUMENT_VERSION_COLUMN}, protocol_version`)
        .eq("name", this.name)
        .abortSignal(signal)
        .maybeSingle(),
      copy.read(),
    ]);
    if (row.error) throw new Error(row.error.message);
    if (row.data?.version !== version || documentBase64 === null) return null;
    return {
      document: documentBase64,
      protocol_version: row.data.protocol_version,
    };
  }

  private assertDocumentSaveAllowed(options: SaveDocumentOptions): void {
    const operation = options.operation ?? "shared-data";
    const state = this.roomState();

    if (operation !== "quarantine-repair") {
      this.circuitBreaker.assertNotQuarantined("persist document");
    }
    const stateAllowsSave =
      !this.migratedReadOnly &&
      (operation === "quarantine-repair" ||
        state === "ready" ||
        (operation === "reset" && state === "save-paused"));
    if (!stateAllowsSave) {
      throw new Error(
        `Cannot persist document while room state is ${state} (operation=${operation})`
      );
    }
  }

  private async commitCompactedDocument({
    compactedDocument,
    validatePersistedSource = true,
    beforeCommit,
    afterReplace,
  }: CommitCompactedDocumentOptions): Promise<boolean> {
    this.documentChangesDroppedWhileSavesPaused = 0;
    try {
      if (
        (this.documentGeneration ?? 0) !== compactedDocument.sourceGeneration
      ) {
        console.warn(
          `[PartyServer] Compaction skipped for room=${this.name}: live document changed while the candidate was built`
        );
        await this.persistLiveDocumentNow({ allowCompaction: false });
        return false;
      }

      // Read the saved copy while the room still takes edits. An edit that
      // lands during the read bumps the generation and skips the commit below,
      // so it gets saved instead of dropped.
      if (validatePersistedSource) {
        const persistedDocumentBase64 = await this.getPersistedDocumentBase64();
        const sourceContainsPersistedDocument =
          persistedDocumentBase64 !== null &&
          documentContainsSnapshot(
            compactedDocument.sourceBase64,
            persistedDocumentBase64
          );
        const commitDecision = getCompactionCommitDecision({
          sourceDocumentBase64: compactedDocument.sourceBase64,
          persistedDocumentBase64,
          sourceContainsPersistedDocument,
        });

        if (commitDecision.kind === "persist-live-document") {
          console.warn(
            `[PartyServer] Compaction skipped for room=${this.name}: persisted document no longer matches compacted source; saving live document first`
          );
          await this.persistLiveDocumentNow({ allowCompaction: false });
          return false;
        }

        if (commitDecision.kind === "skip-compaction") {
          console.warn(
            `[PartyServer] Compaction skipped for room=${this.name}: persisted document has updates missing from live source`
          );
          return false;
        }
      }

      if (
        (this.documentGeneration ?? 0) !== compactedDocument.sourceGeneration
      ) {
        console.warn(
          `[PartyServer] Compaction skipped for room=${this.name}: live document changed during validation`
        );
        await this.persistLiveDocumentNow({ allowCompaction: false });
        return false;
      }

      // From here until the swap the room ignores socket edits, and the reset
      // that follows makes every client reload, so anything sent in this
      // window is lost. Keep it to the commit writes alone.
      this.documentMaintenanceInProgress = true;
      try {
        if (beforeCommit && !(await beforeCommit())) {
          return false;
        }

        await this.saveDocumentBase64Now(compactedDocument.base64, {
          operation: "reset",
        });
        await this.setResetEpoch(compactedDocument.resetEpoch);

        if (
          (this.documentGeneration ?? 0) !== compactedDocument.sourceGeneration
        ) {
          console.warn(
            `[PartyServer] Compaction replaced server-side changes made during the commit: room=${this.name}`
          );
        }
        this.compactionAutosaveSnapshot = compactedDocument.base64;
        replaceDocFromSnapshot(this.document, compactedDocument.base64);
        try {
          await afterReplace?.();
        } catch (error) {
          console.error(
            `[PartyServer] Compaction post-commit cleanup failed for room=${this.name}:`,
            error
          );
        }
        return true;
      } finally {
        this.documentMaintenanceInProgress = false;
      }
    } catch (error) {
      this.compactionAutosaveSnapshot = null;
      throw error;
    } finally {
      if (this.documentChangesDroppedWhileSavesPaused > 0) {
        console.warn(
          `[PartyServer] Dropped socket edits while compaction paused saves: room=${this.name}, ` +
            `messages=${this.documentChangesDroppedWhileSavesPaused}`
        );
      }
      this.documentChangesDroppedWhileSavesPaused = 0;
    }
  }

  async getResetEpoch(): Promise<number | null> {
    if (this.cachedResetEpoch !== undefined) {
      return this.cachedResetEpoch;
    }

    const value = await this.ctx.storage.get(STORAGE_KEYS.resetEpoch);
    this.cachedResetEpoch = typeof value === "number" ? value : null;
    return this.cachedResetEpoch;
  }

  async setResetEpoch(epoch: number): Promise<void> {
    this.cachedResetEpoch = epoch;
    try {
      await this.ctx.storage.put(STORAGE_KEYS.resetEpoch, epoch);
    } catch (error) {
      this.cachedResetEpoch = undefined;
      throw error;
    }
  }

  private setConnectionAcceptedResetEpoch(
    connection: Party.Connection,
    resetEpoch: number | null
  ): void {
    const resetConnection =
      connection as Party.Connection<PartyServerConnectionState>;
    resetConnection.setState((previousState) => {
      const state =
        previousState && typeof previousState === "object" ? previousState : {};
      return {
        ...(state as Record<string, unknown>),
        [ACCEPTED_RESET_EPOCH_STATE_KEY]: resetEpoch,
      };
    });
  }

  private getConnectionAdmission(
    connection: Party.Connection
  ): ConnectionAdmission | null {
    const state = (connection as Party.Connection<PartyServerConnectionState>)
      .state;
    const value = state?.[CONNECTION_ADMISSION_STATE_KEY];
    return value === "pending" || value === "held" ? value : null;
  }

  private setConnectionAdmission(
    connection: Party.Connection,
    admission: ConnectionAdmission | null
  ): void {
    const admissionConnection =
      connection as Party.Connection<PartyServerConnectionState>;
    admissionConnection.setState((previousState) => {
      const state =
        previousState && typeof previousState === "object" ? previousState : {};
      const { [CONNECTION_ADMISSION_STATE_KEY]: _previous, ...rest } =
        state as PartyServerConnectionState;
      return admission === null
        ? rest
        : { ...rest, [CONNECTION_ADMISSION_STATE_KEY]: admission };
    });
  }

  private holdConnection(
    connection: Party.Connection,
    resetEpoch: number
  ): void {
    this.pendingConnectionUrls.delete(connection.id);
    this.setConnectionAdmission(connection, "held");
    this.sendCustomMessage(connection, this.getRoomResetMessage(resetEpoch));
  }

  private getConnectionAcceptedResetEpoch(
    connection: Party.Connection
  ): number | null {
    const state = (connection as Party.Connection<PartyServerConnectionState>)
      .state;
    const value = state?.[ACCEPTED_RESET_EPOCH_STATE_KEY];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  private setConnectionOpenedAt(
    connection: Party.Connection,
    openedAt: number
  ): void {
    const trackedConnection =
      connection as Party.Connection<PartyServerConnectionState>;
    trackedConnection.setState((previousState) => {
      const state =
        previousState && typeof previousState === "object" ? previousState : {};
      return {
        ...(state as Record<string, unknown>),
        [CONNECTION_OPENED_AT_STATE_KEY]: openedAt,
      };
    });
  }

  private getConnectionOpenedAt(
    connection: Party.Connection
  ): number | undefined {
    const state = (connection as Party.Connection<PartyServerConnectionState>)
      .state;
    const value = state?.[CONNECTION_OPENED_AT_STATE_KEY];
    return typeof value === "number" && Number.isFinite(value)
      ? value
      : undefined;
  }

  private async closeConnectionWhileLoadDeferred(
    connection: Party.Connection
  ): Promise<boolean> {
    if (this.documentLoadCompleted) return false;
    const loadDeferred = await this.circuitBreaker.getLoadDeferredResponse();
    if (loadDeferred === null) return false;

    const retryAfterSeconds = loadDeferred.headers.get("retry-after") ?? "1";
    console.warn(
      `[PartyServer] Refusing connection until document hydration recovers: room=${this.name}, ` +
        `connectionId=${connection.id}, retryAfterSeconds=${retryAfterSeconds}`
    );
    connection.close(1013, "Room Loading");
    return true;
  }

  private getRoomResetMessage(resetEpoch: number): string {
    return JSON.stringify({
      type: "room-reset",
      timestamp: resetEpoch,
      resetEpoch,
    });
  }

  private closeConnections(reason: string, code = 4000): number {
    const connections = [...this.getConnections()];
    connections.forEach((conn) => {
      try {
        conn.close(code, reason);
      } catch (error) {
        console.error("[PartyServer] Failed to close connection:", error);
      }
    });
    return connections.length;
  }

  private async createResetEpoch(): Promise<number> {
    const storedEpoch = await this.getResetEpoch();
    return resolveRoomResetEpoch({
      snapshotEpoch: null,
      storedEpoch,
      bumpEpoch: true,
      now: Date.now(),
    });
  }

  /**
   * Determine whether a candidate epoch (from a doc, client, or bridge message)
   * is stale relative to the authoritative epoch stored in room storage.
   *
   * When we perform a hard reset or raw restore, we bump the room's
   * `resetEpoch`. Every autosave and bridge request checks that the data it is
   * about to persist is tagged with the same epoch so that stale PartyKit
   * instances (which might still hold the pre-reset Y.Doc in memory) cannot
   * overwrite the clean snapshot. Without this guard, autosave from a hibernated
   * worker could reintroduce the old, bloated state even if no clients are
   * connected.
   */
  private isEpochStale(
    candidateEpoch: number | null,
    serverEpoch: number | null
  ): boolean {
    return isResetEpochStale(candidateEpoch, serverEpoch);
  }

  /**
   * Restore the room's Y.Doc from a base64 snapshot.
   * This is used for restore-raw-document and force-reload-live operations.
   *
   * Steps:
   * 1. Lock autosave
   * 2. Save snapshot to database
   * 3. Replace live doc with snapshot
   * 4. Set resetEpoch
   * 5. Broadcast room-reset signal
   * 6. Close all connections
   * 7. Flush microtasks and release lock
   *
   * @param snapshotBase64 Base64-encoded Y.Doc snapshot
   * @returns Object with documentSize and resetEpoch
   */
  async restoreFromSnapshot(
    snapshotBase64: string,
    options?: {
      bumpEpoch?: boolean;
      allowQuarantined?: boolean;
      connectionCloseReason?: string;
      completeHydration?: boolean;
    }
  ): Promise<{
    documentSize: number;
    resetEpoch: number;
    closedConnections: number;
  }> {
    return this.runDocumentWrite(() =>
      this.restoreFromSnapshotNow(snapshotBase64, options)
    );
  }

  private async restoreFromSnapshotNow(
    snapshotBase64: string,
    options?: {
      bumpEpoch?: boolean;
      allowQuarantined?: boolean;
      connectionCloseReason?: string;
      completeHydration?: boolean;
    }
  ): Promise<{
    documentSize: number;
    resetEpoch: number;
    closedConnections: number;
  }> {
    // Restoring an operator-supplied snapshot is the one write a quarantined
    // room legitimately accepts, because it is how an oversized document gets
    // repaired. Callers opt in explicitly so no other path inherits it.
    if (!options?.allowQuarantined) {
      this.circuitBreaker.assertNotQuarantined("restore a snapshot");
    }

    const roomId = this.name;
    console.log(`[Restore Snapshot] Starting for room: ${roomId}`);

    const savesWerePaused = this.documentMaintenanceInProgress;
    this.documentMaintenanceInProgress = true;
    let committedSnapshotRequiresReload = savesWerePaused;

    try {
      // Decode snapshot to Y.Doc so we can ensure metadata is present
      const snapshotDoc = new Y.Doc();
      let resetEpoch: number;
      let updatedBase64: string;
      try {
        Y.applyUpdate(
          snapshotDoc,
          new Uint8Array(Buffer.from(snapshotBase64, "base64"))
        );

        const storedEpoch = await this.getResetEpoch();
        resetEpoch = resolveRoomResetEpoch({
          snapshotEpoch: getDocResetEpoch(snapshotDoc),
          storedEpoch,
          bumpEpoch: Boolean(options?.bumpEpoch),
          now: Date.now(),
        });
        setDocResetEpoch(snapshotDoc, resetEpoch);
        updatedBase64 = encodeDocToBase64(snapshotDoc);
      } finally {
        snapshotDoc.destroy();
      }
      const documentSize = updatedBase64.length;

      // Save to database
      console.log(`[Restore Snapshot] Saving snapshot to database...`);
      try {
        await this.saveDocumentBase64Now(updatedBase64, {
          operation: options?.allowQuarantined ? "quarantine-repair" : "reset",
        });
      } catch (saveError) {
        console.error(
          `[Restore Snapshot] Database save failed:`,
          getErrorMessage(saveError),
          saveError
        );
        throw new Error(
          `Failed to save snapshot: ${getErrorMessage(saveError)}`
        );
      }
      console.log(`[Restore Snapshot] Successfully saved snapshot to database`);
      // The persisted snapshot is authoritative now. Keep autosave paused until
      // the live document catches up so a later save cannot restore stale state.
      committedSnapshotRequiresReload = true;
      this.committedSnapshotAwaitingLoad = true;

      // Set reset epoch for client detection
      await this.setResetEpoch(resetEpoch);
      console.log(`[Restore Snapshot] Set resetEpoch: ${resetEpoch}`);

      // Broadcast a "room-reset" message to all connected clients
      this.broadcastCustomMessage(this.getRoomResetMessage(resetEpoch));
      console.log(
        `[Restore Snapshot] Broadcasted room-reset signal to all clients`
      );

      // FORCE DISCONNECT: Close all connections
      const closedCount = this.closeConnections(
        options?.connectionCloseReason ?? "Room Restored by Admin"
      );
      console.log(`[Restore Snapshot] Closed ${closedCount} connections`);

      // Flush disconnect work before installing the authoritative snapshot.
      await Promise.resolve();

      // Reload the live server from the snapshot
      console.log(`[Restore Snapshot] Reloading live server from snapshot...`);
      const liveYDoc = this.document;
      replaceDocFromSnapshot(liveYDoc, updatedBase64);
      setDocResetEpoch(liveYDoc, resetEpoch);
      committedSnapshotRequiresReload = false;
      this.committedSnapshotAwaitingLoad = false;
      if (options?.completeHydration !== false) {
        this.markDocumentHydrated();
      }
      console.log(`[Restore Snapshot] Successfully reloaded live server`);

      console.log(
        `[Restore Snapshot] Completed successfully: ${documentSize} bytes`
      );

      return {
        documentSize,
        resetEpoch,
        closedConnections: closedCount,
      };
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;

      console.error(
        `[Restore Snapshot] Failed for room ${roomId}:`,
        errorMessage,
        errorStack || error
      );

      throw error;
    } finally {
      this.documentMaintenanceInProgress = committedSnapshotRequiresReload;
      console.log(
        committedSnapshotRequiresReload
          ? "[Restore Snapshot] Autosave remains paused until the committed snapshot is loaded"
          : "[Restore Snapshot] Autosave re-enabled"
      );
    }
  }

  async commitAdminPlayData(playData: Record<string, any>): Promise<{
    documentSize: number;
    resetEpoch: number;
    closedConnections: number;
  }> {
    return this.runDocumentWrite(() => this.commitAdminPlayDataNow(playData));
  }

  private async commitAdminPlayDataNow(playData: Record<string, any>): Promise<{
    documentSize: number;
    resetEpoch: number;
    closedConnections: number;
  }> {
    const resetEpoch = await this.createResetEpoch();
    const snapshot = createAdminSnapshotFromPlayData(playData, resetEpoch);
    return this.restoreFromSnapshotNow(snapshot.base64, { bumpEpoch: false });
  }

  async mutateAdminPlayData<T>(
    mutate: (playData: Record<string, any>) => AdminPlayDataMutation<T>
  ): Promise<AdminPlayDataMutationResult<T>> {
    return this.runDocumentWrite(async () => {
      const unavailable = this.getSharedDataWriteUnavailableResponse();
      if (unavailable) {
        throw new Error(
          `Cannot mutate admin play data while room state is ${this.roomState()}`
        );
      }

      this.documentMaintenanceInProgress = true;
      try {
        const playData = docToJson(this.document) ?? {};
        const mutation = mutate(playData);
        if (mutation.kind === "skip") {
          return { result: mutation.result, committed: null };
        }
        const committed = await this.commitAdminPlayDataNow(playData);
        return {
          result: mutation.result,
          committed,
        };
      } finally {
        // Release the pause taken above unless a committed snapshot still has
        // to replace the live document.
        this.documentMaintenanceInProgress = this.committedSnapshotAwaitingLoad;
      }
    });
  }

  private async scheduleNextAlarm(): Promise<void> {
    // A quarantined room must not schedule work that wakes it up: every wake is
    // another chance to retry the load that killed the isolate.
    if (this.circuitBreaker.isQuarantined()) {
      await this.circuitBreaker.cancelAlarm();
      return;
    }

    const now = Date.now();
    const subs = await this.getSubscribers();
    const refs = await this.getSharedReferences();
    const maintenanceAlarm = getNextAlarmTime({
      compactAfter: await this.getEmptyRoomCompactAfter(),
      hasBridgeLeases: Boolean(subs.length || refs.length),
      now,
      pruneIntervalMs: DEFAULT_PRUNE_INTERVAL_MS,
    });
    const documentSaveRetry = await this.getDocumentSaveRetry();
    const loadRetryAlarm =
      await this.circuitBreaker.getFailureRetryAfter("load");
    const nextAlarm = [
      maintenanceAlarm,
      documentSaveRetry?.retryAt ?? null,
      loadRetryAlarm,
    ].reduce<number | null>(
      (earliest, candidate) =>
        candidate === null
          ? earliest
          : earliest === null
            ? candidate
            : Math.min(earliest, candidate),
      null
    );

    if (nextAlarm === null) {
      await this.ctx.storage.deleteAlarm?.();
      return;
    }

    const previousAlarm = await this.ctx.storage.getAlarm?.();
    if (shouldSetAlarm({ previousAlarm, nextAlarm, now })) {
      await this.ctx.storage.setAlarm?.(nextAlarm);
    }
  }

  private async scheduleEmptyRoomCompaction(): Promise<void> {
    if (!this.canWriteSharedData()) return;
    if (this.getOpenConnectionCount() !== 0) return;
    if ((await this.circuitBreaker.getCompactionDisabledAt()) !== null) return;

    // Admitting a connection clears the deadline, so an existing future
    // deadline means the room has stayed empty since it was set.
    const now = Date.now();
    const existingCompactAfter = await this.getEmptyRoomCompactAfter();
    if (existingCompactAfter !== null && existingCompactAfter > now) return;

    const compactAfter = now + DEFAULT_EMPTY_ROOM_COMPACT_DELAY_MS;
    await this.setEmptyRoomCompactAfter(compactAfter);
    await this.scheduleNextAlarm();

    console.log(
      `[PartyServer] Empty-room compaction scheduled: room=${this.name}, compactAfter=${compactAfter}`
    );
  }

  async retryAutomaticCompaction() {
    if (!this.canWriteSharedData()) {
      throw new Error(
        "Cannot retry automatic compaction until the room document has loaded and persistence is available"
      );
    }
    if (this.getOpenConnectionCount() !== 0) {
      throw new Error(
        "Cannot retry automatic compaction while the room has active connections"
      );
    }

    const reset = await this.circuitBreaker.clearCompactionFailure();
    await this.clearEmptyRoomCompactAfter();
    await this.compactEmptyRoomDocument();
    return reset;
  }

  // --- Helper: group SharedReferences into storage entries
  private groupRefsToEntries(
    refs: Array<{ domain: string; path: string; elementId: string }>
  ): Array<{ sourceRoomId: string; elementIds: string[] }> {
    const bySource = new Map<string, Set<string>>();
    for (const ref of refs) {
      const srcId = getSourceRoomId(ref.domain, ref.path);
      const set = bySource.get(srcId) ?? new Set<string>();
      set.add(ref.elementId);
      bySource.set(srcId, set);
    }
    return Array.from(bySource.entries()).map(([sourceRoomId, ids]) => ({
      sourceRoomId,
      elementIds: Array.from(ids),
    }));
  }

  // --- Helper: merge and persist sharedReferences entries; returns updated entries and whether changed
  private async mergeAndStoreSharedRefs(
    newEntries: Array<{ sourceRoomId: string; elementIds: string[] }>
  ): Promise<{
    entries: Array<{ sourceRoomId: string; elementIds: string[] }>;
    changed: boolean;
  }> {
    const existing = await this.getSharedReferences();
    const { entries, changed } = mergeSharedReferenceLeases({
      existing,
      requested: newEntries,
      nowIso: new Date().toISOString(),
    });
    if (changed) {
      await this.setSharedReferences(entries);
      await this.scheduleNextAlarm();
      return { entries, changed: true };
    }
    return { entries, changed: false };
  }

  // --- Helper: subscribe to sources and optionally hydrate immediately
  private async subscribeAndHydrate(
    entries: Array<{ sourceRoomId: string; elementIds: string[] }>
  ): Promise<void> {
    const consumerResetEpoch = await this.getResetEpoch();
    const sourceResetEpochByRoom = new Map<string, number | null>();

    // Subscribe and cache allowedIds per source in sharedReferences
    await Promise.all(
      entries.map(async ({ sourceRoomId, elementIds }) => {
        if (!elementIds?.length) return;
        try {
          const sourceRoom = await getServerByName(env.Main, sourceRoomId);
          const subscribeRequest: SubscribeRequest = {
            action: "subscribe",
            consumerRoomId: this.name,
            elementIds,
            consumerResetEpoch,
          };
          const response = await sourceRoom.fetch(
            internalRequest("/subscribe", subscribeRequest)
          );
          if (!response.ok) {
            console.warn(
              `[Bridge] Subscribe request rejected: consumer=${this.name} source=${sourceRoomId} status=${response.status}`
            );
            return;
          }

          const subscribeResponse =
            (await response.json()) as SubscribeResponse;
          sourceResetEpochByRoom.set(
            sourceRoomId,
            typeof subscribeResponse.sourceResetEpoch === "number"
              ? subscribeResponse.sourceResetEpoch
              : null
          );

          if (
            subscribeResponse.subtrees &&
            Object.keys(subscribeResponse.subtrees).length &&
            // Saves may have paused while the subscribe was in flight (a
            // compaction commit). Writing now would be wiped by the swap; the
            // next connection hydrates again.
            this.canWriteSharedData()
          ) {
            this.document.transact(
              () =>
                this.assignPlaySubtrees(
                  this.document,
                  ensureExists(subscribeResponse.subtrees)
                ),
              ORIGIN_S2C
            );
          }
        } catch (error) {
          console.warn(
            `[Bridge] Subscribe and hydrate failed: consumer=${this.name} source=${sourceRoomId}: ${getErrorMessage(error)}`
          );
        }
      })
    );

    if (!sourceResetEpochByRoom.size) return;

    const sharedReferences = await this.getSharedReferences();
    let changed = false;
    const updated = sharedReferences.map((reference) => {
      if (!sourceResetEpochByRoom.has(reference.sourceRoomId)) {
        return reference;
      }

      const sourceResetEpoch = sourceResetEpochByRoom.get(
        reference.sourceRoomId
      );
      if (reference.sourceResetEpoch === sourceResetEpoch) {
        return reference;
      }

      changed = true;
      return {
        ...reference,
        sourceResetEpoch,
      };
    });

    if (changed) {
      await this.setSharedReferences(updated);
    }
  }

  // --- Helper: extract subtrees for a set of elementIds from the play map
  extractPlaySubtrees(
    doc: Y.Doc,
    elementIds: Set<string>
  ): Record<string, Record<string, any>> {
    const result: Record<string, Record<string, any>> = {};
    if (elementIds.size === 0) return result;
    // SyncedStore keeps play data in the root "play" Y.Map (tag -> Y.Map of
    // element id -> value), so only the requested ids are looked up in each tag.
    const playY = doc.getMap<unknown>("play");
    playY.forEach((tagMap, tag) => {
      if (!(tagMap instanceof Y.Map)) return;
      const outForTag: Record<string, any> = {};
      let found = false;
      for (const elementId of elementIds) {
        if (!tagMap.has(elementId)) continue;
        const val = tagMap.get(elementId);
        // Prefer toJSON to get plain values
        outForTag[elementId] =
          typeof val?.toJSON === "function" ? val.toJSON() : val;
        found = true;
      }
      if (found) {
        result[tag] = outForTag;
      }
    });
    return result;
  }

  // --- Helper: assign subtrees into doc.play[tag][elementId] (replace semantics)
  assignPlaySubtrees(
    doc: Y.Doc,
    subtrees: Record<string, Record<string, any>>
  ): void {
    const store = syncedStore<{ play: Record<string, any> }>({ play: {} }, doc);
    Object.entries(subtrees).forEach(([tag, elements]) => {
      // Ensure tag map exists
      // @ts-ignore
      store.play[tag] ??= {};
      Object.entries(elements).forEach(([elementId, data]) => {
        const tagObj = store.play[tag];
        const exists = Object.prototype.hasOwnProperty.call(tagObj, elementId);
        if (!exists) {
          // First time create to establish types
          tagObj[elementId] = data;
          return;
        }
        // In-place mutate existing proxy so observers remain attached
        const proxy = tagObj[elementId];
        // Equality guard to reduce redundant writes
        try {
          const yExisting = getYjsValue(proxy);
          const existingPlain =
            yExisting && typeof yExisting.toJSON === "function"
              ? yExisting.toJSON()
              : proxy;
          const same =
            JSON.stringify(existingPlain ?? null) ===
            JSON.stringify(data ?? null);
          if (same) return;
        } catch {}
        if (proxy && typeof proxy === "object") {
          deepReplaceIntoProxy(proxy, data);
        } else {
          tagObj[elementId] = data;
        }
      });
    });
  }

  override async onCustomMessage(
    sender: Party.Connection<unknown>,
    message: string
  ): Promise<void> {
    if (typeof message !== "string") return;

    let parsed: any;
    try {
      parsed = JSON.parse(message);
    } catch {
      // Non-JSON custom messages are relayed to everyone unchanged.
      this.broadcastCustomMessage(message);
      return;
    }

    const messageType =
      parsed !== null && typeof parsed === "object" ? parsed.type : undefined;
    try {
      if (messageType === "add-shared-reference") {
        if (!this.canWriteSharedData()) {
          console.warn(
            `[Bridge] Ignoring add-shared-reference for room ${this.name}: document hydration or persistence unavailable.`
          );
          return;
        }
        // Handle dynamic addition of shared reference
        // TODO: this MIGHT still has some data inconsistencies when a source renders a dynamic element and changes it and then when we add the shared reference, it doesn't get the updated data
        await this.handleAddSharedReference(parsed.reference);
      } else if (messageType === "export-permissions") {
        // Handle individual permission requests
        await this.handleExportPermissions(parsed.elementIds, sender);
      } else if (messageType === "register-shared-element") {
        if (!this.canWriteSharedData()) {
          console.warn(
            `[Bridge] Ignoring register-shared-element for room ${this.name}: document hydration or persistence unavailable.`
          );
          return;
        }
        // Handle dynamic registration of shared source element
        // TODO: this still has some data inconsistencies when a consumer renders a dynamic element and changes it and then when we register the shared element, it doesn't get the updated data
        await this.handleRegisterSharedElement(parsed.element);
      } else if (
        messageType === "room-reset" ||
        messageType === "reset-epoch"
      ) {
        // Only the server may announce resets. Relaying one from a client
        // would let any visitor reload or disconnect everyone else's page.
        console.warn(
          `[PartyServer] Ignoring ${messageType} sent by a client in room ${this.name}.`
        );
      } else {
        // Broadcast other messages normally
        this.broadcastCustomMessage(message);
      }
    } catch (error) {
      // Control messages are never relayed to other clients, even when their
      // handler fails.
      console.warn(
        `[Bridge] Control message failed for room ${this.name}: type=${String(messageType)}: ${getErrorMessage(error)}`
      );
    }
  }

  private async handleAddSharedReference(reference: {
    domain: string;
    path: string;
    elementId: string;
  }): Promise<void> {
    if (!reference?.domain || !reference?.path || !reference?.elementId) return;

    const sourceRoomId = getSourceRoomId(reference.domain, reference.path);
    const { entries, changed } = await this.mergeAndStoreSharedRefs([
      { sourceRoomId, elementIds: [reference.elementId] },
    ]);
    if (changed) await this.subscribeAndHydrate(entries);
  }

  private async handleExportPermissions(
    elementIds: string[],
    sender: Party.Connection<unknown>
  ): Promise<void> {
    const perms = await this.getSharedPermissions();
    const filtered: Record<string, SharedElementPermissions> = {};

    for (const id of elementIds) {
      const permission = getSharedElementPermission(perms, id);
      if (permission) filtered[id] = permission;
    }

    // This room only stores permissions for its own shared elements. For
    // elements it reads from other pages, ask the page that shares them.
    const references = await this.getSharedReferences();
    await Promise.all(
      references.map(async (reference) => {
        const requestedIds = reference.elementIds.filter((id) =>
          elementIds.includes(id)
        );
        if (!requestedIds.length) return;
        try {
          const sourceRoom = await getServerByName(
            env.Main,
            reference.sourceRoomId
          );
          const request: ExportPermissionsRequest = {
            action: "export-permissions",
            elementIds: requestedIds,
          };
          const response = await sourceRoom.fetch(
            internalRequest("/permissions", request)
          );
          if (!response.ok) return;
          const { permissions } =
            (await response.json()) as ExportPermissionsResponse;
          Object.assign(filtered, permissions);
        } catch (error) {
          console.warn(
            `[Bridge] Permission request failed: consumer=${this.name} source=${reference.sourceRoomId}: ${getErrorMessage(error)}`
          );
        }
      })
    );

    // Send permissions back to the requesting client
    this.sendCustomMessage(sender, JSON.stringify({ permissions: filtered }));
  }

  private async handleRegisterSharedElement(element: {
    elementId: string;
    permissions: SharedElementPermissions;
    path?: string;
  }): Promise<void> {
    if (!element || !element.elementId) return;

    const { accepted } = await this.updateSharedPermissions(
      (existing, maxEntries) =>
        setSharedElementPermission(existing, element, maxEntries)
    );
    // A refused registration stores no permission, so consumers could not
    // write it; fanning it out would hand them state that never updates.
    if (!accepted) return;

    // If new shared element just registered, proactively fanout to subscribers who requested it
    try {
      const yDoc = this.document;
      const play = yDoc.getMap("play") as Y.Map<any>;
      // Find the tag containing this elementId
      let subtreesForNew: Record<string, Record<string, any>> | null = null;
      play.forEach((tagMap: any, tag: string) => {
        if (!(tagMap instanceof Y.Map)) return;
        if (tagMap.has(element.elementId)) {
          const val = tagMap.get(element.elementId);
          const plain = typeof val?.toJSON === "function" ? val.toJSON() : val;
          subtreesForNew = { [tag]: { [element.elementId]: plain } };
        }
      });
      if (subtreesForNew === null) return;

      const subscribers = await this.pruneBridgeLeases();
      if (!subscribers.length) return;
      await Promise.all(
        subscribers.map(
          async ({ consumerRoomId, elementIds, consumerResetEpoch }) => {
            if (!elementIds || !elementIds.includes(element.elementId)) return;
            await this.sendBridgeApply(consumerRoomId, {
              action: "apply-subtrees-immediate",
              subtrees: ensureExists(subtreesForNew),
              sender: this.name,
              originKind: "source",
              resetEpoch: getBridgeApplyTargetResetEpoch({
                originKind: "source",
                consumerResetEpoch,
              }),
            });
          }
        )
      );
    } catch (error) {
      console.warn(
        `[Bridge] Shared element fanout failed: source=${this.name} elementId=${element.elementId}: ${getErrorMessage(error)}`
      );
    }
  }

  // Counts joined sockets. Pending and held ones are excluded like everywhere
  // else, so a held stale client never blocks a fresh one.
  private closeConnectionIfRoomFull(connection: Party.Connection): boolean {
    const maxConnections = readPositiveNumberEnv(
      "MAX_CONNECTIONS_PER_ROOM",
      DEFAULT_MAX_CONNECTIONS_PER_ROOM
    );
    const openConnections = countOtherConnections(
      this.getConnections(),
      connection
    );
    if (!isRoomAtConnectionLimit(openConnections, maxConnections)) {
      return false;
    }
    // A flood would log once per refused socket; once a minute is enough.
    const now = Date.now();
    if (now - (this.lastRoomFullWarningAt ?? 0) >= 60_000) {
      this.lastRoomFullWarningAt = now;
      console.warn(
        `[ServerLimits] Room full (PartyServer), refusing connections: room=${this.name}, ` +
          `connectionId=${connection.id}, open=${openConnections}, max=${maxConnections}`
      );
    }
    connection.close(ROOM_FULL_CLOSE_CODE, ROOM_FULL_CLOSE_REASON);
    return true;
  }

  override async onConnect(
    connection: Party.Connection,
    ctx: Party.ConnectionContext
  ) {
    if (this.closeConnectionIfRoomFull(connection)) return;

    this.setConnectionOpenedAt(connection, Date.now());

    if (await this.closeConnectionWhileLoadDeferred(connection)) return;

    await this.waitForEmptyRoomCompaction();

    const url = new URL(ctx.request.url);
    const connectionId = connection.id;

    const clientResetEpoch = parseClientResetEpoch(
      url.searchParams.get("clientResetEpoch")
    );
    const needsDocument = url.searchParams.get("needsDocument") === "1";
    let serverResetEpoch: number | null;

    try {
      serverResetEpoch = await this.getResetEpoch();
    } catch (error) {
      console.warn(
        `[PartyServer] Failed to check reset epoch on connect (connectionId=${connectionId}):`,
        error
      );
      serverResetEpoch = null;
    }

    if (
      serverResetEpoch !== null &&
      this.isEpochStale(clientResetEpoch, serverResetEpoch)
    ) {
      // The socket stays open; its first sync message decides whether it is
      // admitted or held (see getHeldConnectionMessageDecision).
      this.setConnectionAdmission(connection, "pending");
      this.pendingConnectionUrls.set(connectionId, ctx.request.url);
      // Still pending even if it says it has nothing: another tab can hand it
      // old history before its first message.
      if (needsDocument) {
        this.sendDocumentOnConnect(connection, serverResetEpoch);
      }
      return;
    }

    await this.admitConnection(connection, ctx, serverResetEpoch);
    if (needsDocument) {
      this.sendDocumentOnConnect(connection, serverResetEpoch);
    }
  }

  // A client that says it has nothing gets the document with the connection,
  // rather than a round trip later when its request for it arrives.
  private sendDocumentOnConnect(
    connection: Party.Connection,
    resetEpoch: number | null
  ): void {
    // A reset sets the new epoch before it replaces the live document, so the
    // two may not match right now. The client's own request gets the answer.
    if (this.documentMaintenanceInProgress) return;

    // Kept with the socket so it survives hibernation.
    const documentConnection =
      connection as Party.Connection<PartyServerConnectionState>;
    documentConnection.setState((previousState) => ({
      ...previousState,
      [SENT_DOCUMENT_RESET_EPOCH_STATE_KEY]: resetEpoch,
    }));
    connection.send(
      createSyncStep2Message(Y.encodeStateAsUpdate(this.document))
    );
    this.sentDocumentOnConnect.set(
      connection.id,
      Y.encodeStateVector(this.document)
    );
  }

  // True when the room was reset after this connection was sent the document.
  // Its first sync message can still look empty, because the client may have
  // encoded it before that document arrived.
  private wasSentDocumentBeforeReset(
    connection: Party.Connection,
    serverResetEpoch: number | null
  ): boolean {
    const sentResetEpoch = (
      connection as Party.Connection<PartyServerConnectionState>
    ).state?.[SENT_DOCUMENT_RESET_EPOCH_STATE_KEY];
    return (
      sentResetEpoch !== undefined &&
      this.isEpochStale(sentResetEpoch, serverResetEpoch)
    );
  }

  // Answers a client's request for the document when it was already sent one.
  // Returns true when the request was answered here.
  private answerWithChangesSinceConnect(
    connection: Party.Connection,
    message: Party.WSMessage,
    wasPending: boolean
  ): boolean {
    const sentAt = this.sentDocumentOnConnect.get(connection.id);
    if (sentAt === undefined) return false;
    const stateVectorSize = readSyncStep1StateVectorSize(message);
    if (stateVectorSize === null) return false;

    this.sentDocumentOnConnect.delete(connection.id);
    if (stateVectorSize !== 0) return false;
    // A pending connection was left out of every broadcast since.
    if (wasPending) {
      connection.send(
        createSyncStep2Message(Y.encodeStateAsUpdate(this.document, sentAt))
      );
    }
    return true;
  }

  // Resolves a pending connection from its first message. Returns true when
  // the message was consumed here and must not reach the Yjs handler.
  private async resolvePendingConnection(
    connection: Party.Connection,
    message: Party.WSMessage
  ): Promise<boolean> {
    const decision = getHeldConnectionMessageDecision(message);
    if (decision === "wait") return true;

    const serverResetEpoch = await this.getResetEpoch();
    if (
      decision === "reject" ||
      this.wasSentDocumentBeforeReset(connection, serverResetEpoch)
    ) {
      if (serverResetEpoch === null) {
        throw new Error(
          `[PartyServer] Pending connection ${connection.id} has no room reset epoch to hold it against`
        );
      }
      console.log(
        `[PartyServer] Holding stale client with document history: room=${this.name}, connectionId=${connection.id}, epoch=${serverResetEpoch}`
      );
      this.holdConnection(connection, serverResetEpoch);
      return true;
    }

    const requestUrl = this.pendingConnectionUrls.get(connection.id);
    this.pendingConnectionUrls.delete(connection.id);
    if (requestUrl === undefined) {
      console.warn(
        `[PartyServer] Admitting pending connection without its request URL (lost to hibernation): room=${this.name}, connectionId=${connection.id}`
      );
    }
    this.setConnectionAdmission(connection, null);
    const admissionUrl = requestUrl ?? `https://playhtml.invalid/parties/main/${this.name}`;
    await this.admitConnection(
      connection,
      { request: new Request(admissionUrl) },
      serverResetEpoch
    );
    if (serverResetEpoch !== null) {
      this.sendCustomMessage(
        connection,
        getResetEpochNoticeMessage(serverResetEpoch)
      );
    }
    return false;
  }

  private async admitConnection(
    connection: Party.Connection,
    ctx: Party.ConnectionContext,
    serverResetEpoch: number | null
  ): Promise<void> {
    this.setConnectionAcceptedResetEpoch(connection, serverResetEpoch);

    await this.clearEmptyRoomCompactAfter();

    // Opportunistically schedule an alarm if bridge leases or compaction need one
    await this.scheduleNextAlarm();

    // Parse shared references from the connecting client (for consumer rooms)
    // Parse from the WebSocket request URL
    const sharedReferences = parseSharedReferencesFromUrl(ctx.request.url);

    // Persist consumer interest mapping for later pulls/mirroring only after
    // the room has loaded. Transient rooms remain awareness-only.
    if (this.canWriteSharedData() && sharedReferences.length) {
      const entries = this.groupRefsToEntries(sharedReferences);
      const { entries: merged } = await this.mergeAndStoreSharedRefs(entries);
      await this.subscribeAndHydrate(merged);
    }

    // Persist source-declared permissions. The connecting page's declaration
    // replaces the room's whole map, because the server cannot tell the site
    // owner's page from any other client. Known limitation: a page that
    // declares only some elements, or a stale or hostile client, drops or
    // changes the other elements' entries, including ones registered at
    // runtime with register-shared-element.
    const sharedElements = parseSharedElementsFromUrl(ctx.request.url);
    if (this.canWriteSharedData() && sharedElements.length) {
      await this.updateSharedPermissions((existing, maxEntries) =>
        replaceSharedElementPermissions(existing, sharedElements, maxEntries)
      );
    }

    await super.onConnect(connection, ctx);
  }

  override async onMessage(
    connection: Party.Connection,
    message: Party.WSMessage
  ): Promise<void> {
    if (await this.closeConnectionWhileLoadDeferred(connection)) return;

    const admission = this.getConnectionAdmission(connection);
    if (admission === "held") return;
    if (
      admission === "pending" &&
      (await this.resolvePendingConnection(connection, message))
    ) {
      return;
    }

    const limitResult = this.checkConnectionMessageRate(connection);
    if (limitResult.violation) {
      console.warn(
        `[ServerLimits] Closing connection for ${limitResult.violation.kind}: room=${this.name}, ` +
          `connectionId=${connection.id}, ` +
          `documentBytes=${this.lastKnownDocumentBytes}`
      );
      connection.close(
        limitResult.violation.closeCode,
        limitResult.violation.reason
      );
      return;
    }

    // Counted before the epoch check: once the commit stores the new epoch,
    // edits from open sockets are held instead, and are just as lost.
    if (
      this.documentMaintenanceInProgress &&
      isDocumentChangeMessage(message)
    ) {
      this.documentChangesDroppedWhileSavesPaused += 1;
    }

    const serverResetEpoch = await this.getResetEpoch();
    const connectionResetEpoch =
      this.getConnectionAcceptedResetEpoch(connection);

    // A reset can happen while an accepted socket is still closing. Reject
    // messages from sockets accepted under earlier history before y-partyserver
    // can merge them into the compacted Y.Doc.
    if (
      serverResetEpoch !== null &&
      this.isEpochStale(connectionResetEpoch, serverResetEpoch)
    ) {
      console.warn(
        `[PartyServer] Holding socket accepted before a reset: connectionId=${connection.id}, accepted=${connectionResetEpoch}, server=${serverResetEpoch}`
      );
      this.holdConnection(connection, serverResetEpoch);
      return;
    }

    if (
      this.answerWithChangesSinceConnect(
        connection,
        message,
        admission === "pending"
      )
    ) {
      return;
    }

    await super.onMessage(connection, message);
  }

  override async onClose(
    connection: Party.Connection,
    code: number,
    reason: string,
    wasClean: boolean
  ): Promise<void> {
    const closeDiagnostic = getConnectionCloseDiagnostic({
      roomName: this.name,
      connectionId: connection.id,
      code,
      reason,
      wasClean,
      openedAt: this.getConnectionOpenedAt(connection),
    });
    if (closeDiagnostic) {
      console.warn(closeDiagnostic);
    }

    this.sentDocumentOnConnect.delete(connection.id);

    try {
      await super.onClose(connection, code, reason, wasClean);
    } catch (error) {
      console.error(
        `[PartyServer] super.onClose failed: room=${this.name} connection=${connection.id} ` +
          `code=${code} reason=${JSON.stringify(reason)} wasClean=${wasClean}`,
        error
      );
      throw error;
    }

    // Pending and held connections never joined the room, so their close
    // cannot empty it.
    if (this.getConnectionAdmission(connection) !== null) {
      this.pendingConnectionUrls.delete(connection.id);
      return;
    }

    try {
      await this.scheduleEmptyRoomCompaction();
    } catch (error) {
      console.error(
        `[PartyServer] Empty-room compaction scheduling failed after close: room=${this.name} connection=${connection.id}`,
        error
      );
    }
  }

  // Benign disconnect errors thrown by the Cloudflare runtime when a client's
  // underlying TCP connection is dropped before the WebSocket close handshake
  // completes (mobile network hiccups, tab closes, SIGINT during dev). The
  // protocol is self-healing — the client reconnects and Yjs catches up — so
  // these don't need to reach our production telemetry. Real errors still log.
  private static readonly BENIGN_CONNECTION_ERROR_PATTERNS = [
    "Network connection lost",
    "WebSocket is not connected",
    "WebSocket is closed",
  ];

  override onError(connection: Party.Connection, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const isBenign = PartyServer.BENIGN_CONNECTION_ERROR_PATTERNS.some((p) =>
      message.includes(p)
    );
    if (isBenign) {
      // Swallow — not useful signal for Cloudflare log monitoring.
      return;
    }
    console.error(
      `[PartyServer] onError connection=${connection.id} room=${this.name}:`,
      error
    );
  }

  /**
   * Hydration itself. The decision about WHETHER to hydrate lives in onStart(),
   * which is the only hook that runs before the platform initializes the room on
   * every entry path. Reaching this method means that decision said yes.
   *
   * onLoad is still reachable directly (y-partyserver calls it from onStart), so
   * the quarantine check is repeated here as a cheap safety net.
   */
  override async onLoad(): Promise<void> {
    this.documentLoadCompleted = false;
    this.migratedReadOnly = false;
    await this.circuitBreaker.loadStoredQuarantine();
    if (this.circuitBreaker.isQuarantined()) {
      await this.circuitBreaker.enterQuarantineRuntimeState();
      return;
    }

    if (this.circuitBreaker.isLoadDeferred()) return;

    await this.runDocumentWrite(() => this.loadDocument());
  }

  private async loadDocument(): Promise<void> {
    // Durable BEFORE the risky work: if hydration kills the isolate, this
    // increment survives and the next start counts it.
    const loadAttempts = await this.circuitBreaker.beginRiskyOperation("load");

    // Skipped after a failed load, in case the copy is what failed.
    const copiedDocument =
      loadAttempts === 1 ? await this.findCurrentDocumentCopy() : null;

    // Otherwise load the document from Supabase, with its full time and retries
    const timeoutMs = this.getSupabaseLoadTimeoutMs();
    const attempts = this.getSupabaseLoadAttempts();
    const retryDelayMs = this.getSupabaseLoadRetryDelayMs();
    const loadStartedAt = Date.now();
    let successfulAttempt = 1;
    let successfulAttemptElapsedMs = 0;
    let downloadedVersion: string | null = null;
    const downloadDocument = () =>
      retryWithinTimeout(
        async (signal, attempt) => {
          const attemptStartedAt = Date.now();
          successfulAttempt = attempt;
          const queryResult = await supabase
            .from(parseDocumentsTable(env.DOCUMENTS_TABLE))
            .select(`document, protocol_version, ${DOCUMENT_VERSION_COLUMN}`)
            .eq("name", this.name)
            .abortSignal(signal)
            .maybeSingle();
          successfulAttemptElapsedMs = Date.now() - attemptStartedAt;
          if (queryResult.error) {
            throw new Error(queryResult.error.message);
          }
          if (queryResult.data) {
            downloadedVersion = queryResult.data.version;
          }
          return { data: queryResult.data };
        },
        {
          attempts,
          timeoutMs,
          retryDelayMs,
          errorMessage: `Supabase document load timed out after ${timeoutMs}ms`,
          onRetry: ({ attempt, elapsedMs, retryAfterMs, error }) => {
            const timing = elapsedMs >= 1000 ? ` after ${elapsedMs}ms` : "";
            console.warn(
              `[PartyServer] Supabase document load attempt ${attempt}/${attempts} failed${timing} for room=${this.name}; ` +
                `retrying in ${retryAfterMs}ms: ${getErrorMessage(error)}`
            );
          },
        }
      ).catch((error) => {
        this.enterTransientPersistenceMode(error);
        return null;
      });
    const result =
      copiedDocument !== null
        ? { data: copiedDocument }
        : await downloadDocument();

    if (result === null) {
      await this.schedulePersistenceRecovery(loadAttempts);
      this.closeConnections("Room Loading", 1013);
      return;
    }

    if (successfulAttempt > 1) {
      console.log(
        `[PartyServer] Supabase document load recovered for room=${this.name} after ${successfulAttempt} attempts ` +
          `(attemptElapsedMs=${successfulAttemptElapsedMs}, totalElapsedMs=${
            Date.now() - loadStartedAt
          }).`
      );
    } else if (successfulAttemptElapsedMs >= 1000) {
      console.warn(
        `[PartyServer] Slow Supabase document load for room=${this.name}: ` +
          `elapsedMs=${successfulAttemptElapsedMs}, timeoutMs=${timeoutMs}.`
      );
    }

    let persistedDocument = result.data?.document;
    if (persistedDocument === undefined) {
      const emptyDoc = new Y.Doc();
      try {
        persistedDocument = encodeDocToBase64(emptyDoc);
      } finally {
        emptyDoc.destroy();
      }
    }

    if (result.data) {
      if (result.data.protocol_version === 2) {
        this.migratedReadOnly = true;
        console.log(
          `[PartyServer] Room migrated to protocol v2, v1 serving read-only: room=${this.name}.`
        );
      }

      // Size is reported, never enforced. Hydration is one copy of the document
      // and succeeds well past this threshold; it is compaction that multiplies
      // memory, so that is where the hard ceiling lives.
      const documentBytes = result.data.document.length;
      const thresholdBytes = this.circuitBreaker.getDocumentWarningBytes();
      if (isDocumentOversized({ documentBytes, thresholdBytes })) {
        console.warn(
          `[PartyServer] Large document load for room=${this.name}: ` +
            `documentBytes=${documentBytes}, warningThresholdBytes=${thresholdBytes}. ` +
            "Loading anyway. Consider compacting this document externally."
        );
      }

      this.markDocumentPersisted(result.data.document);
      if (downloadedVersion !== null) {
        await this.updateDocumentCopy(result.data.document, downloadedVersion);
      }
    }

    const persistenceRecoveryPending =
      (await this.ctx.storage.get(STORAGE_KEYS.persistenceRecoveryPending)) ===
      true;
    if (persistenceRecoveryPending) {
      // The persisted snapshot is authoritative. Transient and quarantined
      // rooms may have an in-memory Y.Doc containing state that was never
      // accepted for persistence, so merging here would resurrect it.
      await this.restoreFromSnapshotNow(persistedDocument, {
        bumpEpoch: true,
        allowQuarantined: true,
        connectionCloseReason: "Room Persistence Restored",
        completeHydration: false,
      });
      await this.ctx.storage.delete(STORAGE_KEYS.persistenceRecoveryPending);
    } else {
      if (result.data) {
        Y.applyUpdate(
          this.document,
          new Uint8Array(Buffer.from(persistedDocument, "base64"))
        );
        const documentResetEpoch = getDocResetEpoch(this.document);
        const storedResetEpoch = await this.getResetEpoch();
        if (
          documentResetEpoch !== null &&
          (storedResetEpoch === null || documentResetEpoch > storedResetEpoch)
        ) {
          await this.setResetEpoch(documentResetEpoch);
          console.warn(
            `[PartyServer] Loaded document advanced the server reset epoch for room=${this.name}: ` +
              `documentResetEpoch=${documentResetEpoch}, storedResetEpoch=${storedResetEpoch ?? "none"}`
          );
        }
      }
      this.markDocumentHydrated();
    }

    // Recovery evidence is cleared only after the authoritative reset and
    // recovery intent cleanup both succeed.
    this.circuitBreaker.setLoadDeferredUntil(null);
    await this.circuitBreaker.completeRiskyOperation("load");
    if (persistenceRecoveryPending) {
      this.markDocumentHydrated();
    }
  }

  override async onSave(): Promise<void> {
    this.attachPersistenceObserver();
    await this.persistLiveDocument({ allowCompaction: true });
  }

  private async getUsefulCompactedDocument({
    sourceBase64,
    documentSize,
    thresholdBytes,
    recheckAfter,
    setRecheckAfter,
    onMissingPlayData,
    onNotUseful,
  }: UsefulCompactedDocumentOptions): Promise<CompactedDocument | null> {
    const compactedDocument = this.buildCompactedDocument(
      this.document,
      sourceBase64
    );
    if (compactedDocument === null) {
      await setRecheckAfter(recheckAfter);
      onMissingPlayData?.();
      return null;
    }

    if (
      !shouldUseEmergencyCompactedDocument({
        beforeSize: documentSize,
        afterSize: compactedDocument.afterSize,
        thresholdBytes,
      })
    ) {
      await setRecheckAfter(recheckAfter);
      onNotUseful(compactedDocument);
      return null;
    }

    return compactedDocument;
  }

  private async maybeCompactAutosaveCandidate({
    activeConnectionCount,
    documentBase64,
    documentSize,
    recheckAfter,
    thresholdBytes,
  }: {
    activeConnectionCount: number;
    documentBase64: string;
    documentSize: number;
    recheckAfter: number;
    thresholdBytes: number;
  }): Promise<boolean> {
    const result = await this.runAutomaticCompaction({
      onDeferred: (retryAt) =>
        this.setPersistedDocumentCompactCheckAfter(retryAt),
      onDisabled: () =>
        this.setPersistedDocumentCompactCheckAfter(recheckAfter),
      run: () =>
        this.compactAutosaveCandidate({
          activeConnectionCount,
          documentBase64,
          documentSize,
          recheckAfter,
          thresholdBytes,
        }),
    });
    return result ?? false;
  }

  private async compactAutosaveCandidate({
    activeConnectionCount,
    documentBase64,
    documentSize,
    recheckAfter,
    thresholdBytes,
  }: {
    activeConnectionCount: number;
    documentBase64: string;
    documentSize: number;
    recheckAfter: number;
    thresholdBytes: number;
  }): Promise<boolean> {
    const compactedDocument = await this.getUsefulCompactedDocument({
      sourceBase64: documentBase64,
      documentSize,
      thresholdBytes,
      recheckAfter,
      setRecheckAfter: (timestamp) =>
        this.setPersistedDocumentCompactCheckAfter(timestamp),
      onMissingPlayData: () => {
        console.warn(
          `[PartyServer] Autosave compaction skipped for room=${this.name}: document has no play data, ` +
            `documentBytes=${documentSize}, thresholdBytes=${thresholdBytes}, nextCheckAt=${recheckAfter}`
        );
      },
      onNotUseful: (candidate) => {
        console.warn(
          `[PartyServer] Autosave compaction skipped for room=${this.name}: ` +
            `${documentSize} -> ${candidate.afterSize} bytes, ` +
            `thresholdBytes=${thresholdBytes}, nextCheckAt=${recheckAfter}. Autosave will continue.`
        );
      },
    });
    if (compactedDocument === null) return false;

    await this.commitCompactedDocument({
      compactedDocument,
      validatePersistedSource: false,
      afterReplace: async () => {
        await this.clearEmptyRoomCompactAfter();
        this.broadcastCustomMessage(
          this.getRoomResetMessage(compactedDocument.resetEpoch)
        );

        const closedCount = this.closeConnections("Room Compacted");
        console.log(
          `[PartyServer] Autosave compacted room before persistence: room=${this.name}, ` +
            `${documentSize} -> ${compactedDocument.afterSize} bytes ` +
            `(${((1 - compactedDocument.afterSize / documentSize) * 100).toFixed(1)}% reduction), ` +
            `resetEpoch=${compactedDocument.resetEpoch}, ` +
            `activeConnections=${activeConnectionCount}, closed=${closedCount}`
        );
      },
    });
    return true;
  }

  private async persistLiveDocument({
    allowCompaction,
  }: PersistLiveDocumentOptions): Promise<boolean> {
    return this.runDocumentWrite(() =>
      this.persistLiveDocumentNow({ allowCompaction })
    );
  }

  private async persistLiveDocumentNow({
    allowCompaction,
  }: PersistLiveDocumentOptions): Promise<boolean> {
    const doc = this.document;

    const state = this.roomState();
    if (state !== "ready") {
      console.warn(
        `[PartyServer] Autosave skipped for room ${this.name}: room state is ${state}.`
      );
      return false;
    }

    // Get current reset epoch for logging and validation
    let serverResetEpoch = await this.getResetEpoch();
    const docResetEpoch = getDocResetEpoch(doc);
    const resetEpochDecision = getAutosaveResetEpochDecision(
      docResetEpoch,
      serverResetEpoch
    );

    if (resetEpochDecision.kind === "skip") {
      console.warn(
        `[PartyServer] Autosave skipped for room ${this.name}: ${resetEpochDecision.reason}`
      );
      return false;
    }

    if (resetEpochDecision.kind === "promote-server-epoch") {
      await this.setResetEpoch(resetEpochDecision.resetEpoch);
      serverResetEpoch = resetEpochDecision.resetEpoch;
      console.warn(
        `[PartyServer] Autosave promoted server reset epoch for room ${this.name}: doc reset epoch=${resetEpochDecision.resetEpoch}`
      );
    }

    // Ordinary autosave treats the live Durable Object as authoritative. The DB
    // only wins through reset-boundary paths (admin restore/reset, force-reload-live,
    // compaction), which bump the reset epoch and are caught by the validation above.
    //
    // Consequence: direct/external writes to the documents row (SQL, Supabase
    // console, scripts) are NOT supported. They do not bump the reset epoch, so
    // the next autosave overwrites them with the live doc. To change a room's
    // persisted data out of band, go through the admin console (force-reload-live
    // or an admin edit), which creates a reset boundary.
    const documentBase64 = encodeDocToBase64(doc);
    const documentSize = documentBase64.length;
    const activeConnectionCount = this.getOpenConnectionCount();

    this.lastKnownDocumentBytes = documentSize;

    if (this.consumeCompactionAutosave(documentBase64)) {
      console.log(
        `[PartyServer] Compaction autosave completed: room=${this.name}`
      );
      return true;
    }

    const serverLimits = this.getServerLimits();
    if (
      !this.hasWarnedDocumentSize &&
      shouldWarnForDocumentSize(documentSize, serverLimits)
    ) {
      this.hasWarnedDocumentSize = true;
      console.warn(
        `[PartyServer] Large document warning for room ${this.name}: ` +
          `documentBytes=${documentSize}, ` +
          `warningThresholdBytes=${serverLimits.documentWarningBytes}. ` +
          "Autosave will continue."
      );
    }

    // Log structured information about the save
    console.log(
      `[PartyServer] Autosave: room=${this.name}, size=${documentSize} bytes (${(documentSize / 1024 / 1024).toFixed(2)} MB), resetEpoch=${docResetEpoch ?? serverResetEpoch ?? "none"}`
    );

    const persistedDocumentCompactBytes =
      this.getPersistedDocumentCompactBytes();
    if (allowCompaction) {
      const now = Date.now();
      const nextCompactionCheckAt =
        await this.getPersistedDocumentCompactCheckAfter();
      const shouldCheckCompaction = shouldCheckEmergencyCompaction({
        documentSize,
        nextCheckAt: nextCompactionCheckAt,
        now,
        thresholdBytes: persistedDocumentCompactBytes,
      });

      try {
        if (shouldCheckCompaction) {
          const compacted = await this.maybeCompactAutosaveCandidate({
            activeConnectionCount,
            documentBase64,
            documentSize,
            recheckAfter: now + this.getEmergencyCompactRecheckDelayMs(),
            thresholdBytes: persistedDocumentCompactBytes,
          });
          if (compacted) {
            return true;
          }
        }
      } catch (error) {
        console.error(
          `[PartyServer] AUTOSAVE COMPACTION FAILED for room ${this.name}:`,
          error
        );
        // Compaction is an optimization. A failed compaction must never turn
        // into a failed save of otherwise valid live data.
      }
    }

    try {
      await this.saveDocumentBase64Now(documentBase64);
    } catch (error) {
      console.error(
        `[PartyServer] SUPABASE AUTOSAVE FAILED for room ${this.name}:`,
        error
      );
      await this.scheduleDocumentSaveRetry();
      return false;
    }
    await this.clearDocumentSaveRetry();
    if (allowCompaction && activeConnectionCount > 0) {
      const compacted = await this.maybeCompactLargeConnectedRoom({
        documentSize,
        now: Date.now(),
      });
      if (compacted) {
        return true;
      }
    }

    if (allowCompaction && activeConnectionCount === 0) {
      await this.scheduleEmptyRoomCompaction();
    }

    return true;
  }

  private async maybeCompactLargeConnectedRoom({
    documentSize,
    now,
  }: {
    documentSize: number;
    now: number;
  }): Promise<boolean> {
    if (!this.isPersistenceAvailable()) return false;

    const thresholdBytes = this.getEmergencyCompactCheckBytes();
    const nextCheckAt = await this.getEmergencyCompactCheckAfter();

    if (
      !shouldCheckEmergencyCompaction({
        documentSize,
        thresholdBytes,
        nextCheckAt,
        now,
      })
    ) {
      return false;
    }

    const recheckAfter = now + this.getEmergencyCompactRecheckDelayMs();

    // Connected rooms normally keep raw Yjs history so hibernated clients can
    // resume without merging against a rewritten snapshot. This path is the
    // exception: once a never-empty room crosses the high-watermark threshold,
    // the server pays the expensive docToJson/jsonToDoc/encode check at most
    // once per cooldown window. If compaction is useful, it is enforced as a
    // reset boundary by broadcasting room-reset and closing active sockets.
    // That disruption is intentional because silently replacing Yjs history
    // while clients are connected can merge stale client history back into the
    // room. If compaction is not useful, the cooldown prevents every later
    // autosave of a naturally large document from rebuilding the whole Y.Doc.
    const result = await this.runAutomaticCompaction({
      onDeferred: (retryAt) => this.setEmergencyCompactCheckAfter(retryAt),
      onDisabled: () => this.setEmergencyCompactCheckAfter(recheckAfter),
      run: () =>
        this.compactLargeConnectedRoom({
          documentSize,
          thresholdBytes,
          recheckAfter,
        }),
    });
    return result ?? false;
  }

  private async compactLargeConnectedRoom({
    documentSize,
    thresholdBytes,
    recheckAfter,
  }: {
    documentSize: number;
    thresholdBytes: number;
    recheckAfter: number;
  }): Promise<boolean> {
    const compactedDocument = await this.getUsefulCompactedDocument({
      documentSize,
      thresholdBytes,
      recheckAfter,
      setRecheckAfter: (timestamp) =>
        this.setEmergencyCompactCheckAfter(timestamp),
      onNotUseful: (candidate) => {
        console.log(
          `[PartyServer] Emergency compaction skipped: room=${this.name}, ${documentSize} -> ${candidate.afterSize} bytes, nextCheckAt=${recheckAfter}`
        );
      },
    });
    if (compactedDocument === null) return false;

    const committed = await this.commitCompactedDocument({
      compactedDocument,
      afterReplace: async () => {
        await this.setEmergencyCompactCheckAfter(recheckAfter);
        await this.clearEmptyRoomCompactAfter();
        this.broadcastCustomMessage(
          this.getRoomResetMessage(compactedDocument.resetEpoch)
        );

        const closedCount = this.closeConnections("Room Compacted");
        console.log(
          `[PartyServer] Emergency compacted connected room: room=${this.name}, ${documentSize} -> ${compactedDocument.afterSize} bytes (${((1 - compactedDocument.afterSize / documentSize) * 100).toFixed(1)}% reduction), resetEpoch=${compactedDocument.resetEpoch}, closed=${closedCount}`
        );
      },
    });
    if (!committed) {
      await this.setEmergencyCompactCheckAfter(recheckAfter);
    }
    return committed;
  }

  override async onRequest(request: Request): Promise<Response> {
    try {
      // Handle CORS preflight requests
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 200,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
          },
        });
      }

      const url = new URL(request.url);
      const isLoadControlRoute = [
        "/admin/quarantine-status",
        "/admin/quarantine-set",
        "/admin/quarantine-clear",
      ].some((path) => url.pathname.includes(path));
      // Route admin requests to admin handler
      // PartyKit paths are like /parties/main/room-id/admin/inspect
      if (url.pathname.includes("/admin")) {
        // The control-plane routes stay reachable during load backoff so an
        // operator can inspect or quarantine the room. Every other admin route
        // is blocked: the live document was never hydrated, so a write derived
        // from it could overwrite the real snapshot with an empty document.
        if (!isLoadControlRoute) {
          const loadDeferred =
            await this.circuitBreaker.getLoadDeferredResponse();
          if (loadDeferred) return loadDeferred;
        }
        // Awaited so a rejection lands in this method's catch rather than
        // escaping as a bare platform 500 with no CORS headers and no log.
        return await this.adminHandler.handleRequest(request);
      }

      // The document was never read, so there is nothing to serve.
      const loadDeferred =
        await this.circuitBreaker.getLoadDeferredResponse();
      if (loadDeferred) return loadDeferred;

      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405 });
      }

      const body = await this.readLimitedJson(request);
      if (body instanceof Response) {
        return body;
      }

      if (
        isSubscribeRequest(body) ||
        isExportPermissionsRequest(body) ||
        isApplySubtreesImmediateRequest(body)
      ) {
        const bridgeAuthFailure = await getBridgeAuthFailure(
          request,
          env.PARTYKIT_BRIDGE_SECRET
        );
        if (bridgeAuthFailure) return bridgeAuthFailure;
      }

      const bridgeApplyCanWaitForMaintenance =
        isApplySubtreesImmediateRequest(body) &&
        this.documentLoadCompleted &&
        this.isPersistenceAvailable() &&
        !this.circuitBreaker.isQuarantined() &&
        this.documentMaintenanceInProgress;
      if (
        !this.canWriteSharedData() &&
        (isSubscribeRequest(body) ||
          (isApplySubtreesImmediateRequest(body) &&
            !bridgeApplyCanWaitForMaintenance))
      ) {
        return new Response(
          JSON.stringify({
            error: "shared_data_unavailable",
            message:
              "Shared-data writes are unavailable until the room document has loaded and persistence is available.",
            roomId: this.name,
          }),
          {
            status: 503,
            headers: { "content-type": "application/json" },
          }
        );
      }

      if (isSubscribeRequest(body)) {
        // Called on SOURCE room; registers a consumer room id
        const {
          consumerRoomId,
          elementIds: elementIdsRaw,
          consumerResetEpoch: consumerResetEpochRaw,
        } = body;
        const elementIds = Array.isArray(elementIdsRaw)
          ? Array.from(
              new Set(elementIdsRaw.filter((x) => typeof x === "string"))
            )
          : undefined;
        const consumerResetEpoch =
          typeof consumerResetEpochRaw === "number" &&
          Number.isFinite(consumerResetEpochRaw)
            ? consumerResetEpochRaw
            : null;
        // IMPORTANT: Do NOT filter out unknown/not-yet-shared ids at subscribe time.
        // Keep the requested ids so that when the source registers those elements later,
        // existing subscribers will start receiving data automatically.
        const requestedIds = elementIds || [];
        const existing = await this.getSubscribers();
        const nowIso = new Date().toISOString();
        const leaseMs = DEFAULT_SUBSCRIBER_LEASE_MS;
        const found = existing.find((s) => s.consumerRoomId === consumerRoomId);
        if (!found) {
          existing.push({
            consumerRoomId,
            elementIds: requestedIds,
            consumerResetEpoch,
            createdAt: nowIso,
            lastSeen: nowIso,
            leaseMs,
          });
        } else {
          // Update elementIds (filtered) and lastSeen
          found.elementIds = requestedIds;
          found.consumerResetEpoch = consumerResetEpoch;
          found.lastSeen = nowIso;
        }
        await this.setSubscribers(existing);
        await this.scheduleNextAlarm();
        // A resubscribe means a fresh client load on the consumer side. Reopen
        // its circuit so a genuine new visitor always gets a clean bridge attempt
        // even if the pair had previously tripped from a stale-epoch storm.
        this.bridgeHealth.reset(consumerRoomId);
        const sourceResetEpoch = await this.getResetEpoch();
        const permissions = await this.getSharedPermissions();
        const permittedIds = getPermittedSharedElementIds(
          requestedIds,
          permissions
        );
        const subtrees = permittedIds.length
          ? this.extractPlaySubtrees(this.document, new Set(permittedIds))
          : {};
        const response: SubscribeResponse = {
          ok: true,
          subscribed: true,
          elementIds: requestedIds,
          sourceResetEpoch,
          subtrees,
        };
        return new Response(JSON.stringify(response), {
          headers: { "content-type": "application/json" },
        });
      }

      if (isExportPermissionsRequest(body)) {
        // Returns simple permissions (read-only/read-write) for requested elementIds
        const { elementIds } = body;
        const perms = await this.getSharedPermissions();
        const filtered: Record<string, SharedElementPermissions> = {};
        for (const id of elementIds) {
          const permission = getSharedElementPermission(perms, id);
          if (permission) filtered[id] = permission;
        }
        const response: ExportPermissionsResponse = { permissions: filtered };
        return new Response(JSON.stringify(response), {
          headers: { "content-type": "application/json" },
        });
      }

      if (isApplySubtreesImmediateRequest(body)) {
        // Applies provided subtrees immediately and marks origin to suppress echo
        const { subtrees, sender, originKind } = body;

        const yDoc = this.document;
        const senderResetEpoch =
          typeof body.resetEpoch === "number" ? body.resetEpoch : null;
        const applyResult = await this.runDocumentWrite(async () => {
          if (!this.canWriteSharedData()) {
            return { kind: "unavailable" } as const;
          }

          const subscribers = await this.getSubscribers();
          const sharedRefs = await this.getSharedReferences();
          const relationship = getBridgeApplyRelationship({
            sender,
            originKind,
            subscriberRoomIds: subscribers.map(
              (subscriber) => subscriber.consumerRoomId
            ),
            sourceRoomIds: sharedRefs.map(
              (reference) => reference.sourceRoomId
            ),
          });
          if (relationship === null) {
            return { kind: "relationship-not-found" } as const;
          }

          const currentServerResetEpoch = await this.getResetEpoch();
          if (this.isEpochStale(senderResetEpoch, currentServerResetEpoch)) {
            return {
              kind: "stale-epoch",
              serverResetEpoch: currentServerResetEpoch,
            } as const;
          }

          const receivingFromConsumer = relationship === "consumer";
          const receivingFromSource = relationship === "source";
          let subtreesToApply: Record<string, Record<string, any>> = subtrees;
          if (receivingFromConsumer) {
            // IMPORTANT: Only apply tags/elementIds that already exist in the source's doc to ensure
            // the source of truth is derived from the source room and not consumer-added capabilities.
            const play = yDoc.getMap("play") as Y.Map<any>;
            const filtered: Record<string, Record<string, any>> = {};
            Object.entries(subtreesToApply).forEach(([tag, elements]) => {
              const tagMap = play.get?.(tag) as Y.Map<any> | undefined;
              if (!(tagMap instanceof Y.Map)) return;
              const kept: Record<string, any> = {};
              Object.entries(elements).forEach(([elementId, data]) => {
                if (tagMap.has(elementId)) kept[elementId] = data;
              });
              if (Object.keys(kept).length) filtered[tag] = kept;
            });
            // Enforce simple permissions: read-only shared elements on this source room cannot be modified by consumers
            const perms = await this.getSharedPermissions();
            const filteredByPerms: Record<string, Record<string, any>> = {};
            Object.entries(filtered).forEach(([tag, elements]) => {
              const kept: Record<string, any> = {};
              Object.entries(elements).forEach(([elementId, data]) => {
                // Only allow writes to elements explicitly shared as read-write
                // This handles both read-only elements and ones that aren't even shared
                if (
                  getSharedElementPermission(perms, elementId) !== "read-write"
                ) {
                  return;
                }
                kept[elementId] = data;
              });
              if (Object.keys(kept).length) filteredByPerms[tag] = kept;
            });
            subtreesToApply = filteredByPerms;
          } else if (receivingFromSource) {
            // Consumer: apply only the elementIds we are subscribed to for this sender/source
            const ref = sharedRefs.find((r) => r.sourceRoomId === sender);
            const allowed = new Set(ref?.elementIds || []);
            if (allowed.size > 0) {
              const filteredByRefs: Record<string, Record<string, any>> = {};
              Object.entries(subtreesToApply).forEach(([tag, elements]) => {
                const kept: Record<string, any> = {};
                Object.entries(elements).forEach(([elementId, data]) => {
                  if (allowed.has(elementId)) kept[elementId] = data;
                });
                if (Object.keys(kept).length) filteredByRefs[tag] = kept;
              });
              subtreesToApply = filteredByRefs;
            } else {
              subtreesToApply = {};
            }
          }
          if (!Object.keys(subtreesToApply).length) {
            return { kind: "empty" } as const;
          }

          const ORIGIN = originKind === "consumer" ? ORIGIN_C2S : ORIGIN_S2C;
          yDoc.transact(
            () => this.assignPlaySubtrees(yDoc, subtreesToApply),
            ORIGIN
          );
          return {
            kind: "applied",
            receivingFromConsumer,
            subtreesToApply,
          } as const;
        });

        if (applyResult.kind === "unavailable") {
          console.warn(
            `[Bridge] Ignoring apply-subtrees for room ${this.name}: document hydration or persistence unavailable after waiting for document maintenance.`
          );
          const response: ApplySubtreesResponse = { ok: true, applied: false };
          return new Response(JSON.stringify(response), {
            headers: { "content-type": "application/json" },
          });
        }
        if (applyResult.kind === "relationship-not-found") {
          return new Response(
            JSON.stringify({
              error: "bridge_relationship_not_found",
              message: "The sending room has no registered bridge relationship",
            }),
            {
              status: 403,
              headers: { "content-type": "application/json" },
            }
          );
        }
        if (applyResult.kind === "stale-epoch") {
          console.warn(
            `[Bridge] Ignoring apply-subtrees from ${sender} (${originKind}) due to stale reset epoch after waiting for document maintenance (sender=${senderResetEpoch}, server=${applyResult.serverResetEpoch})`
          );
          const response: ApplySubtreesResponse = { ok: true, applied: false };
          return new Response(JSON.stringify(response), {
            headers: { "content-type": "application/json" },
          });
        }
        if (applyResult.kind === "empty") {
          // Nothing to apply (filtered to empty). Not a failure — report applied
          // so it does not count against the sender's circuit breaker.
          const response: ApplySubtreesResponse = { ok: true, applied: true };
          return new Response(JSON.stringify(response), {
            headers: { "content-type": "application/json" },
          });
        }
        const { receivingFromConsumer, subtreesToApply } = applyResult;

        // If this is a SOURCE room receiving from a CONSUMER, immediately fanout to other consumers (excluding sender if provided)
        if (receivingFromConsumer) {
          const subscribers = await this.pruneBridgeLeases();
          await Promise.all(
            subscribers.map(
              async ({ consumerRoomId, elementIds, consumerResetEpoch }) => {
                if (sender && consumerRoomId === sender) return;
                // Per-subscriber filtering by their subscribed elementIds
                let toSend = subtreesToApply;
                if (elementIds && elementIds.length) {
                  const allowedElementIds = new Set(elementIds);
                  const filteredSubtrees: Record<
                    string,
                    Record<string, any>
                  > = {};
                  Object.entries(subtreesToApply).forEach(([tag, elements]) => {
                    const kept: Record<string, any> = {};
                    Object.entries(elements).forEach(([elementId, data]) => {
                      if (allowedElementIds.has(elementId)) {
                        kept[elementId] = data;
                      }
                    });
                    if (Object.keys(kept).length) {
                      filteredSubtrees[tag] = kept;
                    }
                  });
                  toSend = filteredSubtrees;
                  if (!Object.keys(toSend).length) return;
                }
                await this.sendBridgeApply(consumerRoomId, {
                  action: "apply-subtrees-immediate",
                  subtrees: toSend,
                  sender: this.name,
                  originKind: "source",
                  resetEpoch: getBridgeApplyTargetResetEpoch({
                    originKind: "source",
                    consumerResetEpoch,
                  }),
                });
              }
            )
          );
        }
        const response: ApplySubtreesResponse = { ok: true, applied: true };
        return new Response(JSON.stringify(response), {
          headers: { "content-type": "application/json" },
        });
      }

      return new Response("Bad Request", { status: 400 });
    } catch (err) {
      console.error("onRequest error", err);
      return new Response("Internal Server Error", { status: 500 });
    }
  }

  /**
   * Perform a hard reset (garbage collection) of the room's Y.Doc.
   * This creates a fresh document from the current state, removing all history/tombstones.
   *
   * Steps:
   * 1. Lock autosave to prevent overwriting clean DB state
   * 2. Extract current state as JSON
   * 3. Create fresh Y.Doc from JSON (no history)
   * 4. Save to database
   * 5. Replace live doc with snapshot
   * 6. Set resetEpoch for client detection
   * 7. Broadcast room-reset signal
   * 8. Close all connections
   * 9. Flush microtasks and release lock
   *
   * @returns Object with beforeSize, afterSize, and resetEpoch
   */
  async performHardReset(): Promise<{
    beforeSize: number;
    afterSize: number;
    resetEpoch: number;
    closedConnections: number;
  }> {
    return this.runDocumentWrite(() => this.performHardResetNow());
  }

  private async performHardResetNow(): Promise<{
    beforeSize: number;
    afterSize: number;
    resetEpoch: number;
    closedConnections: number;
  }> {
    // A hard reset derives its new document from the live doc, which is empty
    // for a quarantined room, and falls back to re-reading the persisted one.
    // Both outcomes are exactly what quarantine exists to prevent.
    this.circuitBreaker.assertNotQuarantined("hard reset");

    const roomId = this.name;
    console.log(`[Hard Reset] Starting for room: ${roomId}`);

    try {
      // Get current live doc state
      const liveYDoc = this.document;
      console.log(`[Hard Reset] Successfully retrieved live Y.Doc`);

      let beforeSize = encodeDocToBase64(liveYDoc).length;

      // Extract current state as JSON
      let currentPlayData = docToJson(liveYDoc);
      console.log(
        `[Hard Reset] Extracted play data from live doc: ${
          currentPlayData ? "has data" : "empty"
        }`
      );

      // If the live doc is empty (e.g. after a Cloudflare memory limit reset),
      // fall back to the database as the source of truth to avoid data loss.
      if (!currentPlayData) {
        console.log(
          `[Hard Reset] Live doc is empty, falling back to database...`
        );
        const { data: dbRow, error: dbError } = await supabase
          .from(parseDocumentsTable(env.DOCUMENTS_TABLE))
          .select("document")
          .eq("name", roomId)
          .maybeSingle();

        if (dbError) {
          throw new Error(
            `Failed to load fallback from database: ${dbError.message}`
          );
        }

        if (dbRow?.document) {
          beforeSize = dbRow.document.length;
          const fallbackDoc = new Y.Doc();
          try {
            Y.applyUpdate(
              fallbackDoc,
              new Uint8Array(Buffer.from(dbRow.document, "base64"))
            );
            currentPlayData = docToJson(fallbackDoc);
          } finally {
            fallbackDoc.destroy();
          }
          console.log(
            `[Hard Reset] Loaded from database: ${
              currentPlayData ? "has data" : "still empty"
            }`
          );
        }
      }

      console.log(
        `[Hard Reset] Before size: ${beforeSize} bytes (${(
          beforeSize /
          1024 /
          1024
        ).toFixed(2)} MB)`
      );

      const resetEpoch = await this.createResetEpoch();
      let freshBase64: string;
      let afterSize: number;

      // Handle truly empty room (empty live doc AND empty database)
      if (!currentPlayData) {
        console.log(
          `[Hard Reset] Room is empty in both live doc and database, creating empty fresh doc...`
        );
        const emptyDoc = new Y.Doc();
        try {
          setDocResetEpoch(emptyDoc, resetEpoch);
          freshBase64 = encodeDocToBase64(emptyDoc);
        } finally {
          emptyDoc.destroy();
        }
        afterSize = freshBase64.length;
        console.log(`[Hard Reset] Empty doc size: ${afterSize} bytes`);
      } else {
        // Create a fresh Y.Doc with the current state (no history/tombstones)
        console.log(`[Hard Reset] Creating fresh Y.Doc from play data...`);
        const freshDoc = jsonToDoc(currentPlayData);
        try {
          setDocResetEpoch(freshDoc, resetEpoch);
          console.log(`[Hard Reset] Successfully created fresh Y.Doc`);

          // Encode the fresh doc
          freshBase64 = encodeDocToBase64(freshDoc);
        } finally {
          freshDoc.destroy();
        }
        afterSize = freshBase64.length;
        console.log(
          `[Hard Reset] After size: ${afterSize} bytes (${(
            afterSize /
            1024 /
            1024
          ).toFixed(2)} MB)`
        );
      }

      // The plain projection can be substantially larger than the encoded Y.Doc.
      // Release it before the database write and live-document replacement.
      currentPlayData = null;

      const restored = await this.restoreFromSnapshotNow(freshBase64, {
        bumpEpoch: false,
        connectionCloseReason: "Room Reset by Admin",
      });

      const sizeReduction = beforeSize - afterSize;
      const sizeReductionPercent = ((sizeReduction / beforeSize) * 100).toFixed(
        1
      );

      console.log(
        `[Hard Reset] Completed successfully: ${beforeSize} -> ${afterSize} bytes (${sizeReductionPercent}% reduction)`
      );

      return {
        beforeSize,
        afterSize,
        resetEpoch: restored.resetEpoch,
        closedConnections: restored.closedConnections,
      };
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;

      console.error(
        `[Hard Reset] Failed for room ${roomId}:`,
        errorMessage,
        errorStack || error
      );

      throw error;
    }
  }

  private async compactEmptyRoomDocumentOnce(): Promise<void> {
    const compactedDocument = this.buildCompactedDocument(this.document);
    if (compactedDocument === null) {
      await this.clearEmptyRoomCompactAfter();
      return;
    }

    if (
      !shouldCommitEmptyRoomCompaction(
        compactedDocument.beforeSize,
        compactedDocument.afterSize
      )
    ) {
      await this.clearEmptyRoomCompactAfter();
      console.log(
        `[PartyServer] Empty-room compaction skipped: room=${this.name}, ${compactedDocument.beforeSize} -> ${compactedDocument.afterSize} bytes`
      );
      return;
    }

    const committed = await this.commitCompactedDocument({
      compactedDocument,
      beforeCommit: async () => {
        if (this.getOpenConnectionCount() === 0) {
          return true;
        }
        await this.clearEmptyRoomCompactAfter();
        return false;
      },
      afterReplace: async () => {
        await this.clearEmptyRoomCompactAfter();
      },
    });
    if (!committed) {
      await this.clearEmptyRoomCompactAfter();
    }
    if (committed) {
      console.log(
        `[PartyServer] Empty-room compacted: room=${this.name}, ${compactedDocument.beforeSize} -> ${compactedDocument.afterSize} bytes (${((1 - compactedDocument.afterSize / compactedDocument.beforeSize) * 100).toFixed(1)}% reduction), resetEpoch=${compactedDocument.resetEpoch}`
      );
    }
  }

  private async compactEmptyRoomDocument(): Promise<void> {
    if (this.emptyRoomCompactionPromise) {
      await this.emptyRoomCompactionPromise;
      return;
    }

    if (!this.canWriteSharedData()) return;
    if (this.getOpenConnectionCount() !== 0) return;

    const run = async () => {
      await this.runAutomaticCompaction({
        onDeferred: (retryAt) => this.setEmptyRoomCompactAfter(retryAt),
        onDisabled: () => this.clearEmptyRoomCompactAfter(),
        run: () =>
          this.runDocumentWrite(() => this.compactEmptyRoomDocumentOnce()),
      });
    };

    this.emptyRoomCompactionPromise = run();
    try {
      await this.emptyRoomCompactionPromise;
    } finally {
      this.emptyRoomCompactionPromise = null;
    }
  }

  private async pruneBridgeLeases(): Promise<Subscriber[]> {
    const subscribers = await this.getSubscribers();
    const sharedReferences = await this.getSharedReferences();
    const now = Date.now();
    const prunedSubscribers = getPrunedBridgeLeases({
      leases: subscribers,
      now,
      leaseMs: DEFAULT_SUBSCRIBER_LEASE_MS,
    });
    const prunedSharedReferences = getPrunedBridgeLeases({
      leases: sharedReferences,
      now,
      leaseMs: DEFAULT_SUBSCRIBER_LEASE_MS,
    });

    if (prunedSubscribers.length !== subscribers.length) {
      await this.setSubscribers(prunedSubscribers);
    }

    if (prunedSharedReferences.length !== sharedReferences.length) {
      await this.setSharedReferences(prunedSharedReferences);
    }

    return prunedSubscribers;
  }

  // PartyKit Alarm: invoked when storage alarm rings
  override async onAlarm(): Promise<void> {
    const loadDeferred = await this.circuitBreaker.getLoadDeferredResponse();
    if (loadDeferred) {
      const documentSaveRetry = await this.getDocumentSaveRetry();
      if (
        documentSaveRetry !== null &&
        documentSaveRetry.retryAt <= Date.now()
      ) {
        await this.clearDocumentSaveRetry();
      }
      await this.scheduleNextAlarm();
      return;
    }
    if (!(await this.circuitBreaker.shouldRunAlarm())) return;

    try {
      const documentSaveRetry = await this.getDocumentSaveRetry();
      if (
        documentSaveRetry !== null &&
        documentSaveRetry.retryAt <= Date.now()
      ) {
        if (this.roomState() === "ready") {
          await this.clearDocumentSaveRetry();
          try {
            await this.persistLiveDocument({ allowCompaction: false });
          } catch (error) {
            await this.scheduleDocumentSaveRetry();
            throw error;
          }
        } else {
          // Room isn't ready yet (e.g. a concurrent admin operation such as
          // restoreFromSnapshot/hard-reset holds the write lock). Keep the
          // retry marker and try again on the next alarm instead of clearing
          // it here — clearing unconditionally would silently drop this save
          // forever if no further edit ever re-triggers persistence.
          await this.scheduleDocumentSaveRetry();
        }
      }

      const compactAfter = await this.getEmptyRoomCompactAfter();
      if (compactAfter !== null && compactAfter <= Date.now()) {
        if (this.getOpenConnectionCount() === 0) {
          try {
            await this.compactEmptyRoomDocument();
          } catch (error) {
            console.error(
              `[PartyServer] Automatic compaction failed for room=${this.name} (observed exception, not a vanish):`,
              error
            );
          }
        } else {
          await this.clearEmptyRoomCompactAfter();
        }
      }

      // Generic alarm work keeps its own longer backoff. Starting this marker
      // after compaction prevents a compaction OOM from advancing both ledgers.
      await this.circuitBreaker.beginRiskyOperation("alarm");
      try {
        await this.pruneBridgeLeases();
        await this.circuitBreaker.completeRiskyOperation("alarm");
      } catch (error) {
        await this.circuitBreaker.completeRiskyOperation("alarm");
        console.error(
          `[PartyServer] Alarm work failed for room=${this.name} (observed exception, not a vanish):`,
          error
        );
      }
    } finally {
      // scheduleNextAlarm's quarantine guard is what stops a room quarantined
      // moments ago inside this try block from having its alarm re-armed here.
      await this.scheduleNextAlarm();
    }
  }

  // Flush batched bridge updates to subscribers and source rooms
  private async flushBridgeUpdates(yDoc: Y.Doc): Promise<void> {
    if (!this.canWriteSharedData()) {
      console.warn(
        `[PartyServer] Bridge flush skipped for room ${this.name}: document hydration or persistence unavailable.`
      );
      return;
    }

    const changed = this.pendingBridgeChanges;
    this.pendingBridgeChanges = new Set();
    const created = this.pendingBridgeCreations;
    this.pendingBridgeCreations = new Set();
    if (!changed.size) return;

    const subscribers = await this.pruneBridgeLeases();

    // Push to subscribers (source -> consumer direction)
    if (subscribers.length) {
      const permissions = await this.getSharedPermissions();
      await Promise.all(
        subscribers.map(
          async ({ consumerRoomId, elementIds, consumerResetEpoch }) => {
            if (!elementIds || !elementIds.length) return;
            if (!touchesAny(changed, elementIds)) return;
            const sharedElementIds = getPermittedSharedElementIds(
              elementIds,
              permissions
            );
            const subtrees = this.extractPlaySubtrees(
              yDoc,
              new Set(sharedElementIds)
            );
            if (!Object.keys(subtrees).length) return;
            await this.sendBridgeApply(consumerRoomId, {
              action: "apply-subtrees-immediate",
              subtrees,
              sender: this.name,
              originKind: "source",
              resetEpoch: getBridgeApplyTargetResetEpoch({
                originKind: "source",
                consumerResetEpoch,
              }),
            });
          }
        )
      );
    }

    // Push back to sources (consumer -> source direction)
    const refs = await this.getSharedReferences();
    const refsWithCreations: SharedRefEntry[] = [];
    for (const ref of refs) {
      const { sourceRoomId, elementIds, sourceResetEpoch } = ref;
      if (!elementIds?.length) continue;
      if (!touchesAny(changed, elementIds)) continue;
      // A client only creates a whole record to fill in an element's default
      // data, never to edit it. Creating it at the same moment the source's
      // copy arrives can discard that copy, so a created record is not pushed:
      // it would reset the source. It takes the source's data below instead.
      const editedIds = elementIds.filter((id) => !touchesAny(created, [id]));
      if (editedIds.length < elementIds.length) refsWithCreations.push(ref);
      const subtrees = this.extractPlaySubtrees(yDoc, new Set(editedIds));
      if (!Object.keys(subtrees).length) continue;
      await this.sendBridgeApply(sourceRoomId, {
        action: "apply-subtrees-immediate",
        subtrees,
        sender: this.name,
        originKind: "consumer",
        resetEpoch: getBridgeApplyTargetResetEpoch({
          originKind: "consumer",
          sourceResetEpoch,
        }),
      });
    }
    if (refsWithCreations.length) {
      await this.subscribeAndHydrate(refsWithCreations);
    }
  }

  // The single outbound chokepoint for bridge applies. Every fan-out path must
  // route through here so the per-(peer, direction) circuit breaker sees it:
  // it skips the send when the link's circuit is open (the peer keeps rejecting
  // us), records the apply result so a recovered peer reopens and a misconfigured
  // one stops being stormed, and logs once on the open edge. The direction is the
  // request's originKind, so the two directions to a bidirectional peer are
  // tracked independently.
  private async sendBridgeApply(
    peerRoomId: string,
    applyRequest: ApplySubtreesImmediateRequest
  ): Promise<void> {
    const direction = applyRequest.originKind;
    if (!this.bridgeHealth.shouldSend(peerRoomId, direction)) {
      return;
    }
    let applied: boolean;
    try {
      const peerRoom = await getServerByName(env.Main, peerRoomId);
      const res = await peerRoom.fetch(internalRequest("/apply", applyRequest));
      if (!res.ok) {
        // A non-2xx response is a failed apply regardless of body.
        applied = false;
      } else {
        try {
          const parsed = (await res.json()) as ApplySubtreesResponse;
          // Absent `applied` means an older peer that always applies — treat as true.
          applied = parsed?.applied !== false;
        } catch {
          // Unparseable 2xx body — treat as a failed apply so a broken peer backs off.
          applied = false;
        }
      }
    } catch {
      // Network/dispatch failure also counts against the link's health.
      applied = false;
    }
    if (this.bridgeHealth.recordResult(peerRoomId, direction, applied)) {
      console.warn(
        `[Bridge] Circuit opened for ${this.name} -> ${peerRoomId} (${direction}): peer keeps rejecting applies; pausing sends until a cooldown probe recovers or it resubscribes`
      );
    }
  }

  // Schedule a debounced bridge flush. Multiple rapid updates coalesce into one flush.
  private scheduleBridgeFlush(yDoc: Y.Doc): void {
    if (this.bridgeFlushTimer !== null) {
      clearTimeout(this.bridgeFlushTimer);
    }
    this.bridgeFlushTimer = setTimeout(() => {
      this.bridgeFlushTimer = null;
      this.flushBridgeUpdates(yDoc).catch((err) => {
        console.error("[PartyServer] Bridge flush failed:", err);
      });
    }, PartyServer.BRIDGE_DEBOUNCE_MS);
  }

  // Attach observers to this room's doc to bridge changes to shared element subscribers.
  // Updates are debounced to avoid flooding subscribers with per-keystroke HTTP calls.
  private async attachImmediateBridgeObservers(): Promise<void> {
    if (this.observersAttached) return;
    const yDoc = this.document;

    const playMap = yDoc.getMap("play");
    yDoc.on("afterTransaction", (transaction: Y.Transaction) => {
      // Ignore echoed updates from bridge apply operations
      const origin = transaction.origin;
      if (origin === ORIGIN_C2S || origin === ORIGIN_S2C) return;

      // Fast bail: if no subscribers or refs are cached, skip entirely
      if (
        this.cachedSubscribers !== null &&
        this.cachedSubscribers.length === 0 &&
        this.cachedSharedRefs !== null &&
        this.cachedSharedRefs.length === 0
      ) {
        return;
      }

      collectChangedPlayElementIds(
        transaction,
        playMap,
        this.pendingBridgeChanges,
        // Admin edits run locally and rewrite whole records on purpose.
        transaction.local ? undefined : this.pendingBridgeCreations
      );
      // Nothing under play changed yet (page data, no-op transaction): skip.
      if (!this.pendingBridgeChanges.size) return;

      this.scheduleBridgeFlush(yDoc);
    });

    this.observersAttached = true;
  }
}

const overloadLogState: OverloadLogState = new Map();

export default {
  // Set up your fetch handler to use configured Servers
  async fetch(request: Request, workerEnv: Env): Promise<Response> {
    try {
      const quarantineResponse = await handleQuarantineControlRequest(request, {
        adminToken: workerEnv.ADMIN_TOKEN,
        quarantineControl: workerEnv.QUARANTINE_CONTROL,
      });
      if (quarantineResponse) return quarantineResponse;

      // Staging and production share one Supabase project. Refuse to serve
      // rooms if this deployment is pointed at the wrong table. Quarantine
      // control above stays reachable: it never touches room documents.
      const documentsTableError = getDocumentsTableError(
        new URL(request.url).hostname,
        workerEnv.DOCUMENTS_TABLE
      );
      if (documentsTableError) {
        console.error(`[PartyServer] ${documentsTableError}`);
        return new Response(documentsTableError, { status: 500 });
      }

      const rateLimitResponse = await checkEdgeRateLimit(
        request,
        workerEnv.CONNECTION_RATE_LIMITER
      );
      if (rateLimitResponse) return rateLimitResponse;

      return (
        (await routePartykitRequest(request, workerEnv)) ||
        new Response("Not Found", { status: 404 })
      );
    } catch (error) {
      if (isDurableObjectOverloadError(error)) {
        const warning = getOverloadWarning(
          overloadLogState,
          request.url,
          error,
          Date.now()
        );
        if (warning) console.warn(warning);
        return new Response("Service Busy", {
          status: 503,
          headers: {
            "Retry-After": "5",
          },
        });
      }

      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
