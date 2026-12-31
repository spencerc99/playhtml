// ABOUTME: Main content script injected into every web page.
// ABOUTME: Initializes playhtml copresence, data collectors, and domain-specific features.
import "./content/style.css";
import browser from "webextension-polyfill";
import {
  SAME_DOCUMENT_NAVIGATION_MESSAGE,
  onEachNewUrl,
} from "../utils/sameDocumentNavigation";
import { toPublicPlayerIdentity, type PlayerIdentity } from "@playhtml/common";
import {
  MILESTONE_DURATION_MS,
  MILESTONE_TOAST_CSS,
  MILESTONE_TOAST_FONT_URL,
} from "./content/milestone-toast-styles";
import {
  injectShadow,
  injectShadowReact,
  type InjectedReactUI,
} from "./content/inject-ui";
import { detailForPage } from "./content/pageDetail";
import {
  MilestoneToast,
  type MilestoneToastData,
} from "../components/MilestoneToast";
import { CollectorManager } from "../collectors/CollectorManager";
import { CursorCollector } from "../collectors/CursorCollector";
import { NavigationCollector } from "../collectors/NavigationCollector";
import { ViewportCollector } from "../collectors/ViewportCollector";
import { KeyboardCollector } from "../collectors/KeyboardCollector";
import { ScrapCollector } from "../collectors/ScrapCollector";
import type { CollectionEventType } from "../collectors/types";
import {
  DEV_MODE_KEY,
  SCRAPS_DEBUG_KEY,
} from "../features/debugModes/debugModes";
import {
  collectionModeStorageKey,
  normalizeCollectionMode,
  settleCollectionModes,
} from "../collectors/modes";
import { VERBOSE } from "../config";
import { getFaviconUrl, getPageTitle } from "../utils/pageMetadata";
import { isFeatureEnabled } from "../features/featureAccess";
import { parseTrailsLaunch, type TrailsLaunch } from "../utils/trailsLaunch";
import {
  shouldInitializeCopresence,
  shouldStartExtensionPresence,
} from "./content/presencePolicy";
import { markExtensionInstalled } from "../utils/extensionInstallMarker";
import { isExtensionPageUrl } from "../utils/extensionPage";
import { initHostedSlowModeContentBridge } from "../features/slowMode/slowModeHostedContentBridge";
import { initSessionScrapsContentBridge } from "../features/sessionScraps/sessionScrapsContentBridge";
import {
  ALLOW_LOCAL_SESSION_SCRAPS_PAGES,
  isSessionScrapsPageUrl,
} from "../features/sessionScraps/sessionScrapsBridge";
import { watchInstallationContent } from "./content/installationContent";
import { MILESTONE_TOASTS_ENABLED_KEY } from "../milestones/state";
import { getSiteLevel, watchSiteLevel } from "../storage/siteSettings";
import { createLiveCursorClient } from "../features/liveCursorClient";
import { PLAYER_IDENTITY_STORAGE_KEY } from "../storage/playerIdentity";

// Longer than nearly every page takes to load its saved data.
const SAVED_DATA_WAIT_MS = 5_000;

/** Whether the promise resolves in time. Rejects when it does. */
async function settlesWithin(
  promise: Promise<unknown>,
  ms: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: false,
  runAt: "document_idle",
  cssInjectionMode: "manifest",
  main(ctx) {
    // Don't run collectors or extension features on extension-internal pages
    // (portrait, popup, options, etc.) — they generate noise and can trigger
    // the 64MiB sendMessage limit when the portrait page requests all events.
    if (isExtensionPageUrl(window.location.href)) {
      return;
    }

    markExtensionInstalled(document.documentElement);
    const removeSlowModeBridge = initHostedSlowModeContentBridge();
    ctx?.onInvalidated(removeSlowModeBridge);
    const removeSessionScrapsBridge = initSessionScrapsContentBridge();
    ctx?.onInvalidated(removeSessionScrapsBridge);
    const removeInstallationContent = watchInstallationContent();
    ctx?.onInvalidated(removeInstallationContent);

    let currentPresenceCount = 0;

    // Initialize PlayHTML extension on page
    class PlayHTMLExtension {
      private presencePlayerIdentity: PlayerIdentity | undefined;
      private isInitialized = false;
      private globalCleanup: (() => void) | null = null;
      private emoteCleanup: (() => void) | null = null;
      private peerTapCleanup: (() => void) | null = null;
      private customSiteCleanup: (() => void) | null = null;
      private liveCursorCleanup: (() => void) | null = null;
      // The extension's own playhtml instance, lazily inited. Shared between the
      // cursor-site path and the headless every-page path for social experiments.
      private playhtmlInstance: typeof import("playhtml").playhtml | null =
        null;
      // Whether the page runs its own playhtml, resolved once per page so the
      // presence path and the social-experiment path share one detection wait.
      private nativePlayhtmlDetection: Promise<boolean> | null = null;
      // Settles when the shared instance has loaded this page's saved data.
      private savedData: Promise<unknown> = Promise.resolve();
      // Changes on every teardown, so late work knows its page visit is over.
      private visit = 0;
      private pageChangeListeners = new Set<() => void>();

      async init() {
        if (this.isInitialized) return;

        try {
          await this.loadPresenceIdentity();

          // Notify background about site discovery, unless the person
          // turned this site off.
          if ((await getSiteLevel(window.location.hostname)) !== "off") {
            await browser.runtime.sendMessage({
              type: "UPDATE_SITE_DISCOVERY",
              domain: window.location.hostname,
            });
          }

          // Initialize extension features. From here on a bfcache restore can
          // redo this setup.
          this.isInitialized = true;
          void this.startCollaboration();

          if (await isFeatureEnabled("PAGE_COLLECTION")) {
            // Check if this is a new site discovery
            await this.checkSiteDiscovery();

            // Set up collection detection for can-collect elements
            this.setupCollectionDetection();
          }
        } catch (error) {
          console.error("Failed to initialize PlayHTML Extension:", error);
        }
      }

      private async loadPresenceIdentity() {
        // Get public player identity from background script
        const publicPlayerIdentity = await browser.runtime.sendMessage({
          type: "GET_PUBLIC_PLAYER_IDENTITY",
        });
        const presenceIdentity = toPublicPlayerIdentity(publicPlayerIdentity);
        this.presencePlayerIdentity = presenceIdentity?.playerStyle
          .colorPalette[0]
          ? presenceIdentity
          : undefined;
      }

      // Shows a color picked in Settings on pages that are already open.
      async refreshPresenceIdentity() {
        if (!this.isInitialized) return;
        await this.loadPresenceIdentity();
        if (!this.presencePlayerIdentity) return;
        this.playhtmlInstance?.cursorClient?.configure({
          playerIdentity: this.presencePlayerIdentity,
        });
      }

      public checkPlayHTMLStatus() {
        const existingElements = document.querySelectorAll(
          "[can-move], [can-spin], [can-toggle], [can-grow], [can-duplicate], [can-mirror], [can-play]",
        );
        return {
          elementCount: existingElements.length,
          detected: existingElements.length > 0,
        };
      }

      private findBestTarget(startElement: HTMLElement): HTMLElement | null {
        // Strategy: Find the smallest reasonable element at the click point
        const rect = startElement.getBoundingClientRect();
        const viewportArea = window.innerWidth * window.innerHeight;
        const elementArea = rect.width * rect.height;

        // Define what makes a good target
        const isGoodSize = (el: HTMLElement): boolean => {
          const r = el.getBoundingClientRect();
          const area = r.width * r.height;
          return (
            area < viewportArea * 0.5 && // Less than 50% of viewport
            r.width >= 20 &&
            r.height >= 15 // Not too small
          );
        };

        const isInteractive = (el: HTMLElement): boolean => {
          const interactiveTags = [
            "A",
            "BUTTON",
            "INPUT",
            "SELECT",
            "TEXTAREA",
            "IMG",
            "VIDEO",
          ];
          return (
            interactiveTags.includes(el.tagName) ||
            el.onclick !== null ||
            el.style.cursor === "pointer" ||
            el.getAttribute("role") === "button"
          );
        };

        const isContentElement = (el: HTMLElement): boolean => {
          const contentTags = [
            "P",
            "H1",
            "H2",
            "H3",
            "H4",
            "H5",
            "H6",
            "SPAN",
            "EM",
            "STRONG",
            "LABEL",
            "LI",
          ];
          return (
            contentTags.includes(el.tagName) &&
            el.textContent !== null &&
            el.textContent.trim().length > 0
          );
        };

        // If the starting element is already good, use it
        if (isGoodSize(startElement)) {
          return startElement;
        }

        // Otherwise, look for the best child element
        const findBestChild = (parent: HTMLElement): HTMLElement | null => {
          const children = Array.from(parent.children) as HTMLElement[];

          // First priority: interactive elements of good size
          for (const child of children) {
            if (isGoodSize(child) && isInteractive(child)) {
              return child;
            }
          }

          // Second priority: content elements of good size
          for (const child of children) {
            if (isGoodSize(child) && isContentElement(child)) {
              return child;
            }
          }

          // Third priority: any good-sized element
          for (const child of children) {
            if (isGoodSize(child)) {
              return child;
            }
          }

          // Recursively search children
          for (const child of children) {
            const grandChild = findBestChild(child);
            if (grandChild) return grandChild;
          }

          return null;
        };

        const bestChild = findBestChild(startElement);
        if (bestChild) {
          return bestChild;
        }

        // If no good child found, try going up the parent chain
        let current = startElement.parentElement;
        while (
          current &&
          current !== document.body &&
          current !== document.documentElement
        ) {
          if (isGoodSize(current)) {
            return current;
          }
          current = current.parentElement;
        }

        return null;
      }

      public activateElementPicker() {
        // Create overlay for element selection
        const overlay = document.createElement("div");
        overlay.id = "playhtml-picker-overlay";
        overlay.style.cssText = `
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background: rgba(99, 102, 241, 0.05);
          z-index: 999999;
          cursor: crosshair;
          pointer-events: none;
        `;

        const highlight = document.createElement("div");
        highlight.id = "playhtml-picker-highlight";
        highlight.style.cssText = `
          position: absolute;
          border: 2px solid #6366f1;
          background: rgba(99, 102, 241, 0.2);
          pointer-events: none;
          z-index: 1000000;
          border-radius: 4px;
          transition: all 0.1s ease;
        `;

        document.body.appendChild(overlay);
        document.body.appendChild(highlight);

        // Track mouse movement and highlight elements
        let isActive = true;

        const handleMouseMove = (e: MouseEvent) => {
          if (!isActive) return;

          // Temporarily disable pointer events on overlay and highlight to get element underneath
          overlay.style.pointerEvents = "none";
          highlight.style.pointerEvents = "none";

          const target = document.elementFromPoint(e.clientX, e.clientY);

          // Re-enable pointer events
          overlay.style.pointerEvents = "auto";
          highlight.style.pointerEvents = "none"; // highlight should never block

          if (!target || target === overlay || target === highlight) {
            return;
          }

          // Find the best target element using new approach
          const bestTarget = this.findBestTarget(target as HTMLElement);

          if (!bestTarget) {
            // Hide highlight when no good target found
            highlight.style.display = "none";
            return;
          }

          // Show green highlight for valid targets
          const rect = bestTarget.getBoundingClientRect();
          highlight.style.display = "block";
          highlight.style.left = `${rect.left}px`;
          highlight.style.top = `${rect.top}px`;
          highlight.style.width = `${rect.width}px`;
          highlight.style.height = `${rect.height}px`;
          highlight.style.borderColor = "#10b981";
          highlight.style.backgroundColor = "rgba(16, 185, 129, 0.2)";
        };

        const handleClick = (e: MouseEvent) => {
          if (!isActive) return;

          e.preventDefault();
          e.stopPropagation();

          // Temporarily disable pointer events to get element underneath
          overlay.style.pointerEvents = "none";
          highlight.style.pointerEvents = "none";

          const target = document.elementFromPoint(e.clientX, e.clientY);

          if (!target || target === overlay || target === highlight) {
            return;
          }

          // Find the best target element
          const bestTarget = this.findBestTarget(target as HTMLElement);
          if (!bestTarget) {
            return;
          }

          // Show capability selection modal
          this.showCapabilityModal(bestTarget);

          // Clean up
          isActive = false;
          document.removeEventListener("mousemove", handleMouseMove);
          document.removeEventListener("click", handleClick, true);
          document.removeEventListener("keydown", handleEscape);
          overlay.remove();
          highlight.remove();
        };

        const handleEscape = (e: KeyboardEvent) => {
          if (e.key === "Escape") {
            isActive = false;
            document.removeEventListener("mousemove", handleMouseMove);
            document.removeEventListener("click", handleClick, true);
            document.removeEventListener("keydown", handleEscape);
            overlay.remove();
            highlight.remove();
          }
        };

        // Start with pointer events enabled for clicking
        overlay.style.pointerEvents = "auto";

        document.addEventListener("mousemove", handleMouseMove);
        document.addEventListener("click", handleClick, true);
        document.addEventListener("keydown", handleEscape);
      }

      private showCapabilityModal(element: HTMLElement) {
        // Check if element already has PlayHTML capabilities
        const hasPlayHTMLAttr = (el: HTMLElement): boolean => {
          const playhtmlAttrs = [
            "can-move",
            "can-spin",
            "can-toggle",
            "can-grow",
            "can-duplicate",
            "can-mirror",
            "can-play",
          ];
          return playhtmlAttrs.some((attr) => el.hasAttribute(attr));
        };

        const elementHasPlayHTML = hasPlayHTMLAttr(element);

        // Import React components dynamically
        this.renderReactModal(element, elementHasPlayHTML);
      }

      private async renderReactModal(
        element: HTMLElement,
        elementHasPlayHTML: boolean,
      ) {
        // Dynamically import React and the modal component
        const [{ default: React }, { createRoot }, { CapabilityModal }] =
          await Promise.all([
            import("react"),
            import("react-dom/client"),
            import("../components/CapabilityModal"),
          ]);

        // Create container for React component
        const container = document.createElement("div");
        container.id = "playhtml-capability-modal";
        document.body.appendChild(container);

        // Create React root
        const root = createRoot(container);

        // Handler functions
        const handleCollect = async () => {
          await this.collectElement(element);
          cleanup();
        };

        const handleApplyCapability = (capability: string) => {
          this.applyCapability(element, capability);
          cleanup();
        };

        const handleCancel = () => {
          cleanup();
        };

        const cleanup = () => {
          root.unmount();
          container.remove();
        };

        // Render the React component
        // @ts-ignore - Dynamic import type issue
        root.render(
          // @ts-ignore - React createElement with dynamic component
          React.createElement(CapabilityModal, {
            element,
            elementHasPlayHTML,
            onCollect: handleCollect,
            onApplyCapability: handleApplyCapability,
            onCancel: handleCancel,
          }),
        );
      }

      private async applyCapability(element: HTMLElement, capability: string) {
        // Generate unique ID if element doesn't have one
        if (!element.id) {
          element.id = `playhtml-${Date.now()}-${Math.random()
            .toString(36)
            .substr(2, 9)}`;
        }

        // Add the capability attribute
        element.setAttribute(capability, "");

        // TODO: Initialize PlayHTML on this element
        // TODO: Sync with backend if available

        // Show success notification
        this.showNotification(`Added ${capability} to element!`);
      }

      private async addToInventory(item: any) {
        try {
          // Get current inventory
          const result = await browser.storage.local.get(["gameInventory"]);
          const inventory = result.gameInventory || {
            items: [],
            totalItems: 0,
            lastUpdated: Date.now(),
          };

          // Create new item
          const newItem = {
            ...item,
            id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
            collectedAt: Date.now(),
          };

          // Add to inventory
          const updatedInventory = {
            items: [...inventory.items, newItem],
            totalItems: inventory.totalItems + 1,
            lastUpdated: Date.now(),
          };

          // Save to storage
          await browser.storage.local.set({ gameInventory: updatedInventory });
        } catch (error) {
          console.error("Failed to add item to inventory:", error);
        }
      }

      private async checkSiteDiscovery() {
        try {
          const currentDomain = window.location.hostname;

          // Get current inventory to check if we've been to this site before
          const result = await browser.storage.local.get(["gameInventory"]);
          const inventory = result.gameInventory || {
            items: [],
            totalItems: 0,
            lastUpdated: Date.now(),
          };

          // Check if we already have a site signature for this domain
          const existingSiteSignature = inventory.items.find(
            (item: any) =>
              item.type === "site_signature" &&
              item.sourceUrl.includes(currentDomain),
          );

          if (!existingSiteSignature) {
            // This is a new site discovery - collect site signature
            const siteTitle = getPageTitle(currentDomain);
            const description =
              document
                .querySelector('meta[name="description"]')
                ?.getAttribute("content") || `Discovered ${currentDomain}`;

            await this.addToInventory({
              type: "site_signature",
              name: `Site: ${siteTitle}`,
              description: description,
              sourceUrl: window.location.href,
              data: {
                domain: currentDomain,
                title: siteTitle,
                favicon: getFaviconUrl(),
                discoveredAt: Date.now(),
              },
            });
          }
        } catch (error) {
          console.error("Failed to check site discovery:", error);
        }
      }

      private setupCollectionDetection() {
        // Look for elements with can-collect attribute
        const collectableElements = document.querySelectorAll("[can-collect]");

        collectableElements.forEach((element) => {
          this.makeElementCollectable(element as HTMLElement);
        });

        // Also watch for dynamically added can-collect elements
        const observer = new MutationObserver((mutations) => {
          mutations.forEach((mutation) => {
            mutation.addedNodes.forEach((node) => {
              if (node instanceof HTMLElement) {
                if (node.hasAttribute("can-collect")) {
                  this.makeElementCollectable(node);
                }
                // Check children too
                const collectableChildren =
                  node.querySelectorAll("[can-collect]");
                collectableChildren.forEach((child) => {
                  this.makeElementCollectable(child as HTMLElement);
                });
              }
            });
          });
        });

        observer.observe(document.body, {
          childList: true,
          subtree: true,
        });
      }

      private makeElementCollectable(element: HTMLElement) {
        // Store original styles to restore later
        const originalBoxShadow = element.style.boxShadow;
        const originalCursor = element.style.cursor;
        const originalTitle = element.title;

        // Add visual indicator that element is collectable (only during picker mode)
        element.style.boxShadow = "0 0 0 2px rgba(16, 185, 129, 0.3)";
        element.style.cursor = "grab";
        element.title = element.title || "Click to collect this item";

        // Add click handler for collection
        const collectHandler = async (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();

          await this.collectElement(element);

          // Remove collection ability after collecting
          element.removeEventListener("click", collectHandler);

          // Restore original styles instead of applying "collected" styles
          element.style.boxShadow = originalBoxShadow;
          element.style.cursor = originalCursor;
          element.title = originalTitle || "Collected!";
          element.removeAttribute("can-collect");
          element.setAttribute("collected", "true");
        };

        element.addEventListener("click", collectHandler);
      }

      private async collectElement(element: HTMLElement) {
        try {
          // Generate element snapshot
          const snapshot = await this.captureElementSnapshot(element);

          // Get element name from data attribute or generate one
          const itemName =
            element.dataset.collectName ||
            element.getAttribute("aria-label") ||
            element.textContent?.trim().slice(0, 30) ||
            `${element.tagName.toLowerCase()} element`;

          const itemDescription =
            element.dataset.collectDescription ||
            element.title ||
            `Collected from ${window.location.hostname}`;

          await this.addToInventory({
            type: "element",
            name: itemName,
            description: itemDescription,
            sourceUrl: window.location.href,
            data: {
              elementId: element.id || `collected-${Date.now()}`,
              tagName: element.tagName,
              className: element.className || null,
              snapshot: snapshot,
              originalText: element.textContent?.slice(0, 100) || null,
              // Use new comprehensive snapshot structure
              html: snapshot.html,
              styles: snapshot.styles,
              metadata: snapshot.metadata,
              // Keep legacy rect for backward compatibility
              rect: {
                width: snapshot.metadata.dimensions.width,
                height: snapshot.metadata.dimensions.height,
              },
            },
          });

          // Visual feedback that element was collected
          element.style.opacity = "0.5";
          element.style.transform = "scale(0.8)";
          element.style.transition = "all 0.3s ease";

          setTimeout(() => {
            element.style.border = "2px dashed #6366f1";
            element.style.opacity = "0.3";
          }, 300);

          this.showNotification(`Collected: ${itemName}`);
        } catch (error) {
          console.error("Failed to collect element:", error);
          this.showNotification("Failed to collect item");
        }
      }

      private getComputedStyles(element: HTMLElement): Record<string, string> {
        const computed = window.getComputedStyle(element);
        const importantStyles = [
          "color",
          "backgroundColor",
          "fontSize",
          "fontFamily",
          "fontWeight",
          "border",
          "borderRadius",
          "padding",
          "margin",
          "display",
          "position",
          "width",
          "height",
          "textAlign",
        ];

        const styles: Record<string, string> = {};
        importantStyles.forEach((prop) => {
          styles[prop] = computed.getPropertyValue(prop);
        });

        return styles;
      }

      private getComprehensiveStyles(
        element: HTMLElement,
      ): Record<string, string> {
        const computed = window.getComputedStyle(element);
        const importantStyles = [
          // Layout
          "display",
          "position",
          "top",
          "right",
          "bottom",
          "left",
          "width",
          "height",
          "minWidth",
          "minHeight",
          "maxWidth",
          "maxHeight",
          "margin",
          "marginTop",
          "marginRight",
          "marginBottom",
          "marginLeft",
          "padding",
          "paddingTop",
          "paddingRight",
          "paddingBottom",
          "paddingLeft",

          // Typography
          "color",
          "fontSize",
          "fontFamily",
          "fontWeight",
          "fontStyle",
          "lineHeight",
          "textAlign",
          "textDecoration",
          "textTransform",
          "letterSpacing",
          "wordSpacing",

          // Background & Border
          "backgroundColor",
          "backgroundImage",
          "backgroundSize",
          "backgroundRepeat",
          "backgroundPosition",
          "border",
          "borderTop",
          "borderRight",
          "borderBottom",
          "borderLeft",
          "borderRadius",
          "borderWidth",
          "borderStyle",
          "borderColor",

          // Visual Effects
          "opacity",
          "boxShadow",
          "transform",
          "overflow",
          "visibility",
          "cursor",
          "pointerEvents",

          // Flexbox & Grid
          "flexDirection",
          "flexWrap",
          "justifyContent",
          "alignItems",
          "alignSelf",
          "flex",
          "flexGrow",
          "flexShrink",
          "flexBasis",
        ];

        const styles: Record<string, string> = {};
        importantStyles.forEach((prop) => {
          const value = computed.getPropertyValue(prop);
          if (
            value &&
            value !== "auto" &&
            value !== "normal" &&
            value !== "initial"
          ) {
            styles[prop] = value;
          }
        });

        return styles;
      }

      private async captureElementSnapshot(element: HTMLElement): Promise<{
        html: string;
        styles: Record<string, string>;
        metadata: {
          tagName: string;
          textContent: string | null;
          dimensions: { width: number; height: number };
          hasImage: boolean;
          imageUrl?: string;
        };
      }> {
        try {
          const rect = element.getBoundingClientRect();

          // Get the element's HTML (sanitized)
          const clonedElement = element.cloneNode(true) as HTMLElement;

          // Remove any script tags for security
          const scripts = clonedElement.querySelectorAll("script");
          scripts.forEach((script) => script.remove());

          // For images, ensure we capture the src
          let hasImage = false;
          let imageUrl: string | undefined;

          if (element.tagName.toLowerCase() === "img") {
            const imgElement = element as HTMLImageElement;
            imageUrl = imgElement.src || imgElement.currentSrc;
            hasImage = true;
          } else {
            // Check for images within the element
            const images = clonedElement.querySelectorAll("img");
            if (images.length > 0) {
              hasImage = true;
              imageUrl = (images[0] as HTMLImageElement).src;
            }
          }

          // Get comprehensive computed styles
          const computedStyles = this.getComprehensiveStyles(element);

          return {
            html: clonedElement.outerHTML,
            styles: computedStyles,
            metadata: {
              tagName: element.tagName.toLowerCase(),
              textContent: element.textContent,
              dimensions: {
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              },
              hasImage,
              imageUrl,
            },
          };
        } catch (error) {
          console.error("Failed to capture element snapshot:", error);
          // Return a minimal fallback
          return this.createFallbackSnapshot(element);
        }
      }

      private createFallbackSnapshot(element: HTMLElement): {
        html: string;
        styles: Record<string, string>;
        metadata: {
          tagName: string;
          textContent: string | null;
          dimensions: { width: number; height: number };
          hasImage: boolean;
          imageUrl?: string;
        };
      } {
        const rect = element.getBoundingClientRect();
        const tagName = element.tagName.toLowerCase();

        return {
          html: element.outerHTML,
          styles: this.getComputedStyles(element),
          metadata: {
            tagName,
            textContent: element.textContent,
            dimensions: {
              width: Math.round(rect.width) || 100,
              height: Math.round(rect.height) || 60,
            },
            hasImage: tagName === "img",
            imageUrl:
              tagName === "img" ? (element as HTMLImageElement).src : undefined,
          },
        };
      }

      private showNotification(message: string) {
        const { host, shadow } = injectShadow({
          hostStyle: "position:fixed;top:20px;right:20px;z-index:1000001;",
          css: `
            .notification {
              background: #10b981;
              color: white;
              padding: 12px 16px;
              border-radius: 8px;
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
              font-size: 14px;
              box-shadow: 0 10px 15px -3px rgba(0,0,0,0.1);
              opacity: 1;
              transition: opacity 0.3s ease;
            }
            .notification.hiding { opacity: 0; }
          `,
        });
        const notification = document.createElement("div");
        notification.className = "notification";
        notification.textContent = message;
        shadow.appendChild(notification);

        setTimeout(() => {
          notification.classList.add("hiding");
          setTimeout(() => host.remove(), 300);
        }, 3000);
      }

      private hasNativePlayhtml(): boolean {
        // Check DOM signals — these work from the isolated world because the
        // DOM is shared between the page's main world and the extension's
        // isolated world. We can't check window.playhtml since each world
        // has its own window object.
        return (
          !!document.getElementById("playhtml-cursor-styles") ||
          !!document.querySelector("script[src*='/playhtml']") ||
          document.documentElement.dataset.playhtml === "true"
        );
      }

      // Checks for the page's own playhtml, waiting briefly because on dev
      // servers (Vite) page scripts may load after our content script.
      // Memoized: must run before the extension inits its own playhtml, which
      // sets the same DOM marker.
      private detectNativePlayhtml(): Promise<boolean> {
        this.nativePlayhtmlDetection ??= this.hasNativePlayhtml()
          ? Promise.resolve(true)
          : this.waitForNativePlayhtml(1500);
        return this.nativePlayhtmlDetection;
      }

      private waitForNativePlayhtml(timeoutMs: number): Promise<boolean> {
        return new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (this.hasNativePlayhtml()) {
              observer.disconnect();
              resolve(true);
            }
          });
          observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-playhtml"],
            childList: true,
            subtree: true,
          });
          // Also poll for the style element (added as a child, not an attribute)
          const interval = setInterval(() => {
            if (this.hasNativePlayhtml()) {
              clearInterval(interval);
              observer.disconnect();
              resolve(true);
            }
          }, 100);
          setTimeout(() => {
            clearInterval(interval);
            observer.disconnect();
            resolve(false);
          }, timeoutMs);
        });
      }

      // Send the extension's identity to the page's playhtml instance via a
      // CustomEvent on the shared DOM. The content script can't access
      // window.playhtml (isolated world), and inline <script> injection is
      // blocked by CSP. CustomEvents cross the world boundary via the DOM.
      //
      // Actions taken under the old anonymous identity are intentionally
      // orphaned — anonymous interactions have no continuity expectation.
      private injectIdentityIntoMainWorld() {
        if (!this.presencePlayerIdentity) return;

        const dispatch = () => {
          document.dispatchEvent(
            new CustomEvent("playhtml:configure-identity", {
              detail: detailForPage({
                playerIdentity: this.presencePlayerIdentity,
              }),
            }),
          );
        };

        // Dispatch immediately in case playhtml is already listening
        dispatch();

        // Also listen for playhtml signaling it's ready (handles the case
        // where our event fires before playhtml's init sets up the listener)
        document.addEventListener(
          "playhtml:ready",
          () => {
            dispatch();
            if (VERBOSE)
              console.log(
                "[we-were-online] Re-dispatched identity after playhtml ready signal",
              );
          },
          { once: true },
        );

        if (VERBOSE)
          console.log("[we-were-online] Dispatched identity injection event");
      }

      /**
       * Initialize social experiments (bottles, …) on this page. They run on
       * every page without its own playhtml, independent of cursor support. When no
       * experiment is active we open no connection at all. If the extension
       * hasn't already inited playhtml (cursor-site path), spin up a headless
       * instance (cursors off) so experiments have a createPageData handle.
       */
      private async ensureGlobalFeatures() {
        if (this.globalCleanup) return; // already running on this page

        const { anyGlobalFeatureActive, initGlobalFeatures } =
          await import("../features/global");
        if (!(await anyGlobalFeatureActive())) return;

        if (!this.playhtmlInstance) {
          // Skip pages that run their own playhtml. A second playhtml instance
          // shares the page DOM even from the isolated world: init() adopts
          // every capability element (can-move, can-toggle, …) into our room
          // and resets them to that room's empty data, so the site's elements
          // jump to their defaults.
          if (await this.detectNativePlayhtml()) return;

          // No instance yet on a page without playhtml: stand up our own,
          // in an extension-owned room isolated from any site's playhtml room so
          // WWO data can't be read/written by the host site. The room is
          // auto-prefixed with the page host; we add a `wwo` segment; the room
          // is domain-scoped (one guestbook per site).
          //
          // NOTE: on custom cursor-sites we instead REUSE the cursor instance
          // (set in setupPresence), whose room is the SITE's room — so bottles
          // are co-mingled there. Isolating that case needs a playhtml core
          // change (per-channel data room); tracked as a follow-up.
          const { playhtml } = await import("playhtml");
          await playhtml.init({
            cursors: { enabled: false },
            // Domain-scoped: one room per site (auto-prefixed with the host).
            // Bottles form one guestbook per domain; page scoping happens at
            // render (records carry pageUrl). A future per-page experiment
            // should namespace its channel key by path instead.
            room: "wwo",
          });
          this.playhtmlInstance = playhtml;
        }

        const color =
          this.presencePlayerIdentity?.playerStyle.colorPalette[0] ?? "#4a9a8a";
        const pid = this.presencePlayerIdentity?.publicKey ?? "anon";

        try {
          this.globalCleanup = await initGlobalFeatures({
            createPageData: this.playhtmlInstance.createPageData,
            getRoomId: () => this.playhtmlInstance?.roomId ?? "",
            presence: this.playhtmlInstance.presence,
            playerColor: color,
            playerPid: pid,
            onPageChange: (callback) => {
              this.pageChangeListeners.add(callback);
              return () => this.pageChangeListeners.delete(callback);
            },
          });
        } catch (err) {
          console.error("[we-were-online] initGlobalFeatures failed:", err);
        }
      }

      private async setupPresenceDetection() {
        // Cursors/presence are page-specific; bottles & other social
        // experiments run on every page. Set up presence first (which may init
        // our own playhtml for cursor sites), then always give the experiments
        // a chance to run — ensureGlobalFeatures is idempotent and self-gating.
        const visit = this.visit;
        const savedDataLoaded = await this.setupPresence();
        if (savedDataLoaded) {
          await this.ensureGlobalFeatures();
        } else {
          // Don't hold up the rest of the page for data that may never load.
          // Joins the setup queue, so leaving and coming back clears it first.
          this.savedData
            .then(() => {
              this.collaborationSetup = this.collaborationSetup
                .then(async () => {
                  if (visit === this.visit) await this.ensureGlobalFeatures();
                })
                .catch((error) =>
                  console.error("[we-were-online] bottles failed:", error),
                );
            })
            .catch((error) =>
              console.error("[we-were-online] saved data failed:", error),
            );
        }

        // Surface any pending announcements as a toast (no-op if all seen / no match)
        try {
          const { maybeInjectAnnouncementToast } =
            await import("../announcements/inject-toast");
          await maybeInjectAnnouncementToast();
        } catch (err) {
          console.error("[we-were-online] announcement toast failed:", err);
        }
      }

      /** Returns whether features that need saved data can start right away. */
      private async setupPresence(): Promise<boolean> {
        const { getCustomSiteRoom, getCustomSiteSettings, initCustomSite } =
          await import("../custom-sites");
        const customSiteSettings = getCustomSiteSettings();
        if (
          !shouldInitializeCopresence({
            featureEnabled: await isFeatureEnabled("COPRESENCE"),
            customSiteCursorsEnabled:
              customSiteSettings?.cursorsEnabled ?? false,
          })
        ) {
          // Event pages (the Internet Walk) match walkers to their browsing by
          // the extension's identity, so they get it even without shared cursors.
          if (
            isSessionScrapsPageUrl(
              window.location.href,
              ALLOW_LOCAL_SESSION_SCRAPS_PAGES,
            ) &&
            (await this.detectNativePlayhtml())
          ) {
            this.injectIdentityIntoMainWorld();
          }
          return true;
        }

        // On pages that already run playhtml, defer presence/cursors to the
        // page's instance (we only inject our identity). We don't stand up our
        // own cursor instance here — but bottles still get one later via
        // ensureGlobalFeatures, in their own extension-owned room.
        if (await this.detectNativePlayhtml()) {
          if (VERBOSE) console.log("[we-were-online] Native playhtml detected");
          this.injectIdentityIntoMainWorld();
          this.listenForPresenceCount();
          return true;
        }

        // Initialize PlayHTML only for sites with explicit extension cursor support.
        const enableCursors = customSiteSettings?.cursorsEnabled ?? false;
        if (
          !shouldStartExtensionPresence({
            nativePlayhtmlDetected: false,
            cursorsEnabled: enableCursors,
          })
        ) {
          return true;
        }

        const { playhtml } = await import("playhtml");
        const startPath = window.location.pathname;
        const initialized = playhtml.init({
          room: getCustomSiteRoom,
          defaultRoomOptions: customSiteSettings?.defaultRoomOptions,
          cursors: {
            enabled: enableCursors,
            playerIdentity: this.presencePlayerIdentity,
            coordinateMode: "absolute",
          },
        });
        this.savedData = initialized.then(async () => {
          // Wikipedia redirects rewrite the address soon after load. playhtml
          // only starts watching the address once it has connected, so a change
          // before then would leave us in a different room from everyone who
          // came by the article's real address.
          if (window.location.pathname !== startPath) {
            await playhtml.handleNavigation();
          }
        });
        // Cursors, the people count and chat don't need the page's saved data,
        // so a page that can't load it still shows who is here.
        const savedDataLoaded = await settlesWithin(
          this.savedData,
          SAVED_DATA_WAIT_MS,
        );
        // Without a cursor client playhtml has not connected at all yet.
        if (!savedDataLoaded && !playhtml.cursorClient) await this.savedData;
        this.playhtmlInstance = playhtml;
        this.listenForPresenceCount();

        // Domain-specific features (link glow, follow, nav broadcast) reuse the
        // instance just inited above.
        if (enableCursors) {
          const live = playhtml.cursorClient
            ? createLiveCursorClient(() => playhtml.cursorClient)
            : null;
          const cursorClient = live?.client ?? null;
          this.liveCursorCleanup = live?.destroy ?? null;
          try {
            // Retain the cleanup so its presence-room socket and listeners are
            // torn down on unload/invalidation instead of leaking per navigation.
            this.customSiteCleanup = await initCustomSite({
              createPageData: playhtml.createPageData,
              createPresenceRoom: playhtml.createPresenceRoom,
              savedData: this.savedData,
              presence: playhtml.presence,
              cursorClient,
              playerColor:
                this.presencePlayerIdentity?.playerStyle.colorPalette[0] ??
                "#4a9a8a",
            });
          } catch (err) {
            console.error("[we-were-online] initCustomSite failed:", err);
          }
          // Emote wheel rides the same cursor layer; peers are only present
          // where cursors are enabled, so it lives inside this block. Gated
          // behind its feature gate while it is still in progress.
          const emotesEnabled = await isFeatureEnabled("EMOTES");
          if (cursorClient && emotesEnabled) {
            try {
              const { initEmotes } = await import("../features/emotes");
              this.emoteCleanup = initEmotes({
                presence: playhtml.presence,
                cursorClient,
              });
            } catch (err) {
              console.error("[we-were-online] initEmotes failed:", err);
            }
          }
          // Phones have no hover or keys, so tapping someone's cursor opens a
          // card with Follow and the emotes. The menu checks the phone layout
          // on every tap, so rotating into it works without a reload.
          if (cursorClient && typeof window.matchMedia === "function") {
            try {
              const { initPeerTapMenu } =
                await import("../features/PeerTapMenu");
              this.peerTapCleanup = initPeerTapMenu({
                cursorClient,
                emotesEnabled,
              });
            } catch (err) {
              console.error("[we-were-online] initPeerTapMenu failed:", err);
            }
          }
        }
        return savedDataLoaded;
      }

      // Registered once per page; a bfcache restore re-runs presence setup and
      // must not stack another listener.
      private listeningForPresenceCount = false;

      private listenForPresenceCount() {
        if (this.listeningForPresenceCount || !("cursors" in window)) return;
        this.listeningForPresenceCount = true;

        const emit = () => {
          currentPresenceCount = (window as any).cursors.allColors.length;
        };

        (window as any).cursors.on("allColors", emit);
        emit(); // read initial value
      }

      // Someone can leave and come back while the first setup is still waiting
      // (native playhtml detection alone takes 1.5s). Setups run one after
      // another, each clearing what the last one built, so the page never ends
      // up with two pills, chats, or lobby sockets.
      private collaborationSetup: Promise<void> = Promise.resolve();

      private startCollaboration(): Promise<void> {
        this.collaborationSetup = this.collaborationSetup.then(async () => {
          this.teardown();
          try {
            await this.setupPresenceDetection();
          } catch (error) {
            console.error("[we-were-online] presence setup failed:", error);
          }
        });
        return this.collaborationSetup;
      }

      // Release the collaborative-feature resources this instance owns (custom
      // site presence-room socket + listeners, emote wheel, global features) so
      // they don't leak across page navigation or extension invalidation. Safe
      // to call more than once; each cleanup is cleared after running.
      teardown() {
        this.visit++;
        this.customSiteCleanup?.();
        this.customSiteCleanup = null;
        this.liveCursorCleanup?.();
        this.liveCursorCleanup = null;
        this.emoteCleanup?.();
        this.emoteCleanup = null;
        this.peerTapCleanup?.();
        this.peerTapCleanup = null;
        this.globalCleanup?.();
        this.globalCleanup = null;
      }

      /** The page changed address without loading (a single-page app). */
      handlePageChange() {
        for (const callback of this.pageChangeListeners) callback();
      }

      // Recreate the collaborative-feature resources torn down before the page
      // entered bfcache. Called from the pageshow-restore path. The underlying
      // playhtml instance is never torn down (only the presence-room socket and
      // feature listeners are), so this re-runs the same presence setup that
      // created those cleanups; each init helper is self-gating or was cleared
      // by teardown, so re-running rebuilds exactly what was released.
      async reinitCollaboration() {
        if (!this.isInitialized) return;
        await this.startCollaboration();
      }
    }

    // Initialize extension when DOM is ready
    let extensionInstance: PlayHTMLExtension | null = null;
    let collectorManager: CollectorManager | null = null;
    let overlayUI: InjectedReactUI | null = null;
    let milestoneToastUI: InjectedReactUI | null = null;
    let milestoneToastsEnabled = true;
    let overlayVisible = false;
    let overlayRevision = 0;

    const toggleHistoricalOverlay = async (launch?: TrailsLaunch) => {
      const currentRevision = ++overlayRevision;
      try {
        overlayVisible = !overlayVisible;

        if (overlayVisible) {
          if (VERBOSE) console.log("[HistoricalOverlay] Activating overlay...");

          // Pause collection while overlay is open — cursor/scroll events from
          // interacting with the overlay UI shouldn't pollute the data.
          collectorManager?.pauseAll();

          await import(
            /* @vite-ignore */ browser.runtime.getURL("historical-overlay.js")
          );
          if (currentRevision !== overlayRevision || !overlayVisible) return;
          const mountHistoricalOverlay = (
            globalThis as typeof globalThis & {
              wwoHistoricalOverlay?: (props: {
                visible: boolean;
                currentUrl: string;
                onClose: () => void;
                initialSource?: TrailsLaunch["source"];
                initialUiHidden?: boolean;
              }) => InjectedReactUI;
            }
          ).wwoHistoricalOverlay;
          if (!mountHistoricalOverlay) {
            throw new Error("Historical overlay did not register");
          }

          overlayUI = mountHistoricalOverlay({
            visible: true,
            currentUrl: window.location.href,
            onClose: () => toggleHistoricalOverlay(),
            initialSource: launch?.source,
            initialUiHidden: launch?.uiHidden,
          });

          if (VERBOSE) console.log("[HistoricalOverlay] Overlay activated");
        } else {
          overlayUI?.destroy();
          overlayUI = null;

          // Resume collection now that the overlay is closed.
          collectorManager?.resumeAll();

          if (VERBOSE) console.log("[HistoricalOverlay] Overlay deactivated");
        }
      } catch (error) {
        if (currentRevision !== overlayRevision) return;
        console.error("[HistoricalOverlay] Failed to toggle overlay:", error);
        overlayVisible = false;
        overlayUI?.destroy();
        overlayUI = null;
        collectorManager?.resumeAll();
      }
    };

    // Tell page features and the overlay about the new URL when the page
    // navigates without loading: back/forward arrives as popstate, pushState/replaceState as a
    // message from the background (SAME_DOCUMENT_NAVIGATION_MESSAGE).
    const handleNavigation = onEachNewUrl(() => {
      extensionInstance?.handlePageChange();
      if (overlayVisible && overlayUI) {
        overlayUI.render({
          visible: true,
          currentUrl: window.location.href,
          onClose: () => toggleHistoricalOverlay(),
        });
      }
    });

    window.addEventListener("popstate", handleNavigation);

    // `#wwo-trails=everyone` opens the overlay on load (or when the hash
    // changes) so an agent can drive a recording of everyone's trails. Only
    // people with the internal EVERYONE_TRAILS feature get this switch.
    const openTrailsFromHash = async () => {
      const launch = parseTrailsLaunch(window.location.hash);
      if (!launch || !(await isFeatureEnabled("EVERYONE_TRAILS"))) return;
      if (overlayVisible) await toggleHistoricalOverlay();
      await toggleHistoricalOverlay(launch);
    };
    window.addEventListener("hashchange", () => {
      void openTrailsFromHash();
    });

    const initializeCollectors = async () => {
      try {
        if (VERBOSE) {
          console.log("[Collections] Initializing collector manager...");
        }
        collectorManager = new CollectorManager();

        // Register collectors
        const cursorCollector = new CursorCollector();
        collectorManager.registerCollector(cursorCollector);

        const navigationCollector = new NavigationCollector();
        collectorManager.registerCollector(navigationCollector);

        const viewportCollector = new ViewportCollector();
        collectorManager.registerCollector(viewportCollector);

        const keyboardCollector = new KeyboardCollector();
        collectorManager.registerCollector(keyboardCollector);

        if (await isFeatureEnabled("SCRAPS")) {
          // Scraps are local-only, so an unsupported saved mode is replaced
          // before the collector starts.
          await settleCollectionModes(["element"]);
          const scrapCollector = new ScrapCollector();
          collectorManager.registerCollector(scrapCollector);
          watchScrapsDebugOverlay(scrapCollector);
        }

        // A site the person turned off starts nothing, so check before init.
        const manager = collectorManager;
        await manager.setSiteLevel(await getSiteLevel(window.location.hostname));
        watchSiteLevel(window.location.hostname, (level) => {
          void manager.setSiteLevel(level).catch(console.error);
        });

        // Initialize manager (loads saved enabled state)
        await collectorManager.init();
        // The context may have been invalidated while this was starting.
        if (ctx?.isInvalid) {
          collectorManager.shutdown();
          return;
        }

        // Best-effort final flush; browsers may not wait for async unload work.
        // beforeunload also fires for download and mail links and when the
        // person chooses to stay, so only pagehide stops collecting. A page
        // that comes back from the bfcache starts again with current settings.
        window.addEventListener("beforeunload", () => {
          void manager.flushAll().catch(console.error);
        });
        window.addEventListener("pagehide", () => {
          void manager.stopAll().catch(console.error);
        });
        window.addEventListener("pageshow", (event: PageTransitionEvent) => {
          if (!event.persisted) return;
          void getSiteLevel(window.location.hostname)
            .then((level) => manager.resume(level))
            .catch(console.error);
        });
        if (VERBOSE) {
          console.log(
            "[Collections] Collector manager initialized successfully",
          );
        }
      } catch (error) {
        console.error(
          "[Collections] Failed to initialize collector manager:",
          error,
        );
      }
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        extensionInstance = new PlayHTMLExtension();
        extensionInstance.init();
        initializeCollectors().catch(console.error).then(openTrailsFromHash);
        setupModeChangeListener();
      });
    } else {
      extensionInstance = new PlayHTMLExtension();
      extensionInstance.init();
      initializeCollectors().catch(console.error).then(openTrailsFromHash);
      setupModeChangeListener();
    }

    // Tear down the extension's collaborative-feature resources when the page
    // goes away or the extension is invalidated, and restore them if the page
    // comes back from the bfcache.
    //
    // pagehide fires both on real unload AND when the page is frozen into the
    // bfcache for back/forward navigation (event.persisted === true). We tear
    // down in both cases: the collaborative features hold open WebSockets, which
    // Chrome won't keep alive in the bfcache anyway, so leaving them running
    // would just leak a stale connection into a frozen page. The listeners are
    // NOT { once: true } — a restored page can navigate away again and must be
    // able to tear down (and re-restore) on each round trip.
    //
    // pageshow with event.persisted === true means the page was restored from
    // the bfcache with its script state intact but its resources released on
    // pagehide; re-establish the collaborative features so the resumed page
    // isn't left with dead collaboration. beforeunload is not used: it also
    // fires for download and mail links, where the page stays.
    const teardownExtension = () => extensionInstance?.teardown();
    window.addEventListener("pagehide", teardownExtension);
    window.addEventListener("pageshow", (event: PageTransitionEvent) => {
      if (event.persisted) {
        void extensionInstance?.reinitCollaboration();
      }
    });
    ctx?.onInvalidated(teardownExtension);
    // Once the extension context is gone the background is unreachable, so
    // collectors stop listening and buffered events are dropped, not retried.
    ctx?.onInvalidated(() => collectorManager?.shutdown());

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[PLAYER_IDENTITY_STORAGE_KEY]) return;
      void extensionInstance?.refreshPresenceIdentity().catch(console.error);
    });

    // Keyboard shortcut for overlay (Cmd/Ctrl+Shift+H)
    document.addEventListener("keydown", (e) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        (e.key === "H" || e.key === "h")
      ) {
        e.preventDefault();
        toggleHistoricalOverlay();
      }
    });

    const showMilestoneToast = (milestone: MilestoneToastData): void => {
      if (!milestoneToastsEnabled) return;
      milestoneToastUI?.destroy();

      let ui: InjectedReactUI | null = null;

      const handleCta = (action: MilestoneToastData["ctaAction"]) => {
        if (action === "TOGGLE_HISTORICAL_OVERLAY") {
          toggleHistoricalOverlay();
        } else if (action === "OPEN_PORTRAIT") {
          browser.runtime.sendMessage({
            type: "OPEN_TAB",
            url: browser.runtime.getURL("portrait.html"),
          });
        }
      };

      const handleDismiss = () => {
        ui?.destroy();
        if (milestoneToastUI === ui) {
          milestoneToastUI = null;
        }
        ui = null;
      };

      ui = injectShadowReact(
        MilestoneToast,
        {
          milestone,
          onCta: handleCta,
          onDismiss: handleDismiss,
          autoHideMs: MILESTONE_DURATION_MS,
        },
        {
          hostStyle: "position:fixed;bottom:20px;left:20px;z-index:2147483647;",
          css: MILESTONE_TOAST_CSS,
          fontUrl: MILESTONE_TOAST_FONT_URL,
        },
      );
      milestoneToastUI = ui;
    };

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[MILESTONE_TOASTS_ENABLED_KEY]) return;
      milestoneToastsEnabled =
        changes[MILESTONE_TOASTS_ENABLED_KEY].newValue !== false;
      if (!milestoneToastsEnabled) {
        milestoneToastUI?.destroy();
        milestoneToastUI = null;
      }
    });

    // Listen for messages from popup/devtools
    browser.runtime.onMessage.addListener(
      (message: any, sender: any, sendResponse: any) => {
        if (message.type === "PING") {
          sendResponse({ status: "pong", url: window.location.href });
          return true; // Keep message channel open for async response
        }

        if (message.type === "CHECK_PLAYHTML_STATUS") {
          const status = extensionInstance?.checkPlayHTMLStatus() || {
            elementCount: 0,
            detected: false,
          };
          sendResponse(status);
          return true; // Keep message channel open for async response
        }

        if (message.type === "ACTIVATE_ELEMENT_PICKER") {
          extensionInstance?.activateElementPicker();
          sendResponse({ success: true });
          return true; // Keep message channel open for async response
        }

        if (message.type === SAME_DOCUMENT_NAVIGATION_MESSAGE) {
          handleNavigation();
          sendResponse({ success: true });
          return true;
        }

        if (message.type === "TOGGLE_HISTORICAL_OVERLAY") {
          toggleHistoricalOverlay();
          sendResponse({ success: true, visible: overlayVisible });
          return true;
        }

        if (message.type === "SHOW_MILESTONE") {
          showMilestoneToast(message.milestone);
          sendResponse({ success: true });
          return true;
        }

        // Collector management messages
        if (message.type === "GET_COLLECTOR_STATUSES") {
          if (!collectorManager) {
            sendResponse({
              statuses: [],
              error: "Collector manager not initialized",
            });
            return true;
          }
          const statuses = collectorManager.getCollectorStatuses();
          sendResponse({ statuses });
          return true;
        }

        if (message.type === "ENABLE_COLLECTOR") {
          if (!collectorManager) {
            sendResponse({
              success: false,
              error: "Collector manager not initialized",
            });
            return true;
          }
          if (!message.collectorType) {
            sendResponse({ success: false, error: "Missing collectorType" });
            return true;
          }
          collectorManager
            .enableCollector(message.collectorType)
            .then(() => {
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Failed to enable collector:", error);
              sendResponse({
                success: false,
                error: error.message || String(error),
              });
            });
          return true;
        }

        if (message.type === "DISABLE_COLLECTOR") {
          if (!collectorManager) {
            sendResponse({
              success: false,
              error: "Collector manager not initialized",
            });
            return true;
          }
          if (!message.collectorType) {
            sendResponse({ success: false, error: "Missing collectorType" });
            return true;
          }
          collectorManager
            .disableCollector(message.collectorType)
            .then(() => {
              sendResponse({ success: true });
            })
            .catch((error) => {
              console.error("Failed to disable collector:", error);
              sendResponse({
                success: false,
                error: error.message || String(error),
              });
            });
          return true;
        }

        if (message.type === "GET_PRESENCE_COUNT") {
          sendResponse({ count: currentPresenceCount });
          return true;
        }

        return; // Don't keep the channel open for other message types
      },
    );

    function setupModeChangeListener() {
      try {
        browser.storage.onChanged.addListener((changes, area) => {
          if (area !== "local" || !collectorManager) return;
          const modeKeyPrefix = collectionModeStorageKey("");
          for (const key of Object.keys(changes)) {
            if (!key.startsWith(modeKeyPrefix)) continue;
            const type = key.slice(modeKeyPrefix.length) as CollectionEventType;
            // Only collectors registered on this page can change mode here.
            if (!collectorManager.getCollector(type)) continue;
            const mode = normalizeCollectionMode(type, changes[key]?.newValue);
            collectorManager.setMode(type, mode).catch(console.error);
          }
        });
      } catch (e) {
        console.warn("[Content] Failed to set up mode change listener", e);
      }
    }
  },
});

/**
 * Follows the popup's scraps debug switch, which only counts while developer
 * mode is on, so open pages show or hide the overlay without a reload.
 */
function watchScrapsDebugOverlay(collector: ScrapCollector): void {
  let devMode = false;
  let overlay = false;
  const apply = () => collector.setDebugOverlay(devMode && overlay);
  browser.storage.local
    .get([DEV_MODE_KEY, SCRAPS_DEBUG_KEY])
    .then((stored) => {
      devMode = Boolean(stored[DEV_MODE_KEY]);
      overlay = Boolean(stored[SCRAPS_DEBUG_KEY]);
      apply();
    })
    .catch(() => {});
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (!changes[DEV_MODE_KEY] && !changes[SCRAPS_DEBUG_KEY]) return;
    if (changes[DEV_MODE_KEY])
      devMode = Boolean(changes[DEV_MODE_KEY].newValue);
    if (changes[SCRAPS_DEBUG_KEY]) {
      overlay = Boolean(changes[SCRAPS_DEBUG_KEY].newValue);
    }
    apply();
  });
}
