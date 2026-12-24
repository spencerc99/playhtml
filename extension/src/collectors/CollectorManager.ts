// ABOUTME: Orchestrates all collectors, managing their lifecycle and enabled/disabled state.
// ABOUTME: Routes collected events to the EventBuffer and persists collector preferences.

import browser from 'webextension-polyfill';
import { BaseCollector } from './BaseCollector';
import type { CollectionEventType, CollectorStatus } from './types';
import { EventBuffer } from '../storage/EventBuffer';
import { VERBOSE } from '../config';
import {
  collectionModeStorageKey,
  isCollectionMode,
  normalizeCollectionMode,
  type CollectionMode,
} from './modes';
import type { SiteLevel } from '../storage/siteSettings';
import { CursorCollector } from './CursorCollector';
import {
  INSTALLATION_PACE,
  watchInstallationMode,
} from '../features/installationMode';

const STORAGE_KEY = 'collection_enabled_collectors';

/**
 * CollectorManager orchestrates all collectors
 * 
 * - Manages collector lifecycle (start/stop)
 * - Handles enabled/disabled state persistence
 * - Routes events to EventBuffer
 * - Coordinates with sync service
 */
export class CollectorManager {
  private collectors: Map<CollectionEventType, BaseCollector<any>> = new Map();
  private eventBuffer: EventBuffer;
  private initialized = false;
  private stopInstallationPaceWatch: (() => void) | null = null;
  // While this site is off, collectors stay stopped, but mode changes are still
  // saved so they apply elsewhere.
  private siteLevel: SiteLevel = 'everyone';
  private sharedTypes = new Set<CollectionEventType>();
  private shutDown = false;

  constructor() {
    this.eventBuffer = new EventBuffer();
  }

  /**
   * Installation machines collect at a faster pace so their marks reach the
   * screens close to live. Everywhere else keeps the default batching.
   */
  private applyInstallationPace(enabled: boolean): void {
    this.eventBuffer.setPace(
      enabled
        ? {
            storeIntervalMs: INSTALLATION_PACE.storeBatchIntervalMs,
            batchIntervalMs: INSTALLATION_PACE.uploadBatchIntervalMs,
          }
        : null,
    );
    const cursor = this.collectors.get('cursor');
    if (cursor instanceof CursorCollector) {
      cursor.setPace(
        enabled
          ? {
              sampleRateMs: INSTALLATION_PACE.cursorSampleRateMs,
              movementThresholdPx: INSTALLATION_PACE.cursorMovementThresholdPx,
            }
          : null,
      );
    }
  }
  
  private watchInstallationPace(): void {
    this.stopInstallationPaceWatch?.();
    this.stopInstallationPaceWatch = watchInstallationMode((enabled) =>
      this.applyInstallationPace(enabled),
    );
  }

  /**
   * Initialize the manager
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    
    this.watchInstallationPace();

    // First, apply 3-way modes (off/local/shared) if present
    await this.applyModesFromStorage();
    // Then, load legacy enabled flags for backward compatibility
    await this.loadEnabledCollectors();
    
    this.initialized = true;
  }

  /**
   * Enable/disable collectors based on per-collector mode in storage.
   * - 'off' => disable
   * - 'local' or 'shared' => enable
   */
  private async applyModesFromStorage(): Promise<void> {
    try {
      const types = Array.from(this.collectors.keys());
      const keys = types.map((t) => collectionModeStorageKey(t));
      const result = await browser.storage.local.get(keys);
      for (const type of types) {
        const stored = result[collectionModeStorageKey(type)];
        // Only act if a recognized mode is stored; leave the rest to loadEnabledCollectors
        if (!isCollectionMode(stored)) continue;
        await this.setMode(type, normalizeCollectionMode(type, stored));
      }
    } catch (e) {
      if (VERBOSE) {
        console.warn('[CollectorManager] Failed to apply modes from storage:', e);
      }
    }
  }
  
  /**
   * Register a collector
   */
  registerCollector(collector: BaseCollector<any>): void {
    if (VERBOSE) {
      console.log(`[CollectorManager] Registering collector: ${collector.type}`);
    }
    this.collectors.set(collector.type, collector);
    
    // Set up event emission callback
    collector.setEmitCallback(async (data) => {
      if (this.shutDown) return;
      // Decided now, so sharing turned on later never reaches back to this.
      const keepLocal = !this.isShared(collector.type);
      try {
        const event = await this.eventBuffer.createEvent(collector.type, data);
        await this.eventBuffer.addEvent(event, { keepLocal });
        if (VERBOSE) {
          console.log(`[CollectorManager] Event collected: ${collector.type}`, event.id);
        }
      } catch (error) {
        console.error(`[CollectorManager] Failed to add event:`, error);
      }
    });
    
    if (VERBOSE) {
      console.log(`[CollectorManager] Emit callback set for ${collector.type}`);
    }
  }

  /** Whether what this collector sees on this site may leave the device. */
  private isShared(type: CollectionEventType): boolean {
    return this.siteLevel === 'everyone' && this.sharedTypes.has(type);
  }

  /**
   * Follow a collector's mode. Anything it still holds, like a word being
   * typed, is kept under the mode it was collected in.
   */
  async setMode(type: CollectionEventType, mode: CollectionMode): Promise<void> {
    this.collectors.get(type)?.flushPending();
    if (mode === 'shared') this.sharedTypes.add(type);
    else this.sharedTypes.delete(type);
    if (mode === 'off') await this.disableCollector(type);
    else await this.enableCollector(type);
  }

  /**
   * Enable a collector
   */
  async enableCollector(type: CollectionEventType): Promise<void> {
    if (this.shutDown) return;
    if (VERBOSE) {
      console.log(`[CollectorManager] Enabling collector: ${type}`);
    }
    const collector = this.collectors.get(type);
    if (collector) {
      if (this.siteLevel !== 'off') collector.enable();
      await this.saveCollectorState(type, true);
      if (VERBOSE) {
        console.log(`[CollectorManager] Collector ${type} enabled successfully`);
      }
    } else {
      console.error(`[CollectorManager] Collector ${type} not found`);
    }
  }
  
  /**
   * Disable a collector
   */
  async disableCollector(type: CollectionEventType): Promise<void> {
    if (this.shutDown) return;
    const collector = this.collectors.get(type);
    if (collector) {
      collector.disable();
      await this.saveCollectorState(type, false);
    }
  }
  
  /**
   * Check if a collector is enabled
   */
  async isCollectorEnabled(type: CollectionEventType): Promise<boolean> {
    try {
      const result = await browser.storage.local.get([STORAGE_KEY]);
      const enabled = result[STORAGE_KEY] || {};
      return enabled[type] === true;
    } catch {
      return false;
    }
  }
  
  /**
   * Save collector enabled state
   */
  private async saveCollectorState(
    type: CollectionEventType,
    enabled: boolean
  ): Promise<void> {
    try {
      const result = await browser.storage.local.get([STORAGE_KEY]);
      const enabledCollectors = result[STORAGE_KEY] || {};
      enabledCollectors[type] = enabled;
      await browser.storage.local.set({ [STORAGE_KEY]: enabledCollectors });
    } catch (error) {
      console.error('Failed to save collector state:', error);
    }
  }
  
  /**
   * Load enabled collectors from storage
   */
  private async loadEnabledCollectors(): Promise<void> {
    try {
      const result = await browser.storage.local.get([STORAGE_KEY]);
      const enabledCollectors = result[STORAGE_KEY] || {};
      
      // Apply saved state to all registered collectors
      for (const [type, collector] of this.collectors.entries()) {
        if (enabledCollectors[type] && this.siteLevel !== 'off' && !this.shutDown) {
          collector.enable();
        } else {
          collector.disable();
        }
      }
    } catch (error) {
      console.error('Failed to load enabled collectors:', error);
    }
  }
  
  /**
   * Follow the current site's level. Call before init() so nothing starts on a
   * site that is off. Turning off stops every collector without touching the
   * saved per-collector settings; turning back on restores them. "just-me"
   * keeps collecting, but what is collected never leaves the device.
   */
  async setSiteLevel(level: SiteLevel): Promise<void> {
    if (this.siteLevel === level) return;
    const wasOff = this.siteLevel === 'off';
    for (const collector of this.collectors.values()) collector.flushPending();
    this.siteLevel = level;
    if (!this.initialized) return;
    if (level === 'off') {
      const stopping: BaseCollector<any>[] = [];
      for (const collector of this.collectors.values()) {
        if (collector.isEnabled()) {
          collector.disable();
          stopping.push(collector);
        }
      }
      await Promise.all(stopping.map((c) => c.waitForPendingEvents()));
    } else if (wasOff) {
      await this.applyModesFromStorage();
      await this.loadEnabledCollectors();
    }
  }

  /**
   * Get status of all collectors
   */
  getCollectorStatuses(): CollectorStatus[] {
    return Array.from(this.collectors.values()).map((collector) => ({
      type: collector.type,
      enabled: collector.isEnabled(),
      description: collector.description,
    }));
  }
  
  /**
   * Get a specific collector
   */
  getCollector(type: CollectionEventType): BaseCollector<any> | undefined {
    return this.collectors.get(type);
  }
  
  /**
   * Get event buffer (for stats)
   */
  getEventBuffer(): EventBuffer {
    return this.eventBuffer;
  }
  
  /**
   * Pause emission on all enabled collectors without tearing down DOM listeners.
   * Use resumeAll() to restore.
   */
  pauseAll(): void {
    for (const collector of this.collectors.values()) {
      if (collector.isEnabled()) {
        collector.pause();
      }
    }
  }

  /**
   * Resume emission on all enabled collectors after pauseAll().
   */
  resumeAll(): void {
    for (const collector of this.collectors.values()) {
      if (collector.isEnabled()) {
        collector.resume();
      }
    }
  }

  /**
   * Save what has been collected so far, best effort, and keep collecting: a
   * page that is about to unload may also stay.
   */
  async flushAll(): Promise<void> {
    const collectors = Array.from(this.collectors.values());
    for (const collector of collectors) collector.flushPending();
    await Promise.all(collectors.map((collector) => collector.waitForPendingEvents()));
    await this.eventBuffer.manualFlush();
  }

  /**
   * Start again after stopAll(), for a page that came back. Settings may have
   * changed while the page was away, so everything is read again.
   */
  async resume(level: SiteLevel): Promise<void> {
    if (!this.initialized || this.shutDown) return;
    this.siteLevel = level;
    this.eventBuffer.reconnect();
    this.watchInstallationPace();
    await this.applyModesFromStorage();
    await this.loadEnabledCollectors();
  }

  /**
   * Stop all enabled collectors, then flush buffered events.
   * Browser unload callers should treat this as best effort.
   */
  async stopAll(): Promise<void> {
    this.stopInstallationPaceWatch?.();
    this.stopInstallationPaceWatch = null;
    const stoppingCollectors: BaseCollector<any>[] = [];
    for (const collector of this.collectors.values()) {
      if (collector.isEnabled()) {
        collector.leavePage();
        collector.disable();
        stoppingCollectors.push(collector);
      }
    }
    await Promise.all(stoppingCollectors.map((collector) => collector.waitForPendingEvents()));
    await this.eventBuffer.manualFlush();
  }

  /**
   * Synchronously stop every collector and the event buffer's timers without
   * flushing or saving collector state. For a content script whose extension
   * context is gone: the background cannot be reached, so nothing is sent.
   */
  shutdown(): void {
    this.shutDown = true;
    this.stopInstallationPaceWatch?.();
    this.stopInstallationPaceWatch = null;
    for (const collector of this.collectors.values()) {
      collector.disable();
    }
    this.eventBuffer.dispose();
  }

  /**
   * Manually trigger a batch flush
   */
  async flushEvents(): Promise<void> {
    await this.eventBuffer.flushBatch();
  }
}
