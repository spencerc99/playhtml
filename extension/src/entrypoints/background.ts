// ABOUTME: Background service worker — holds the extension-origin event store and
// ABOUTME: coordinates event writes, uploads, and data reads for all extension surfaces
import browser from 'webextension-polyfill'
import { relaySameDocumentNavigations } from '../utils/sameDocumentNavigation'
import type { Alarms } from 'webextension-polyfill'
import { scrapEncounterDay } from '@movement/utils/scrapEncounterDay'
import type { ScrapSource } from '@movement/utils/scrapPhotoGroups'
import { LocalEventStore } from '../storage/LocalEventStore'
import { ImageFingerprints } from '../storage/imageFingerprints'
import { ImageCopier } from '../storage/ImageCopier'
import { clearWalkingRecordCache } from '../history/walkingRecordCache'
import type {
  QueryOptions,
  WalkingRecordTraceTarget,
} from '../storage/LocalEventStore'
import { hourBucketsForSessions } from '../storage/screenTimeSessions'
import { uploadEvents } from '../storage/sync'
import { restoreEventsFromServer } from '../storage/restore'
import {
  getValidEventTypes,
  type CollectionEvent,
  type CollectionEventType,
} from '@playhtml/extension-types'
import {
  FETCH_SERVER_EVENTS_MESSAGE,
  fetchRecentServerEvents,
} from '../storage/historyLoader'
import { formatUrlHashes, parseUrlHashes } from '../utils/pageEventUrls'
import { removeSiteMigrationMarkers } from '../storage/siteMigrationMarkers'
import type { ScrapEventData, ScrapPosition } from '../collectors/types'
import { getScrapKey } from '../collectors/scrapUtils'
import {
  collectionModeStorageKey,
  normalizeCollectionMode,
  readCollectionModes,
  supportsSharedCollection,
} from '../collectors/modes'
import {
  SITE_SETTINGS_KEY,
  normalizeSiteHost,
  parseSiteSettings,
  siteCovers,
  siteLevelFor,
} from '../storage/siteSettings'
import { deleteSiteEventsFromServer } from '../storage/siteDelete'
import {
  ensurePlayerIdentity,
  getPlayerProfile,
  getPublicPlayerIdentity,
  getStoredPlayerIdentity,
  forgetDiscoveredSites,
  recordDiscoveredSite,
} from '../storage/playerIdentity'
import { syncStoredPlayerColor } from '../storage/playerColor'
import { VERBOSE } from '../config'
import { EXPORT_PAGE_SIZE } from '../utils/dataTransfer'
import { normalizeUrl, extractDomain } from '../utils/urlNormalization'
import {
  loadState,
  saveState,
  todayString,
  resetDailyIfNeeded,
  isOnCooldown,
  recordToastShown,
  MILESTONE_TOASTS_ENABLED_KEY,
} from '../milestones/state'
import {
  checkAllMilestones,
  detectLongGapReturn,
  pxToMiles,
} from '../milestones/milestones'
import { getSessionId } from '../storage/participant'
import { recordAnnouncementInstall } from '../announcements/announcement-storage'
import { isUserActive } from '../utils/userActivity'
import { initNewTabTakeover } from '../features/newtab/takeover'
import { grandfatherNewTabTakeover } from '../features/newtab/grandfather'
import {
  calculateCursorDistance,
  queryCursorEventsForPortrait,
} from '../utils/cursorDistance'
import {
  getOrCreateWikipediaHandle,
  rerollWikipediaHandle,
  setWikipediaHandle,
} from '../storage/wikipediaHandle'
import {
  FEATURE_OVERRIDES_STORAGE_KEY,
  FEATURE_ACCESS_STORAGE_KEY,
  getAllFeatureStates,
  refreshFeatureAccess,
} from '../features/featureAccess'
import { FEATURE_IDS } from '../flags'
import {
  SLOW_MODE_SETTINGS_KEY,
  SLOW_MODE_STATE_KEY,
  isSlowModeRideOutcome,
  normalizeSlowModeSettings,
  normalizeSlowModeState,
  updateSlowModeRide,
} from '../features/slowMode/slowMode'
import { initSlowModeInterception } from '../features/slowMode/slowModeBackground'
import {
  DEVICE_SYNC_ALARM,
  DEVICE_SYNC_PERIOD_MINUTES,
  recordScrapDeletions,
} from '../sync/deviceSync'
import { sharedContainer, syncDevices } from '../sync/deviceSyncRuntime'
import { isHostedCommuteUrl } from '../features/slowMode/slowModeHostedBridge'
import {
  ALLOW_LOCAL_SESSION_SCRAPS_PAGES,
  isSessionScrapsPageUrl,
} from '../features/sessionScraps/sessionScrapsBridge'
import {
  SESSION_LOOKBACK_MS,
  selectSessionScraps,
  type SessionScrapCandidate,
  type SessionScrapsAnswer,
} from '../features/sessionScraps/sessionScraps'

function replyWithWikipediaHandle(
  request: Promise<string>,
  reply: (response: { handle?: string; error?: string }) => void,
): void {
  request
    .then((handle) => reply({ handle }))
    .catch((error: unknown) =>
      reply({ error: error instanceof Error ? error.message : String(error) }),
    )
}

interface ScrapRecordBase {
  sources?: ScrapSource[]
  encounterCount?: number
  encounterDay?: string
  id: string
  key: string
  domain: string
  pageUrl: string
  ts: number
  pageTitle: string
  faviconUrl?: string
  position?: ScrapPosition
}

export type ScrapRecord = ScrapRecordBase &
  (
    | {
        kind: 'image'
        src: string
        contentHash?: string
        alt?: string
        naturalWidth: number
        naturalHeight: number
      }
    | {
        kind: 'button'
        text: string
        styles: Record<string, string>
        innerSvg?: string
        trailingSvg?: string
        backdropColor?: string
      }
    | {
        kind: 'svg-icon'
        markup: string
        width: number
        height: number
      }
    | {
        kind: 'heading'
        text: string
        level: 1 | 2 | 3
        styles: Record<string, string>
        backdropColor?: never
      }
    | {
        kind: 'cursor'
        url: string
        hotspotX?: number
        hotspotY?: number
      }
  )

const FEATURE_ACCESS_REFRESH_ALARM = 'refreshFeatureAccess'
const IMAGE_COPY_BACKFILL_ALARM = 'copyScrapImages'

/**
 * Image scraps from the lookback window, newest first, narrowed to one
 * browsing session for a hosted collage page.
 */
async function readSessionScraps(
  since: number | undefined,
  until: number | undefined,
): Promise<SessionScrapsAnswer> {
  const now = Date.now()
  const floor = now - SESSION_LOOKBACK_MS
  const candidates: SessionScrapCandidate[] = []
  let cursor: { ts: number; id: string } | undefined
  for (;;) {
    const page = await store.queryEventPage('element', 500, cursor)
    let reachedFloor = false
    for (const event of page.events) {
      if (event.ts < floor) {
        reachedFloor = true
        break
      }
      const scrap = toScrapRecord(event)
      if (scrap?.kind === 'image') candidates.push(scrap)
    }
    if (reachedFloor || !page.nextCursor) break
    cursor = page.nextCursor
  }
  return selectSessionScraps(candidates, { now, since, until })
}

function toScrapRecord(event: CollectionEvent): ScrapRecord | undefined {
  const kind = (event.data as { kind?: unknown } | null)?.kind
  if (
    kind !== 'image' &&
    kind !== 'button' &&
    kind !== 'svg-icon' &&
    kind !== 'heading' &&
    kind !== 'cursor'
  ) {
    return undefined
  }
  if (!event.domain) {
    throw new Error(`Scrap event ${event.id} is missing its domain`)
  }

  const data = event.data as ScrapEventData
  const base: ScrapRecordBase = {
    id: event.id,
    key: getScrapKey(data),
    domain: event.domain,
    pageUrl: event.meta.url,
    ts: event.ts,
    encounterDay: scrapEncounterDay(event.ts, event.meta.tz),
    pageTitle: data.pageTitle,
    ...(data.faviconUrl ? { faviconUrl: data.faviconUrl } : {}),
    ...(data.position ? { position: data.position } : {}),
  }

  switch (data.kind) {
    case 'image':
      return {
        ...base,
        kind: data.kind,
        src: data.src,
        ...(data.contentHash ? { contentHash: data.contentHash } : {}),
        ...(data.alt ? { alt: data.alt } : {}),
        naturalWidth: data.naturalWidth,
        naturalHeight: data.naturalHeight,
      }
    case 'button':
      return {
        ...base,
        kind: data.kind,
        text: data.text,
        styles: data.styles,
        ...(data.innerSvg ? { innerSvg: data.innerSvg } : {}),
        ...(data.trailingSvg ? { trailingSvg: data.trailingSvg } : {}),
        ...(data.backdropColor ? { backdropColor: data.backdropColor } : {}),
      }
    case 'svg-icon':
      return {
        ...base,
        kind: data.kind,
        markup: data.markup,
        width: data.width,
        height: data.height,
      }
    case 'heading':
      return {
        ...base,
        kind: data.kind,
        text: data.text,
        level: data.level,
        styles: data.styles,
      }
    case 'cursor':
      return {
        ...base,
        kind: data.kind,
        url: data.url,
        ...(data.hotspotX !== undefined ? { hotspotX: data.hotspotX } : {}),
        ...(data.hotspotY !== undefined ? { hotspotY: data.hotspotY } : {}),
      }
  }
}

/**
 * Runs work that rewrites stored history and drops the history page's saved
 * snapshots on both sides of it: before, so an interrupted run can't leave a
 * deleted site showing, and after, in case an open page saved one meanwhile.
 */
async function rewriteHistory<T>(work: () => Promise<T>): Promise<T> {
  await clearWalkingRecordCache()
  const result = await work()
  await clearWalkingRecordCache()
  return result
}

const store = new LocalEventStore()
const imageCopier = new ImageCopier(store)
// The fingerprint pass hands its downloads to the copier, so a new image
// scrap is downloaded once for both.
const imageFingerprints = new ImageFingerprints(store, (src, image) =>
  imageCopier.handDownload(src, image),
)

/** Tells every open scraps page to list the scraps again. */
function notifyScrapsChanged(): void {
  browser.runtime
    .sendMessage({ type: 'SCRAP_PHOTOS_UPDATED' })
    // Nobody is listening when no scraps page is open.
    .catch(() => {})
}

/** Drops the local pictures of deleted scraps; a failure never fails the delete. */
async function forgetScrapPictures(imageSrcs: string[]): Promise<void> {
  await imageCopier
    .forgetDeleted(imageSrcs)
    .catch((e) =>
      console.warn('[Background] could not drop scrap pictures:', e),
    )
}

const LOCAL_RAW_EVENT_RETENTION_ENABLED = false
const LOCAL_RAW_EVENT_RETENTION_DAYS = 30
const LOCAL_RAW_EVENT_RETENTION_MS =
  LOCAL_RAW_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000
const LOCAL_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000
const LOCAL_RETENTION_ALARM_PERIOD_MINUTES = 24 * 60
const LOCAL_RETENTION_ALARM = 'pruneLocalEvents'
const LOCAL_RETENTION_LAST_RUN_KEY = 'localRetentionLastRun'

let localRetentionRunning = false

async function getBrowserStorageUsageBytes(): Promise<number | null> {
  // Firefox ESR 140 omits storage.local.getBytesInUse, so this remains optional.
  // https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/StorageArea/getBytesInUse
  const storageArea = browser.storage.local as typeof browser.storage.local & {
    getBytesInUse?: (keys?: string | string[] | null) => Promise<number>
  }

  if (!storageArea.getBytesInUse) return null

  try {
    const bytes = await storageArea.getBytesInUse(null)
    return typeof bytes === 'number' ? bytes : null
  } catch {
    return null
  }
}

async function getExtensionLocalUsageBytes(): Promise<number | null> {
  const [originUsageBytes, browserStorageUsageBytes] = await Promise.all([
    typeof navigator !== 'undefined' && navigator.storage?.estimate
      ? navigator.storage
          .estimate()
          .then((estimate) =>
            typeof estimate.usage === 'number' ? estimate.usage : null,
          )
          .catch(() => null)
      : Promise.resolve(null),
    getBrowserStorageUsageBytes(),
  ])

  const usageParts = [originUsageBytes, browserStorageUsageBytes].filter(
    (bytes): bytes is number => typeof bytes === 'number',
  )

  if (usageParts.length === 0) return null
  return usageParts.reduce((sum, bytes) => sum + bytes, 0)
}

function isCollectionEventType(value: unknown): value is CollectionEventType {
  return (
    typeof value === 'string' &&
    (getValidEventTypes() as string[]).includes(value)
  )
}

let uploadFlush: Promise<void> | null = null
let uploadFlushFollowUp: Promise<void> | null = null

// Single-flight: every tab asks for a flush, and two concurrent drains would
// read and upload the same pending events. A request that arrives during a
// drain shares one follow-up drain that starts after the current one ends.
function flushPendingUploads(): Promise<void> {
  if (!uploadFlush) {
    uploadFlush = drainPendingUploads().finally(() => {
      uploadFlush = null
    })
    return uploadFlush
  }
  uploadFlushFollowUp ??= uploadFlush.then(() => {
    uploadFlushFollowUp = null
    return flushPendingUploads()
  })
  return uploadFlushFollowUp
}

let uploadHolds = 0

/**
 * Runs a deletion with no upload under way, so an event already read for
 * uploading can't reach the server after its deletion there.
 */
async function withUploadsHeld<T>(run: () => Promise<T>): Promise<T> {
  uploadHolds++
  try {
    await uploadFlush
    return await run()
  } finally {
    uploadHolds--
    void flushPendingUploads()
  }
}

/** Which of these events may leave this device under the choices in place now. */
async function sharingFor(
  events: CollectionEvent[],
): Promise<(event: CollectionEvent) => boolean> {
  const types = Array.from(new Set(events.map((e) => e.type)))
  const keys = types.map((t) => collectionModeStorageKey(t))
  const result = await browser.storage.local.get([...keys, SITE_SETTINGS_KEY])
  const siteSettings = parseSiteSettings(result[SITE_SETTINGS_KEY])
  return (e) => {
    if (!supportsSharedCollection(e.type)) return false
    // Sites set to "just me" (or off) keep their events on this device.
    if (siteLevelFor(siteSettings, e.meta?.url ?? '') !== 'everyone') {
      return false
    }
    const mode = normalizeCollectionMode(
      e.type,
      result[collectionModeStorageKey(e.type)],
    )
    return mode === 'shared'
  }
}

/**
 * Stores newly collected events. One kept on this device is settled as it is
 * stored: left pending, it would be sent if uploads were failing and sharing
 * was turned on before they recovered.
 */
async function storeCollectedEvents(
  events: CollectionEvent[],
): Promise<CollectionEvent[]> {
  const isShared = await sharingFor(events)
  return store.addEvents(
    events.map((event) =>
      isShared(event) ? event : { ...event, uploaded: true },
    ),
  )
}

async function drainPendingUploads(): Promise<void> {
  if (uploadHolds > 0) return
  try {
    const pending = await store.getPendingEvents(500)
    if (pending.length === 0) return

    const isShared = await sharingFor(pending)
    const uploadable = pending.filter(isShared)

    // Settled before the upload, which can fail for hours: an event kept local
    // now must not be sent when the person starts sharing later.
    const uploadableIds = new Set(uploadable.map((e) => e.id))
    const keptLocal = pending.filter((e) => !uploadableIds.has(e.id))
    if (keptLocal.length > 0) {
      await store.markEventsAsUploaded(keptLocal.map((e) => e.id))
    }
    if (uploadable.length === 0) return

    await uploadEvents(uploadable)
    // Batches the worker rejected outright are marked too: they stay in local
    // history but are not sent again.
    await store.markEventsAsUploaded([...uploadableIds])
  } catch (e) {
    console.error('[Background] flushPendingUploads error:', e)
  }
}

async function runLocalRetention(
  options: { force?: boolean } = {},
): Promise<void> {
  if (localRetentionRunning) return

  localRetentionRunning = true
  try {
    const now = Date.now()
    if (!options.force) {
      const result = await browser.storage.local.get(
        LOCAL_RETENTION_LAST_RUN_KEY,
      )
      const lastRun = result[LOCAL_RETENTION_LAST_RUN_KEY]
      if (
        typeof lastRun === 'number' &&
        now - lastRun < LOCAL_RETENTION_INTERVAL_MS
      ) {
        return
      }
    }

    await flushPendingUploads()
    await store.ensureHistoricalStats()

    const cutoffTs = now - LOCAL_RAW_EVENT_RETENTION_MS
    const deleted = await store.pruneUploadedEventsOlderThan(cutoffTs)
    await browser.storage.local.set({
      [LOCAL_RETENTION_LAST_RUN_KEY]: Date.now(),
    })

    if (VERBOSE && deleted > 0) {
      console.log(
        `[Background] Pruned ${deleted} uploaded local events older than ${LOCAL_RAW_EVENT_RETENTION_DAYS} days`,
      )
    }
  } catch (e) {
    console.error('[Background] local retention error:', e)
  } finally {
    localRetentionRunning = false
  }
}

let identityInitialization: Promise<void> | null = null

// Creating an alarm replaces any alarm with the same name and restarts its
// schedule. The service worker starts often, so alarms are created only when
// missing or when their period changed; otherwise long-period alarms would be
// pushed back on every start and rarely fire.
function ensureAlarm(name: string, info: Alarms.CreateAlarmInfoType): void {
  browser.alarms
    .get(name)
    .then((existing) => {
      if (existing && existing.periodInMinutes === info.periodInMinutes) return
      browser.alarms.create(name, info)
    })
    .catch((e) => {
      console.error(`[Background] failed to schedule alarm ${name}:`, e)
    })
}

export default defineBackground(() => {
  // Storage durability is provided by the `unlimitedStorage` permission
  // declared in wxt.config.ts — Chromium's quota manager exempts extensions
  // with this permission from both quota caps and automatic eviction.
  //
  // navigator.storage.persist() is deliberately NOT called here: it returns
  // false in extensions regardless of actual protection status (known
  // Chromium issue #357622670), so it's a misleading signal to rely on.

  // Chromium opt-in: send new browser tabs to the walking record instead of
  // the default new tab page. Firefox declares the walking record as its new
  // tab in the manifest, so redirecting there would only fight it.
  if (!import.meta.env.FIREFOX) initNewTabTakeover()
  initSlowModeInterception()

  // Forward the manifest "open-inventory" command to the active tab's content script.
  // Manifest commands are browser-routed, so this works reliably on every page.
  // (browser.commands is absent in some environments — e.g. the test runner — so guard it.)
  browser.commands?.onCommand.addListener(async (command) => {
    if (command !== 'open-inventory') return
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true,
    })
    if (tab?.id != null) {
      try {
        await browser.tabs.sendMessage(tab.id, { type: 'wwo:open-inventory' })
      } catch {
        // No content script on this page (e.g. chrome:// or the web store) — ignore.
      }
    }
  })

  // Single-page apps change URL through the History API, which the content
  // script cannot observe from its isolated world.
  relaySameDocumentNavigations(browser.webNavigation, (tabId, message, options) =>
    browser.tabs.sendMessage(tabId, message, options),
  )

  // Extension lifecycle
  browser.runtime.onInstalled.addListener((details) => {
    if (details.reason === 'install') {
      recordAnnouncementInstall().catch((e) => {
        console.warn('Failed to record extension install time', e)
      })
      // First time installation - setup default identity
      initializePlayerIdentity()
        .then(() => runDeviceSyncPass())
        .then((synced) => {
          initializeIdentityServices()
          // On iPhone, the other copy of the extension may already be set up;
          // taking its identity means there is nothing left to set up here.
          if (synced?.adoptedIdentity) return
          const url = browser.runtime.getURL('setup.html')
          browser.tabs.create({ url }).catch((e) => {
            console.warn('Failed to open setup page on install', e)
          })
        })
    } else if (details.reason === 'update') {
      // Extension updated — ensure key is upgraded, then sync
      initializePlayerIdentity().then(() => initializeIdentityServices())
      grandfatherNewTabTakeover(details.previousVersion).catch((e) => {
        console.warn('Failed to carry over the new tab preference', e)
      })
      // Earlier versions wrote a migration marker for every site visited;
      // they are removed once, on the first update that no longer writes them.
      removeSiteMigrationMarkers(browser.storage.local).catch((e) => {
        console.warn('Failed to remove site migration markers', e)
      })
    } else {
      initializePlayerIdentity().then(() => initializeIdentityServices())
    }
  })

  // Set up 5-minute milestone check alarm (backstop for non-navigation
  // milestones like cursor distance and screen time). Domain milestones
  // additionally fire on navigation — see scheduleMilestoneCheck.
  ensureAlarm('checkMilestones', { periodInMinutes: 5 })
  ensureAlarm(FEATURE_ACCESS_REFRESH_ALARM, { periodInMinutes: 60 })
  // Copies images for scraps collected before local copies existed. The pass
  // finishes once; later alarms only pick up pictures the browser stopped
  // the background before copying.
  ensureAlarm(IMAGE_COPY_BACKFILL_ALARM, {
    delayInMinutes: 1,
    periodInMinutes: 10,
  })
  sharedContainer()
    .then(async (shared) => {
      if (!shared) return
      ensureAlarm(DEVICE_SYNC_ALARM, {
        delayInMinutes: 1,
        periodInMinutes: DEVICE_SYNC_PERIOD_MINUTES,
      })
      // The identity is settled first, so a sync that takes the other side's
      // identity is never overwritten by one minted here a moment later.
      await initializePlayerIdentity()
      return runDeviceSyncPass({ skipIfRanWithinMs: 2 * 60 * 1000 })
    })
    .catch((e) => console.warn('[Background] device sync startup error:', e))
  if (LOCAL_RAW_EVENT_RETENTION_ENABLED) {
    ensureAlarm(LOCAL_RETENTION_ALARM, {
      periodInMinutes: LOCAL_RETENTION_ALARM_PERIOD_MINUTES,
    })
  }

  browser.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === 'checkMilestones') {
      await runGuardedMilestoneCheck()
      return
    }

    if (alarm.name === FEATURE_ACCESS_REFRESH_ALARM) {
      await refreshExperimentAccess().catch(() => {})
      return
    }

    if (alarm.name === IMAGE_COPY_BACKFILL_ALARM) {
      await imageCopier.dropLeftovers()
      await imageCopier.resumeWaiting()
      await imageCopier.backfill()
      return
    }

    if (alarm.name === DEVICE_SYNC_ALARM) {
      await runDeviceSyncPass()
      return
    }

    if (
      LOCAL_RAW_EVENT_RETENTION_ENABLED &&
      alarm.name === LOCAL_RETENTION_ALARM
    ) {
      await runLocalRetention({ force: true })
    }
  })

  if (LOCAL_RAW_EVENT_RETENTION_ENABLED) {
    runLocalRetention().catch((e) => {
      console.error('[Background] local retention startup error:', e)
    })
  }

  // Single-flight + 1s trailing debounce. Rapid navigation events coalesce
  // into one check, and we never run two checks concurrently (the function
  // reads-modifies-writes shared state). The milestone alarm goes through the
  // same guard.
  let milestoneCheckRunning = false
  let milestoneCheckQueued = false
  let milestoneCheckTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleMilestoneCheck() {
    if (milestoneCheckTimer) return
    milestoneCheckTimer = setTimeout(() => {
      milestoneCheckTimer = null
      runGuardedMilestoneCheck().catch((e) => {
        console.error('[Background] milestone check error:', e)
      })
    }, 1000)
  }

  async function runGuardedMilestoneCheck() {
    if (milestoneCheckRunning) {
      milestoneCheckQueued = true
      return
    }
    milestoneCheckRunning = true
    try {
      await runMilestoneCheck()
    } finally {
      milestoneCheckRunning = false
      if (milestoneCheckQueued) {
        milestoneCheckQueued = false
        scheduleMilestoneCheck()
      }
    }
  }

  // Ensure player identity has an ECDSA keypair. Single-flight, because
  // install and the startup device sync both ask at once, and two callers
  // would each mint a different identity.
  function initializePlayerIdentity() {
    identityInitialization ??= ensurePlayerIdentity()
      .then(() => undefined)
      .catch((error) => {
        console.error('Failed to initialize player identity:', error)
      })
      .finally(() => {
        identityInitialization = null
      })
    return identityInitialization
  }

  // Sync participant identity color to server on startup.
  async function syncIdentityToServer() {
    try {
      await syncStoredPlayerColor()
    } catch {}
  }

  async function updateExperimentBadge() {
    if (!browser.action) return
    const states = await getAllFeatureStates()
    const experimentsActive = FEATURE_IDS.some(
      (feature) =>
        states[feature].source !== 'released' && states[feature].enabled,
    )
    await browser.action.setBadgeText({ text: experimentsActive ? 'LAB' : '' })
    if (experimentsActive) {
      await browser.action.setBadgeBackgroundColor({ color: '#b85c38' })
      await browser.action.setTitle({ title: 'we were online · experiments active' })
    } else {
      await browser.action.setTitle({ title: 'we were online' })
    }
  }

  async function refreshExperimentAccess() {
    const identity = await getPublicPlayerIdentity()
    if (import.meta.env.MODE !== 'development' && identity?.publicKey) {
      await refreshFeatureAccess(identity.publicKey)
    }
    await updateExperimentBadge()
  }

  async function initializeIdentityServices() {
    await Promise.all([
      syncIdentityToServer(),
      refreshExperimentAccess().catch(() => updateExperimentBadge()),
    ])
  }

  // Shares identity, history, scraps and collages with the other copy of the
  // extension on this iPhone (Safari's, or the one inside the app). A no-op
  // everywhere else.
  async function runDeviceSyncPass(
    options: { skipIfRanWithinMs?: number } = {},
  ) {
    try {
      const result = await syncDevices(store, options)
      if (!result) return null
      imageCopier.finishDeletions()
      if (result.adoptedIdentity) await initializeIdentityServices()
      if (result.importedScraps.length > 0) {
        void imageCopier.expect(result.importedScraps)
        imageCopier.noteCollected(result.importedScraps)
        await imageFingerprints.process(result.importedScraps).catch(() => {})
        notifyScrapsChanged()
      }
      return result
    } catch (e) {
      console.warn('[Background] device sync failed:', e)
      return null
    }
  }

  updateExperimentBadge().catch(() => {})

  browser.storage.onChanged?.addListener((changes, areaName) => {
    if (
      areaName === 'local' &&
      (changes[FEATURE_ACCESS_STORAGE_KEY] ||
        changes[FEATURE_OVERRIDES_STORAGE_KEY])
    ) {
      updateExperimentBadge().catch(() => {})
    }
    // Finishing setup here is what the other copy of the extension on this
    // iPhone waits for, so it hears now rather than on the next alarm.
    if (areaName === 'local' && changes.onboarding_complete?.newValue) {
      runDeviceSyncPass().catch(() => {})
    }
  })

  // Hydrate cursor_color onto locally-stored events from the user's identity.
  // All events in the local store are from this user (possibly under different
  // pids due to identity migration), so we apply the color unconditionally.
  async function hydrateCursorColor(
    events: CollectionEvent[],
  ): Promise<CollectionEvent[]> {
    if (events.length === 0) return events
    const playerIdentity = await getPublicPlayerIdentity()
    const cursorColor = playerIdentity?.playerStyle?.colorPalette?.[0]
    if (!cursorColor) return events
    for (const evt of events) {
      evt.meta.cursor_color = cursorColor
    }
    return events
  }

  // Cross-site messaging coordination
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const reply = sendResponse as (response?: any) => void
    if (message.type === 'GET_SLOW_MODE_HOSTED_RIDE') {
      if (
        typeof message.rideId !== 'string' ||
        !sender.tab?.url ||
        !isHostedCommuteUrl(sender.tab.url)
      ) {
        reply(null)
        return
      }
      browser.storage.local
        .get([SLOW_MODE_SETTINGS_KEY, SLOW_MODE_STATE_KEY])
        .then((stored) => {
          const ride = normalizeSlowModeState(
            stored[SLOW_MODE_STATE_KEY],
          ).rides.find((candidate) => candidate.id === message.rideId)
          if (!ride) return null
          return {
            rideId: ride.id,
            destinationDomain: ride.destinationDomain,
            stopVisibility: normalizeSlowModeSettings(
              stored[SLOW_MODE_SETTINGS_KEY],
            ).stopVisibility,
          }
        })
        .then(reply)
        .catch(() => reply(null))
      return true
    }

    if (message.type === 'SLOW_MODE_RIDE_OUTCOME') {
      if (
        typeof message.rideId !== 'string' ||
        !isSlowModeRideOutcome(message.outcome) ||
        (message.navigate === true &&
          (!sender.tab?.url || !isHostedCommuteUrl(sender.tab.url)))
      ) {
        reply({ success: false })
        return
      }
      browser.storage.local
        .get(SLOW_MODE_STATE_KEY)
        .then(async (stored) => {
          const state = normalizeSlowModeState(stored[SLOW_MODE_STATE_KEY])
          const ride = state.rides.find(
            (candidate) => candidate.id === message.rideId,
          )
          if (!ride) return false
          await browser.storage.local.set({
            [SLOW_MODE_STATE_KEY]: updateSlowModeRide(
              state,
              message.rideId,
              message.outcome,
            ),
          })
          if (message.navigate === true && sender.tab?.id != null) {
            await browser.tabs.update(sender.tab.id, {
              url: ride.destinationUrl,
            })
          }
          return true
        })
        .then((success) => reply({ success }))
        .catch((error) => {
          console.warn('[Slow Mode] failed to update ride log:', error)
          reply({ success: false })
        })
      return true
    }

    if (message.type === 'GET_SESSION_ID') {
      getSessionId().then(reply)
      return true
    }

    if (message.type === 'GET_PUBLIC_PLAYER_IDENTITY') {
      getPublicPlayerIdentity().then(reply)
      return true // Will respond asynchronously
    }

    if (message.type === 'GET_PLAYER_PROFILE') {
      getPlayerProfile().then(reply)
      return true // Will respond asynchronously
    }

    if (message.type === 'GET_OR_CREATE_WIKIPEDIA_HANDLE') {
      replyWithWikipediaHandle(getOrCreateWikipediaHandle(), reply)
      return true
    }

    if (message.type === 'REROLL_WIKIPEDIA_HANDLE') {
      replyWithWikipediaHandle(rerollWikipediaHandle(), reply)
      return true
    }

    if (message.type === 'SET_WIKIPEDIA_HANDLE') {
      replyWithWikipediaHandle(setWikipediaHandle(message.title), reply)
      return true
    }

    if (message.type === 'UPDATE_SITE_DISCOVERY') {
      readCollectionModes(getValidEventTypes())
        .then((modes) => {
          // With nothing being collected, visited sites are not listed either.
          if (Object.values(modes).every((mode) => mode === 'off')) return
          return recordDiscoveredSite(message.domain)
        })
        .then(() => reply())
        .catch(() => reply())
      return true
    }

    if (message.type === 'OPEN_TAB') {
      browser.tabs
        .create({ url: message.url })
        .then(() => reply({ success: true }))
      return true
    }

    if (message.type === 'CAPTURE_PAGE_PORTRAIT') {
      // Use the sender's window id explicitly. Without it, captureVisibleTab
      // falls back to the current focused window, which Arc's window model
      // (Spaces, Little Arc, split view) handles poorly and often returns
      // "No active web contents" on.
      const windowId = sender?.tab?.windowId
      const capture =
        windowId != null
          ? browser.tabs.captureVisibleTab(windowId, { format: 'png' })
          : // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-ignore: captureVisibleTab overloads vary between polyfill types
            browser.tabs.captureVisibleTab({ format: 'png' })
      capture
        .then((dataUrl: string) => {
          reply({ dataUrl })
        })
        .catch((err: Error) => {
          reply({ error: err.message })
        })
      return true
    }

    if (message.type === 'STORE_EVENTS') {
      const events = (message.events || []) as CollectionEvent[]
      storeCollectedEvents(events)
        .then((inserted) => {
          void imageCopier.expect(inserted)
          // Copies are queued once fingerprinting has handed over its
          // downloads, whether or not it succeeded.
          void imageFingerprints
            .process(inserted)
            .then(() => {
              if (inserted.some((event) => event.type === 'element'))
                notifyScrapsChanged()
            })
            .catch((error) =>
              console.warn(
                '[Background] Photo fingerprint update failed:',
                error,
              ),
            )
            .finally(() => imageCopier.noteCollected(inserted))
          // A navigation focus is the canonical "user is now looking at this
          // domain" signal — the moment a domain-visit milestone could fire
          // with the right tab in front. Trigger an immediate check (cooldown
          // and debounce keep this cheap).
          const hasNavFocus = events.some(
            (e) =>
              e.type === 'navigation' && (e.data as any)?.event === 'focus',
          )
          if (hasNavFocus) scheduleMilestoneCheck()
          reply({ success: true })
        })
        .catch((e) => {
          console.error('[Background] STORE_EVENTS error:', e)
          reply({ success: false })
        })
      return true
    }

    if (message.type === 'FLUSH_PENDING_UPLOADS') {
      flushPendingUploads()
        .then(() => reply({ success: true }))
        .catch((e) => {
          console.error('[Background] FLUSH_PENDING_UPLOADS error:', e)
          reply({ success: false })
        })
      return true
    }

    if (message.type === FETCH_SERVER_EVENTS_MESSAGE) {
      // Content scripts read shared events through here: their own fetch
      // carries the page's Origin, which the Worker refuses.
      // Exactly one scope: a whole site (domain) or one page (urlHashes).
      const hasDomain = typeof message.domain === 'string'
      const hasUrlHashes =
        Array.isArray(message.urlHashes) &&
        message.urlHashes.every((hash: unknown) => typeof hash === 'string') &&
        parseUrlHashes(formatUrlHashes(message.urlHashes)) !== null
      if (
        hasDomain === hasUrlHashes ||
        (message.domain !== undefined && !hasDomain) ||
        (message.urlHashes !== undefined && !hasUrlHashes) ||
        !isCollectionEventType(message.eventType) ||
        typeof message.limit !== 'number' ||
        !Number.isFinite(message.limit) ||
        message.limit <= 0
      ) {
        reply({ ok: false, error: 'Could not load shared trails: bad request' })
        return
      }
      fetchRecentServerEvents(
        hasUrlHashes
          ? { urlHashes: message.urlHashes, type: message.eventType, limit: message.limit }
          : { domain: message.domain, type: message.eventType, limit: message.limit },
      )
        .then((events) => reply({ ok: true, events }))
        .catch((error: unknown) =>
          reply({
            ok: false,
            error:
              error instanceof Error
                ? error.message
                : 'Could not load shared trails',
          }),
        )
      return true
    }

    if (message.type === 'GET_RECENT_EVENTS') {
      const domain = message.domain as string
      store
        .queryByDomain(domain, { type: 'cursor', limit: 200 })
        .then(hydrateCursorColor)
        .then((events) => reply({ success: true, events }))
        .catch((e) => {
          console.error('[Background] GET_RECENT_EVENTS error:', e)
          reply({ success: false, events: [] })
        })
      return true
    }

    if (message.type === 'GET_SCRAPS') {
      const limit = message.options?.limit ?? 200
      const cursor = message.options?.cursor
      const range = message.options?.range
      store
        .queryEventPage('element', limit, cursor, range)
        .then(({ events, nextCursor }) =>
          reply({
            scraps: events.flatMap((event): ScrapRecord[] => {
              const scrap = toScrapRecord(event)
              return scrap ? [scrap] : []
            }),
            nextCursor,
          }),
        )
        .catch((e) => {
          console.error('[Background] GET_SCRAPS error:', e)
          reply({ scraps: [], error: String(e) })
        })
      return true
    }

    if (message.type === 'GET_SESSION_SCRAPS') {
      if (
        !sender.tab?.url ||
        !isSessionScrapsPageUrl(sender.tab.url, ALLOW_LOCAL_SESSION_SCRAPS_PAGES)
      ) {
        reply(null)
        return
      }
      readSessionScraps(
        typeof message.since === 'number' ? message.since : undefined,
        typeof message.until === 'number' ? message.until : undefined,
      )
        .then(reply)
        .catch((e) => {
          console.error('[Background] GET_SESSION_SCRAPS error:', e)
          reply(null)
        })
      return true
    }

    if (message.type === 'DELETE_SCRAPS') {
      // Only the extension's own pages may delete; a content script runs
      // beside arbitrary sites and has no reason to.
      if (!sender.url?.startsWith(browser.runtime.getURL('/'))) {
        reply({ error: 'DELETE_SCRAPS is only accepted from extension pages' })
        return true
      }
      const ids: unknown = message.ids
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
        reply({ error: 'DELETE_SCRAPS needs a list of scrap ids' })
        return true
      }
      store
        .deleteScrapEvents(ids, { everyEncounter: true })
        .then(async (removed) => {
          await recordScrapDeletions([...new Set([...ids, ...removed.ids])]).catch(
            (e) =>
              console.warn('[Background] could not record scrap deletions:', e),
          )
          await forgetScrapPictures(removed.imageSrcs)
          reply({ deleted: removed.ids.length, ids: removed.ids })
          notifyScrapsChanged()
          // Tells the other copy of the extension on this iPhone right away.
          runDeviceSyncPass().catch(() => {})
        })
        .catch((e) => {
          console.error('[Background] DELETE_SCRAPS error:', e)
          reply({ error: String(e) })
        })
      return true
    }

    // Pages ask before showing what may have changed on the other copy of the
    // extension on this iPhone: the popup before offering setup, and the
    // scraps page before listing scraps. Elsewhere there is nothing to sync.
    if (message.type === 'SYNC_DEVICES') {
      runDeviceSyncPass()
        .then((result) =>
          reply({
            synced: result !== null,
            adoptedIdentity: result?.adoptedIdentity ?? false,
          }),
        )
        .catch((e) => reply({ error: String(e) }))
      return true
    }

    if (message.type === 'GET_SCRAP_COUNT') {
      store
        .countDistinctScraps()
        .then((total) => reply({ total }))
        .catch((e) => {
          console.error('[Background] GET_SCRAP_COUNT error:', e)
          reply({ error: String(e) })
        })
      return true
    }

    if (message.type === 'GET_DOMAIN_STATS') {
      const domain = message.domain as string
      const rawUrl = message.url as string | undefined
      const normalizedUrl = rawUrl ? normalizeUrl(rawUrl) : undefined
      const includePageSessions = message.includePageSessions === true
      ;(async () => {
        try {
          // Screen time and hour buckets are pre-computed in domain_stats (O(1)).
          // Cursor distance requires scanning cursor events (capped at 2000).
          // Page-level aggregates provide per-page time for the stats page's
          // expanded domain view (also pre-computed, key range scan).
          const [agg, cursorEvents, pageAggs] = await Promise.all([
            store.getSessionStats(domain, normalizedUrl).catch(() => null),
            queryCursorEventsForPortrait(store, domain, rawUrl),
            includePageSessions
              ? store.getPageStats(domain).catch(() => [] as never[])
              : Promise.resolve([] as never[]),
          ])

          // Only return null stats when there is truly no data at all.
          // PortraitCard interprets totalTimeMs === null as "loading" —
          // returning null here when we just have zero time would cause
          // the card to appear stuck forever.
          if (!agg && cursorEvents.length === 0) {
            reply({ success: true, stats: null })
            return
          }

          const hourBuckets = agg?.hourBuckets ?? new Array(24).fill(0)

          const cursorDistancePx = calculateCursorDistance(cursorEvents)

          // Build per-page breakdown from page-level aggregates for the stats
          // page's expanded domain view. Each page aggregate yields one entry
          // per session so computeTopPages() can sum and count correctly.
          let sessions:
            | Array<{
                url: string
                focusTs: number
                blurTs: number
                durationMs: number
              }>
            | undefined
          if (includePageSessions) {
            sessions = []
            for (const p of pageAggs) {
              const url = p.key.slice(domain.length + 2) // strip "domain::" prefix → normalizedUrl
              // Emit one synthetic session per recorded session so visit counts are accurate
              const perSessionMs =
                p.sessionCount > 0
                  ? p.totalTimeMs / p.sessionCount
                  : p.totalTimeMs
              for (let i = 0; i < Math.max(1, p.sessionCount); i++) {
                sessions.push({
                  url,
                  focusTs: p.firstVisit,
                  blurTs: p.lastVisit,
                  durationMs: perSessionMs,
                })
              }
            }
          }

          const dateRange =
            agg?.firstVisit && agg?.lastVisit
              ? {
                  oldest: new Date(agg.firstVisit).toISOString(),
                  newest: new Date(agg.lastVisit).toISOString(),
                }
              : null

          reply({
            success: true,
            stats: {
              domain,
              totalTimeMs: agg?.totalTimeMs ?? 0,
              hourBuckets,
              cursorDistancePx,
              eventCounts: agg?.eventsByType ?? {},
              dateRange,
              ...(sessions ? { sessions } : {}),
              // Only include uniquePageCount for domain-level stats (not page-level)
              uniquePageCount: normalizedUrl
                ? undefined
                : (agg?.uniqueUrlCount ?? 0),
            },
          })
        } catch (e) {
          console.error('[Background] GET_DOMAIN_STATS error:', e)
          reply({ success: false })
        }
      })()
      return true
    }

    if (message.type === 'GET_GLOBAL_STATS') {
      // Tabs report on their own schedule, so the running total sees one tab's
      // focus before another's blur and loses time. Read it from the events.
      Promise.all([store.getGlobalStats(), store.getScreenTime()])
        .then(([agg, screenTime]) => {
          if (!agg) {
            reply({ success: true, stats: null })
            return
          }
          reply({
            success: true,
            stats: {
              totalTimeMs: screenTime.totalMs,
              hourBuckets: hourBucketsForSessions(screenTime.sessions),
              sessionCount: screenTime.sessions.length,
              eventsByType: agg.eventsByType,
              firstVisit: agg.firstVisit,
              lastVisit: agg.lastVisit,
              uniqueUrlCount: agg.uniqueUrlCount,
            },
          })
        })
        .catch((e) => {
          console.error('[Background] GET_GLOBAL_STATS error:', e)
          reply({ success: false })
        })
      return true
    }

    if (message.type === 'GET_STORAGE_STATS') {
      Promise.all([store.getStorageStats(), getExtensionLocalUsageBytes()])
        .then(([stats, localUsageBytes]) => {
          reply({
            success: true,
            stats: {
              ...stats,
              localUsageBytes,
            },
          })
        })
        .catch((e) => {
          console.error('[Background] GET_STORAGE_STATS error:', e)
          reply({ success: false })
        })
      return true
    }

    if (message.type === 'CLEAR_ALL_EVENTS') {
      rewriteHistory(() => store.clearAll())
        .then(async () => {
          await Promise.all([
            forgetDiscoveredSites(() => true),
            imageCopier
              .forgetAll()
              .catch((e) =>
                console.warn('[Background] could not drop scrap pictures:', e),
              ),
          ])
          reply({ success: true })
          notifyScrapsChanged()
        })
        .catch((e) => {
          console.error('[Background] CLEAR_ALL_EVENTS error:', e)
          reply({ success: false })
        })
      return true
    }

    if (message.type === 'GET_DAY_COUNTS') {
      store
        .countEventsByDay()
        .then((counts) =>
          reply({ success: true, counts: Object.fromEntries(counts) }),
        )
        .catch((e) => {
          console.error('[Background] GET_DAY_COUNTS error:', e)
          reply({ success: false, counts: {} })
        })
      return true
    }

    if (message.type === 'GET_SCREEN_TIME') {
      const options = (message.options || {}) as Pick<
        QueryOptions,
        'startTs' | 'endTs'
      >
      store
        .getScreenTime(options)
        .then((result) => reply({ success: true, ...result }))
        .catch((e) => {
          console.error('[Background] GET_SCREEN_TIME error:', e)
          reply({
            success: false,
            error:
              e instanceof Error
                ? e.message
                : 'Local screen time is unavailable.',
            totalMs: 0,
            sessions: [],
          })
        })
      return true
    }

    if (message.type === 'GET_EVENT_PAGE') {
      store
        .queryEventPage(
          message.eventType as CollectionEventType,
          message.limit,
          message.cursor,
          message.range,
        )
        .then(async ({ events, nextCursor }) =>
          reply({
            success: true,
            events: await hydrateCursorColor(events),
            nextCursor,
          }),
        )
        .catch((e) => {
          console.error('[Background] GET_EVENT_PAGE error:', e)
          reply({ success: false })
        })
      return true
    }

    if (message.type === 'GET_WALKING_RECORD_EVENTS') {
      const options = (message.options || {}) as Pick<
        QueryOptions,
        'startTs' | 'endTs'
      >
      store
        .getWalkingRecordEvents(options)
        .then((result) => reply({ success: true, ...result }))
        .catch((e) => {
          console.error('[Background] GET_WALKING_RECORD_EVENTS error:', e)
          reply({
            success: false,
            error:
              e instanceof Error ? e.message : 'Local activity is unavailable.',
            events: [],
            cursorDistancePx: 0,
            activity: [],
            sessions: [],
          })
        })
      return true
    }

    if (message.type === 'GET_WALKING_RECORD_MOVEMENT') {
      const targets = (message.targets || []) as WalkingRecordTraceTarget[]
      store
        .getWalkingRecordMovement(targets)
        .then(async (movement) => ({
          ...movement,
          landscapePaths: await Promise.all(
            movement.landscapePaths.map(hydrateCursorColor),
          ),
        }))
        .then((movement) => reply({ success: true, ...movement }))
        .catch((e) => {
          console.error('[Background] GET_WALKING_RECORD_MOVEMENT error:', e)
          reply({
            success: false,
            traces: [],
            landscapePaths: [],
          })
        })
      return true
    }

    if (message.type === 'QUERY_EVENTS_BY_DOMAIN') {
      const domain = message.domain as string
      const options = (message.options || {}) as QueryOptions
      store
        .queryByDomain(domain, options)
        .then(hydrateCursorColor)
        .then((events) => reply({ success: true, events }))
        .catch((e) => {
          console.error('[Background] QUERY_EVENTS_BY_DOMAIN error:', e)
          reply({ success: false, events: [] })
        })
      return true
    }

    if (message.type === 'QUERY_EVENTS_BY_URL') {
      const url = message.url as string
      const options = (message.options || {}) as QueryOptions
      store
        .queryByUrl(url, options)
        .then(hydrateCursorColor)
        .then((events) => reply({ success: true, events }))
        .catch((e) => {
          console.error('[Background] QUERY_EVENTS_BY_URL error:', e)
          reply({ success: false, events: [] })
        })
      return true
    }

    if (message.type === 'GET_ALL_DOMAINS') {
      store
        .getAllDomains()
        .then((domains) => reply({ success: true, domains }))
        .catch((e) => {
          console.error('[Background] GET_ALL_DOMAINS error:', e)
          reply({
            success: false,
            error:
              e instanceof Error ? e.message : 'Local places are unavailable.',
            domains: [],
          })
        })
      return true
    }

    if (message.type === 'EXPORT_EVENT_PAGE') {
      // Export reads history a page at a time: one message holding every
      // event (or the whole compressed file) exceeds the browser's message
      // size limit for large profiles.
      const afterId =
        typeof message.afterId === 'string' ? message.afterId : null
      const limit = Math.min(
        Math.max(Number(message.limit) || EXPORT_PAGE_SIZE, 1),
        EXPORT_PAGE_SIZE,
      )
      store
        .getEventPage(afterId, limit)
        .then((page) => reply({ success: true, ...page }))
        .catch((e) => {
          console.error('[Background] EXPORT_EVENT_PAGE error:', e)
          reply({ success: false, error: String(e) })
        })
      return true
    }

    if (message.type === 'IMPORT_EVENT_BATCH') {
      ;(async () => {
        try {
          const events = message.events as CollectionEvent[]
          const stored = await store.addImportedEventBatch(
            events,
            message.importSize,
          )
          reply({
            success: true,
            imported: stored.length,
            alreadyHeld: events.length - stored.length,
            scrapsAdded: stored.some((event) => event.type === 'element'),
          })
        } catch (e) {
          console.error('[Background] IMPORT_EVENT_BATCH error:', e)
          reply({ success: false, error: String(e) })
        }
      })()
      return true
    }

    if (message.type === 'IMPORT_STILL_RUNNING') {
      store.importStillRunning()
      reply({ success: true })
      return true
    }

    if (message.type === 'FINISH_IMPORT') {
      ;(async () => {
        try {
          // Report to the settings page at most four times a second, and on every step change.
          let lastStep = ''
          let lastSentAt = 0
          await rewriteHistory(() =>
            store.finishImport((progress) => {
              const now = Date.now()
              if (progress.step === lastStep && now - lastSentAt < 250) return
              lastStep = progress.step
              lastSentAt = now
              browser.runtime
                .sendMessage({ type: 'IMPORT_STATS_PROGRESS', ...progress })
                .catch(() => {})
            }),
          )
          if (message.scrapsAdded) {
            notifyScrapsChanged()
          }
          // The imported person's color and beta features apply right away
          // instead of on the next hourly refresh.
          if (message.becameYou) {
            initializeIdentityServices().catch((e) =>
              console.warn('[Background] refreshing the imported identity failed:', e),
            )
          }
          reply({ success: true })
        } catch (e) {
          console.error('[Background] FINISH_IMPORT error:', e)
          reply({ success: false, error: String(e) })
        }
      })()
      return true
    }

    if (message.type === 'DELETE_SITE_DATA') {
      // Only the extension's own pages may delete history.
      if (!sender.url?.startsWith(browser.runtime.getURL('/'))) {
        reply({ success: false, error: 'DELETE_SITE_DATA is only accepted from extension pages' })
        return true
      }
      const host = normalizeSiteHost(String(message.host ?? ''))
      if (!host) {
        reply({ success: false, error: 'DELETE_SITE_DATA needs a site' })
        return true
      }
      ;(async () => {
        try {
          const { serverDeleted, deleted, scrapIds, imageSrcs } =
            await withUploadsHeld(async () => {
              // Server first: if it fails, the local copy is still there to
              // retry from.
              let serverDeleted = 0
              const identity = await getStoredPlayerIdentity()
              if (identity) {
                serverDeleted = await deleteSiteEventsFromServer(
                  {
                    publicKey: identity.public.publicKey,
                    privateKey: identity.privateKey,
                  },
                  host,
                )
              }
              const local = await rewriteHistory(() =>
                store.deleteEventsForSite((domain) =>
                  siteCovers(host, domain),
                ),
              )
              return { serverDeleted, ...local }
            })
          await forgetDiscoveredSites((domain) => siteCovers(host, domain))
          await forgetScrapPictures(imageSrcs)
          if (scrapIds.length > 0) {
            notifyScrapsChanged()
            await recordScrapDeletions(scrapIds).catch((e) =>
              console.warn('[Background] could not record scrap deletions:', e),
            )
            runDeviceSyncPass().catch(() => {})
          }
          reply({ success: true, localDeleted: deleted, serverDeleted })
        } catch (e) {
          console.error('[Background] DELETE_SITE_DATA error:', e)
          reply({ success: false, error: String(e) })
        }
      })()
      return true
    }

    if (message.type === 'RESTORE_FROM_SERVER') {
      ;(async () => {
        try {
          const identity = await getStoredPlayerIdentity()
          if (!identity) {
            reply({ success: false, error: 'No player identity found' })
            return
          }
          console.log(
            '[Background] RESTORE_FROM_SERVER starting, pid:',
            identity.public.publicKey.slice(0, 20) + '...',
          )
          const { imported, countsByType } = await rewriteHistory(() =>
            restoreEventsFromServer(
              {
                publicKey: identity.public.publicKey,
                privateKey: identity.privateKey,
              },
              (events) => store.addRestoredEvents(events),
            ),
          )
          console.log('[Background] RESTORE_FROM_SERVER complete')
          reply({ success: true, imported, countsByType })
        } catch (e) {
          console.error('[Background] RESTORE_FROM_SERVER error:', e)
          reply({ success: false, error: String(e) })
        }
      })()
      return true
    }
  })

  async function runMilestoneCheck() {
    const preference = await browser.storage.local.get(MILESTONE_TOASTS_ENABLED_KEY)
    if (preference[MILESTONE_TOASTS_ENABLED_KEY] === false) return

    let state = await loadState()
    const today = todayString()
    state = resetDailyIfNeeded(state, today)

    if (isOnCooldown(state)) return

    // Query global stats
    const globalAgg = await store.getGlobalStats()
    if (!globalAgg) return

    // Build top domains by visit count (fetch before globalStats so we can use length for domainCount)
    const allDomainEntries = await store.getAllDomains()

    const globalStats = {
      domainCount: allDomainEntries.length,
      hourBuckets: globalAgg.hourBuckets,
    }

    const activity =
      globalAgg.milestoneActivity?.localDayKey === today
        ? globalAgg.milestoneActivity
        : null
    const cursorDistancePx = activity?.cursorDistancePx ?? 0
    const dailyScreenTimeMs =
      (activity?.screenTimeMs ?? 0) +
      (activity?.pendingFocusTs
        ? Math.max(0, Date.now() - activity.pendingFocusTs)
        : 0)
    state = { ...state, dailyScreenTimeMs }

    // Build top domains by visit count
    const topDomains: Array<{
      domain: string
      visitCount: number
      faviconUrl?: string
    }> = []
    for (const domainEntry of allDomainEntries.slice(0, 20)) {
      topDomains.push({
        domain: domainEntry.domain,
        visitCount: domainEntry.sessionCount,
        ...(domainEntry.latestFaviconUrl
          ? { faviconUrl: domainEntry.latestFaviconUrl }
          : {}),
      })
    }

    const [gapTab] = await browser.tabs.query({
      active: true,
      lastFocusedWindow: true,
    })
    const activeDomain = extractDomain(gapTab?.url ?? null)
    let longGap: Parameters<typeof checkAllMilestones>[4] = null
    if (activeDomain) {
      const domainEntry = allDomainEntries.find(
        (entry) => entry.domain === activeDomain,
      )
      const gap = detectLongGapReturn(
        domainEntry?.recentFocusVisits ?? [],
        Date.now(),
      )
      if (gap) {
        const faviconUrl = topDomains.find(
          (d) => d.domain === activeDomain,
        )?.faviconUrl
        longGap = { domain: activeDomain, faviconUrl, return: gap }
      }
    }

    const result = checkAllMilestones(
      state,
      globalStats,
      cursorDistancePx,
      topDomains,
      longGap,
    )
    if (!result) {
      await saveState(state)
      return
    }

    const { milestone, updatedState } = result

    // Only show if user is actively at their computer (idle threshold: 60s).
    // Check before saving state so we don't burn the threshold if user is away.
    if (!(await isUserActive(browser.idle))) return

    // Resolve the active tab again because it may have changed while the raw
    // event history was being queried.
    const tabs = await browser.tabs.query({
      active: true,
      lastFocusedWindow: true,
    })
    const tab = tabs[0]
    if (!tab?.id) return

    // For domain-specific milestones, only deliver when the active tab is on
    // that domain — otherwise the toast's favicon and copy refer to a site
    // the user isn't currently looking at. Defer (don't burn the threshold)
    // until the next alarm tick when they're back on the domain.
    if (milestone.domain) {
      const tabDomain = extractDomain(tab.url ?? null)
      if (tabDomain !== milestone.domain) return
    }

    const currentPreference = await browser.storage.local.get(MILESTONE_TOASTS_ENABLED_KEY)
    if (currentPreference[MILESTONE_TOASTS_ENABLED_KEY] === false) return

    const finalState = recordToastShown(updatedState, today)
    await saveState(finalState)

    browser.tabs
      .sendMessage(tab.id, {
        type: 'SHOW_MILESTONE',
        milestone,
      })
      .catch(() => {
        // Tab may not have content script (new tab, chrome:// page) — ignore
      })
  }
})
