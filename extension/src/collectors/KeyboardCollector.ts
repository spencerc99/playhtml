// ABOUTME: Captures keyboard input events with configurable privacy levels.
// ABOUTME: Supports PII redaction, content filtering, and debounced typing session aggregation.

import { BaseCollector } from './BaseCollector';
import type { KeyboardEventData, TypingAction } from './types';
import { normalizePosition, getElementSelector } from './types';
import browser from 'webextension-polyfill';
import { VERBOSE } from '../config';
import {
  LEGIBILITY_KEY,
  REDACTION_CHAR,
  parseLegibility,
  redactSequencePII,
  redactWithLegibility,
} from '../utils/keyboardRedaction';
import { PasswordFieldMemory, isContactField, isSecretField } from '../utils/sensitiveFields';

const PRIVACY_LEVEL_KEY = LEGIBILITY_KEY;
const FILTER_SUBSTRINGS_KEY = 'collection_keyboard_filter_substrings';
const MAX_PREFIX_LENGTH = 100;
const DEBOUNCE_DELAY = 5000; // 5 seconds - longer to handle gaps between typing sessions

/**
 * KeyboardCollector captures typing behavior with a legibility percent (0–100):
 *   0   → cadence only (all non-whitespace redacted)
 *   100 → full text (PII always redacted)
 * Intermediate values redact a proportional share of random characters.
 */
export class KeyboardCollector extends BaseCollector<KeyboardEventData> {
  readonly type = 'keyboard' as const;
  readonly description = 'Captures typing in any editable element (inputs, textareas, contenteditable)';

  // Legibility percent, 0–100 (cached in memory)
  private legibilityPct: number = 0;
  // Seed for deterministic per-session redaction patterns
  private redactionSeed: number = Math.floor(Math.random() * 0xffffffff);

  // Filter substrings (cached in memory)
  private filterSubstrings: string[] = [];

  private passwordFields = new PasswordFieldMemory();

  // Currently focused input tracking (supports input, textarea, and contenteditable)
  private focusedInput: HTMLElement | null = null;
  private cachedPosition: { x: number; y: number } | null = null;
  private cachedSelector: string | null = null;
  private cachedStyling: { w: number; h: number; br: number; bg: number; bs: number } | null = null;
  private cachedIsContentEditable: boolean = false;
  private initialText: string = '';
  // The field the pending sequence was typed in, and whether it only keeps cadence
  private sequenceInput: HTMLElement | null = null;
  private cachedIsContactField: boolean = false;
  // The end of what the field held before the pending sequence. Never recorded;
  // it lets a word or address split across two sequences still be recognized.
  private sequencePrefix: string = '';

  // Track last focused element to accumulate sequences across focus/blur cycles
  private lastElementKey: string | null = null; // selector + position identifier

  // Event handlers
  private focusHandler?: (e: FocusEvent) => void;
  private blurHandler?: (e: FocusEvent) => void;
  private keydownHandler?: (e: KeyboardEvent) => void;
  private inputHandler?: (e: Event) => void;
  private beforeUnloadHandler?: (e: Event) => void;
  private storageChangedHandler?: Parameters<typeof browser.storage.onChanged.addListener>[0];

  private compositionHandler?: (e: CompositionEvent) => void;

  // Text an input method (Japanese, Chinese, accents, ...) is still composing.
  // Every update carries all of it, so it replaces what the last one added.
  private composing: string = '';

  // Typing sequence tracking
  private sequence: TypingAction[] = [];
  private textBefore: string = '';
  private lastKeydown: string | null = null;
  private firstActionTime: number = 0;

  // Debouncing (longer timeout to handle gaps between typing sessions on same input)
  private debounceTimer: number | null = null;

  start(): void {
    // Load privacy level and filter substrings from storage (once on init) - fire and forget
    this.initPrivacyLevel().catch(() => {
      // Silently fail - default to abstract
    });
    this.initFilterSubstrings().catch(() => {
      // Silently fail - default to empty list
    });

    // Listen for storage changes to update cache
    this.storageChangedHandler = (changes, areaName) => {
      if (areaName === 'local') {
        if (changes[PRIVACY_LEVEL_KEY]) {
          this.legibilityPct = parseLegibility(changes[PRIVACY_LEVEL_KEY].newValue);
        }
        if (changes[FILTER_SUBSTRINGS_KEY]) {
          const newList = changes[FILTER_SUBSTRINGS_KEY].newValue;
          if (Array.isArray(newList)) {
            this.filterSubstrings = newList;
          }
        }
      }
    };
    browser.storage.onChanged.addListener(this.storageChangedHandler);

    this.passwordFields.start();

    // Set up focus handler
    this.focusHandler = (e: FocusEvent) => {
      const target = e.target as HTMLElement;

      // Track input, textarea, and contenteditable elements
      const isInput = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
      const isContentEditable = target.isContentEditable;

      if (!isInput && !isContentEditable) {
        return;
      }

      // Skip passwords (also when shown as text), one-time codes, and card details
      if (this.passwordFields.has(target) || isSecretField(target)) {
        return;
      }

      this.handleFocus(target);
    };

    // Set up blur handler
    this.blurHandler = (e: FocusEvent) => {
      if (this.focusedInput && e.target === this.focusedInput) {
        this.handleBlur();
      }
    };

    // Set up keydown handler
    this.keydownHandler = (e: KeyboardEvent) => {
      if (!this.focusedInput || e.target !== this.focusedInput) {
        return;
      }

      // Ignore modifier keys alone
      if (e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'Shift') {
        return;
      }

      // Track printable characters, Backspace, Delete, and special keys that produce characters
      // Enter produces \n, Tab produces \t (though Tab also moves focus)
      if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter' || e.key === 'Tab') {
        this.lastKeydown = e.key;
      }
    };

    // Set up input handler — use InputEvent API for reliable text tracking
    this.inputHandler = (e: Event) => {
      if (!this.focusedInput || e.target !== this.focusedInput) {
        return;
      }

      // Some sites only turn a field into a password field once it has focus.
      if (this.passwordFields.has(this.focusedInput)) {
        this.discardSequence();
        this.focusedInput = null;
        return;
      }

      this.handleInput(e as InputEvent);
    };

    this.compositionHandler = (e: CompositionEvent) => {
      if (e.target !== this.focusedInput) return;
      this.composing = e.type === 'compositionstart' ? e.data ?? '' : '';
    };

    // Set up beforeunload handler to flush pending typing on page navigation
    this.beforeUnloadHandler = (e: Event) => {
      if (this.sequence.length > 0) {
        this.flushTypingEvent();
      }
    };

    // Attach event listeners
    document.addEventListener('focus', this.focusHandler, true);
    document.addEventListener('blur', this.blurHandler, true);
    document.addEventListener('keydown', this.keydownHandler, true);
    document.addEventListener('input', this.inputHandler, true);
    document.addEventListener('compositionstart', this.compositionHandler, true);
    document.addEventListener('compositionend', this.compositionHandler, true);
    window.addEventListener('beforeunload', this.beforeUnloadHandler);
  }

  stop(): void {
    // Remove event listeners
    if (this.focusHandler) {
      document.removeEventListener('focus', this.focusHandler, true);
      this.focusHandler = undefined;
    }

    if (this.blurHandler) {
      document.removeEventListener('blur', this.blurHandler, true);
      this.blurHandler = undefined;
    }

    if (this.keydownHandler) {
      document.removeEventListener('keydown', this.keydownHandler, true);
      this.keydownHandler = undefined;
    }

    if (this.inputHandler) {
      document.removeEventListener('input', this.inputHandler, true);
      this.inputHandler = undefined;
    }

    if (this.compositionHandler) {
      document.removeEventListener('compositionstart', this.compositionHandler, true);
      document.removeEventListener('compositionend', this.compositionHandler, true);
      this.compositionHandler = undefined;
    }

    if (this.beforeUnloadHandler) {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler);
      this.beforeUnloadHandler = undefined;
    }

    if (this.storageChangedHandler) {
      browser.storage.onChanged.removeListener(this.storageChangedHandler);
      this.storageChangedHandler = undefined;
    }

    // Clear debounce timer
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    // Flush any pending typing event (even if element is not currently focused)
    if (this.sequence.length > 0 && this.cachedPosition && this.cachedSelector) {
      this.flushTypingEvent();
    }

    this.passwordFields.stop();

    // Reset state
    this.focusedInput = null;
    this.sequenceInput = null;
    this.cachedIsContactField = false;
    this.cachedPosition = null;
    this.cachedSelector = null;
    this.cachedStyling = null;
    this.cachedIsContentEditable = false;
    this.lastElementKey = null;
    this.sequence = [];
    this.textBefore = '';
    this.lastKeydown = null;
  }

  protected drainPendingEvents(): void {
    if (this.sequence.length > 0) this.flushTypingEvent();
  }

  /**
   * Initialize legibility percent from storage (read once, cache in memory).
   * Migrates legacy "abstract" | "full" values to the numeric range.
   */
  private async initPrivacyLevel(): Promise<void> {
    try {
      const result = await browser.storage.local.get([PRIVACY_LEVEL_KEY]);
      const raw = result[PRIVACY_LEVEL_KEY];
      this.legibilityPct = parseLegibility(raw);
      // Persist migrated/default value so legacy strings don't keep re-parsing.
      if (typeof raw !== 'number') {
        await browser.storage.local.set({ [PRIVACY_LEVEL_KEY]: this.legibilityPct });
      }
    } catch (error) {
      this.legibilityPct = 0;
    }
  }

  /**
   * Initialize filter substrings from storage (read once, cache in memory)
   */
  private async initFilterSubstrings(): Promise<void> {
    try {
      const result = await browser.storage.local.get([FILTER_SUBSTRINGS_KEY]);
      const list = result[FILTER_SUBSTRINGS_KEY];
      if (Array.isArray(list)) {
        this.filterSubstrings = list;
      } else {
        // Default to empty list
        this.filterSubstrings = [];
        await browser.storage.local.set({ [FILTER_SUBSTRINGS_KEY]: [] });
      }
    } catch (error) {
      this.filterSubstrings = []; // Default on error
    }
  }

  /**
   * Get text content from any editable element.
   * Uses innerText for contenteditable (not textContent) because textContent
   * returns raw text from all child nodes including hidden/internal ones,
   * which causes phantom text changes when editors reformat their DOM.
   */
  private getElementText(element: HTMLElement): string {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return element.value || '';
    } else if (element.isContentEditable) {
      return element.innerText || '';
    }
    return '';
  }

  /**
   * Handle focus event
   */
  private handleFocus(input: HTMLElement): void {
    // Calculate position and selector to determine if this is the same element
    const rect = input.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const position = normalizePosition(
      centerX,
      centerY,
      window.innerWidth,
      window.innerHeight
    );
    const selector = getElementSelector(input);

    // Create element key for tracking (selector + rough position)
    const elementKey = `${selector}|${position.x.toFixed(2)}|${position.y.toFixed(2)}`;

    // Check if this is a different element than the last one we were tracking
    if (this.lastElementKey && this.lastElementKey !== elementKey) {
      // Switching to a different element - flush any pending typing from previous element
      if (this.sequence.length > 0) {
        this.flushTypingEvent();
      }
    }

    // Update tracking for this element
    this.focusedInput = input;
    this.lastElementKey = elementKey;
    this.initialText = this.getElementText(input);
    this.textBefore = this.initialText;
    this.cachedPosition = position;
    this.cachedSelector = selector;
    this.cachedIsContactField = isContactField(input);
    this.cachedIsContentEditable = input.isContentEditable && !(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement);

    // Cache input styling
    const computedStyle = window.getComputedStyle(input);
    this.cachedStyling = {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      br: Math.min(20, parseInt(computedStyle.borderTopLeftRadius) || 0),
      bg: this.getBackgroundLuminosity(computedStyle.backgroundColor),
      bs: this.mapBorderStyle(computedStyle.borderStyle),
    };

    // Only reset sequence if switching elements (checked above)
    // If returning to same element, continue accumulating
    if (this.lastElementKey === elementKey && this.sequence.length > 0) {
      // Continuing on same element - keep existing sequence
      // Just cancel debounce timer since we're actively typing again
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
    } else if (this.lastElementKey !== elementKey) {
      // New element - reset sequence (already flushed above)
      this.sequence = [];
      this.firstActionTime = 0;
    }
  }

  /**
   * Handle blur event
   * Don't immediately flush - let debounce timer handle it
   * This allows accumulating sequences across multiple focus/blur cycles on same element
   */
  private handleBlur(): void {
    // Just clear focused input reference
    // Keep sequence, cached data, and lastElementKey so we can resume if same element is focused again
    this.focusedInput = null;
    this.lastKeydown = null;

    // Debounce timer will flush after DEBOUNCE_DELAY if no more typing occurs
  }

  /**
   * Handle input event using the InputEvent API for reliable text tracking.
   * Instead of diffing textContent (which is unreliable for contenteditable
   * elements due to DOM reflows from editors like Gmail/Instagram), we use
   * InputEvent.inputType and InputEvent.data to know exactly what happened.
   */
  private handleInput(inputEvent: InputEvent): void {
    if (!this.focusedInput) {
      return;
    }

    const inputType = inputEvent.inputType;
    const data = inputEvent.data;

    // Ignore formatting, history, and other non-text input types
    if (
      !inputType ||
      inputType.startsWith('format') ||
      inputType.startsWith('history') ||
      inputType === 'insertFromYank' ||
      inputType === 'insertLink' ||
      inputType === 'insertHorizontalRule'
    ) {
      this.textBefore = this.getElementText(this.focusedInput);
      return;
    }

    // Skip paste events
    if (
      inputType === 'insertFromPaste' ||
      inputType === 'insertFromDrop' ||
      inputType === 'insertFromPasteAsQuotation'
    ) {
      this.textBefore = this.getElementText(this.focusedInput);
      return;
    }

    // Handle deletions
    if (
      inputType === 'deleteContentBackward' ||
      inputType === 'deleteContentForward' ||
      inputType === 'deleteByCut' ||
      inputType === 'deleteByDrag' ||
      inputType === 'deleteWordBackward' ||
      inputType === 'deleteWordForward' ||
      inputType === 'deleteSoftLineBackward' ||
      inputType === 'deleteSoftLineForward' ||
      inputType === 'deleteHardLineBackward' ||
      inputType === 'deleteHardLineForward'
    ) {
      // For deletions, we need to figure out how many chars were removed.
      // InputEvent doesn't directly tell us the count, so we diff the text.
      const textAfter = this.getElementText(this.focusedInput);
      const deletedCount = this.textBefore.length - textAfter.length;
      if (deletedCount > 0) {
        this.addBackspaceAction(deletedCount);
      }
      this.textBefore = textAfter;
      this.lastKeydown = null;
      this.resetDebounce();
      return;
    }

    // Handle Enter / paragraph insertion
    if (inputType === 'insertParagraph' || inputType === 'insertLineBreak') {
      this.addTypeAction('\n');
      this.textBefore = this.getElementText(this.focusedInput);
      this.lastKeydown = null;
      this.resetDebounce();
      return;
    }

    // Handle text from an input method. Safari ends by deleting the composition
    // and inserting the result (deleteCompositionText, insertFromComposition).
    if (
      inputType === 'insertCompositionText' ||
      inputType === 'deleteCompositionText' ||
      inputType === 'insertFromComposition'
    ) {
      this.replaceComposition(data ?? '');
      if (inputType === 'insertFromComposition') this.composing = '';
      this.textBefore = this.getElementText(this.focusedInput);
      this.lastKeydown = null;
      this.resetDebounce();
      return;
    }

    // Handle regular text insertion
    if (inputType === 'insertText' && data) {
      this.addTypeAction(data);
      this.textBefore = this.getElementText(this.focusedInput);
      this.lastKeydown = null;
      this.resetDebounce();
      return;
    }

    // Fallback for any other insertions with data
    if (data && inputType.startsWith('insert')) {
      this.addTypeAction(data);
      this.textBefore = this.getElementText(this.focusedInput);
      this.lastKeydown = null;
      this.resetDebounce();
      return;
    }

    // For anything else we don't recognize, just sync textBefore
    this.textBefore = this.getElementText(this.focusedInput);
    this.lastKeydown = null;
  }

  /**
   * Reset the debounce timer for flushing typing events.
   */
  private resetDebounce(): void {
    // Reset debounce timer
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = window.setTimeout(() => {
      // Wait for the input method: its next update repeats this text.
      if (this.composing && this.focusedInput) {
        this.resetDebounce();
        return;
      }
      if (this.sequence.length > 0) {
        this.flushTypingEvent();
      }
      this.debounceTimer = null;
    }, DEBOUNCE_DELAY);
  }

  /** Swap the text being composed for its latest version. */
  private replaceComposition(text: string): void {
    const last = this.sequence[this.sequence.length - 1];
    if (this.composing && last?.action === 'type' && last.text?.endsWith(this.composing)) {
      last.text = last.text.slice(0, -this.composing.length);
      if (!last.text && !text) this.sequence.pop();
    }
    if (text) this.addTypeAction(text);
    this.composing = text;
  }

  /**
   * Add a type action to the sequence (with grouping)
   */
  private addTypeAction(char: string): void {
    const now = Date.now();
    this.sequenceInput = this.focusedInput;
    
    if (this.firstActionTime === 0) {
      this.firstActionTime = now;
      this.sequencePrefix = this.textBefore.slice(-MAX_PREFIX_LENGTH);
    }

    // Check if last action is also type - group them
    const lastAction = this.sequence[this.sequence.length - 1];
    if (lastAction && lastAction.action === 'type') {
      // Append to last action
      lastAction.text = (lastAction.text || '') + char;
    } else {
      // Create new type action
      const action: TypingAction = {
        action: 'type',
        text: char,
        timestamp: now - this.firstActionTime,
      };
      this.sequence.push(action);
    }
  }

  /**
   * Add a backspace action to the sequence (with grouping)
   */
  private addBackspaceAction(deletedCount: number): void {
    const now = Date.now();
    this.sequenceInput = this.focusedInput;
    
    if (this.firstActionTime === 0) {
      this.firstActionTime = now;
      this.sequencePrefix = this.textBefore.slice(-MAX_PREFIX_LENGTH);
    }

    // Check if last action is also backspace - group them
    const lastAction = this.sequence[this.sequence.length - 1];
    if (lastAction && lastAction.action === 'backspace') {
      // Add to last action's deleted count
      lastAction.deletedCount = (lastAction.deletedCount || 0) + deletedCount;
    } else {
      // Create new backspace action
      const action: TypingAction = {
        action: 'backspace',
        deletedCount: deletedCount,
        timestamp: now - this.firstActionTime,
      };
      this.sequence.push(action);
    }
  }

  private discardSequence(): void {
    this.sequence = [];
    this.firstActionTime = 0;
    this.sequenceInput = null;
    this.sequencePrefix = '';
    this.composing = '';
  }

  /**
   * Flush pending typing event
   */
  private flushTypingEvent(): void {
    if (!this.cachedPosition || !this.cachedSelector) {
      return;
    }

    // The field became a password field after this was typed in it.
    if (this.sequenceInput && this.passwordFields.has(this.sequenceInput)) {
      this.discardSequence();
      return;
    }

    // Discard events that only contain backspace actions (no actual typing)
    const hasTyping = this.sequence.some(action => action.action === 'type');
    if (!hasTyping) {
      // Only backspaces, no typing - discard this event
      this.discardSequence();
      return;
    }

    // Null when a filtered word showed up at any point, even if deleted again
    const safeTexts = redactSequencePII(
      this.sequence,
      this.filterSubstrings,
      this.sequencePrefix,
    );
    const legibility = this.cachedIsContactField ? 0 : this.legibilityPct;
    const sequence = this.sequence.map((action, idx) => {
      const redacted: TypingAction = { ...action };
      if (action.text) {
        redacted.text = safeTexts
          ? redactWithLegibility(
              safeTexts[idx] ?? '',
              legibility,
              this.redactionSeed + idx,
            )
          : REDACTION_CHAR.repeat(action.text.length);
      }
      return redacted;
    });

    const typeData: KeyboardEventData = {
      x: this.cachedPosition.x,
      y: this.cachedPosition.y,
      t: this.cachedSelector,
      event: 'type',
      sequence: sequence,
      style: this.cachedStyling || undefined,
      ce: this.cachedIsContentEditable || undefined, // Only include if true (save storage)
    };

    this.emit(typeData);

    if (VERBOSE) {
      console.log('[KeyboardCollector] Type event emitted:', typeData);
    }

    // Reset sequence and element tracking
    this.discardSequence();
    if (!this.focusedInput) {
      this.lastElementKey = null;
      this.cachedPosition = null;
      this.cachedSelector = null;
      this.cachedStyling = null;
      this.cachedIsContentEditable = false;
    }
  }

  /**
   * Get background luminosity (0-1) from CSS color string
   * Used to detect light/dark input backgrounds
   */
  private getBackgroundLuminosity(backgroundColor: string): number {
    // Parse rgba/rgb color
    const match = backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!match) return 0.5; // Default to mid-range if can't parse

    const r = parseInt(match[1]);
    const g = parseInt(match[2]);
    const b = parseInt(match[3]);

    // Calculate relative luminance using sRGB coefficients
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return Math.round(luminance * 100) / 100; // Round to 2 decimals
  }

  /**
   * Map CSS border style to numeric code for compact storage
   */
  private mapBorderStyle(borderStyle: string): number {
    switch (borderStyle) {
      case 'solid': return 1;
      case 'dashed': return 2;
      case 'dotted': return 3;
      case 'double': return 4;
      default: return 0; // none, hidden, or other
    }
  }

}
