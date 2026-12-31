// ABOUTME: The back face of the collage in the studio: paper, the front showing through, the sources.
// ABOUTME: Sets the same markup the bake rasterizes, with the same inlined fonts, so it matches the export.

import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CollageFrame } from "./collageRecord";
import type { CollagePaper } from "./collageFormats";
import {
  backInk,
  backPaper,
  type BackLook,
  collageBackMarkup,
  type BackFavicon,
  type BackThumbnail,
  type CollageBackContent,
} from "./collageBack";
import { collageProvenance } from "./collageRecord";
import {
  backAssets,
  bleedDataUrl,
  resolveBackFavicons,
  resolveBackThumbnails,
  type BackAssets,
} from "./bakeCollageBack";
import { inertWhen } from "./inertWhen";
import { paperBackground } from "./paperGrain";

interface CollageBackFaceProps {
  frame: CollageFrame;
  paper: CollagePaper;
  content: CollageBackContent;
  look: BackLook;
  /** The baked front, shown mirrored and faint, or null while there is none. */
  front: Blob | null;
  /** Whether the collage is turned over, so this face is the one being read. */
  showing: boolean;
  /**
   * Whether to read everything the back needs before it is turned to, so it
   * is already written when it is. Without it nothing is fetched until then.
   */
  prepare?: boolean;
  /** Told when something the back needs could not be read. */
  onProblem: (text: string) => void;
  /**
   * Told as the title written on the back is edited. Without it the title is
   * only read, as on a published collage.
   */
  onTitle?: (title: string) => void;
}

/** Where the written title sits on the back, and the type it is set in. */
interface TitlePlace {
  left: number;
  top: number;
  width: number;
  height: number;
  font: string;
}

/**
 * Finds the title the back's markup wrote, measured in the back's own units.
 * Offsets are summed rather than read from the screen, because the sheet is
 * scaled and turned in 3D.
 */
function titlePlace(container: HTMLElement): TitlePlace | null {
  const title = container.querySelector<HTMLElement>(".collage-back__title");
  if (!title) return null;
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = title;
  while (node && node !== container) {
    left += node.offsetLeft;
    top += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  if (node !== container) {
    throw new Error("The back's title is not laid out inside the back");
  }
  return {
    left,
    top,
    width: title.offsetWidth,
    height: title.offsetHeight,
    font: title.style.font,
  };
}

export function CollageBackFace({
  frame,
  paper,
  content,
  look,
  front,
  showing,
  prepare = false,
  onProblem,
  onTitle,
}: CollageBackFaceProps) {
  const wanted = showing || prepare;
  const textRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<TitlePlace | null>(null);
  const [assets, setAssets] = useState<BackAssets | null>(null);
  const [favicons, setFavicons] = useState<ReadonlyMap<string, BackFavicon>>(
    () => new Map(),
  );
  const [thumbnails, setThumbnails] = useState<
    ReadonlyMap<string, BackThumbnail>
  >(() => new Map());
  const [bleed, setBleed] = useState<string | null>(null);

  // Nothing is fetched until the back is being read, or asked to be ready.
  useEffect(() => {
    if (!wanted || assets) return;
    let cancelled = false;
    backAssets()
      .then((loaded) => {
        if (!cancelled) setAssets(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          onProblem(
            `the back could not be written — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [assets, onProblem, wanted]);

  // The key stands for the list of pages and their favicons, so moving pieces
  // around fetches nothing.
  const sources = useMemo(() => collageProvenance(content.pieces), [content.pieces]);
  const sourcesKey = sources
    .map((source) => `${source.pageUrl}\n${source.faviconUrl ?? ""}`)
    .join("\n");
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void resolveBackFavicons(sources).then((resolved) => {
      if (!cancelled) setFavicons(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [wanted, sourcesKey]);

  // Pieces are drawn small once each and kept, so turning the collage over
  // again, or moving a piece, redraws nothing.
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void resolveBackThumbnails(content.pieces).then((resolved) => {
      if (!cancelled) setThumbnails(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [wanted, content.pieces]);

  useEffect(() => {
    if (!front) {
      setBleed(null);
      return;
    }
    let cancelled = false;
    bleedDataUrl(front, frame, paper)
      .then((url) => {
        if (!cancelled) setBleed(url);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          onProblem(
            `the front could not be shown through the back — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [frame, front, onProblem, paper]);

  const markup = useMemo(
    () =>
      assets
        ? collageBackMarkup({
            frame,
            paper,
            content,
            favicons,
            thumbnails,
            bleed,
            markIcon: assets.markIcon,
            look,
          })
        : null,
    [assets, bleed, content, favicons, frame, look, paper, thumbnails],
  );

  // The written title is overlaid with a field set in the same place and type,
  // so it is edited where it is read. The markup stays the one the bake draws.
  const editable = onTitle !== undefined;
  useLayoutEffect(() => {
    const container = textRef.current;
    setPlace(container && markup && editable ? titlePlace(container) : null);
  }, [editable, markup]);

  const card = backPaper(paper, look);
  const ink = backInk(card.color);
  const name = content.title.trim() || "untitled";
  return (
    <section
      className="collage-back"
      ref={inertWhen(!showing)}
      aria-label={`The back of ${name}`}
      style={{
        width: frame.width,
        height: frame.height,
        // Bare paper while the writing's fonts are still being read.
        ...paperBackground(card.color, card.grain, frame.width, frame.height),
      }}
    >
      {assets && markup && (
        <>
          <style>{assets.fontFaces}</style>
          <div
            ref={textRef}
            className={`collage-back__text${place ? " collage-back__text--titled" : ""}`}
            dangerouslySetInnerHTML={{ __html: markup }}
          />
          {place && onTitle && (
            <textarea
              className="collage-back__title-field"
              value={content.title}
              placeholder="untitled"
              aria-label="Collage title"
              rows={1}
              spellCheck={false}
              onChange={(event) =>
                // A title is one line; a pasted break becomes a space.
                onTitle(event.target.value.replace(/[\r\n]+/g, " "))
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              style={
                {
                  left: place.left,
                  top: place.top,
                  width: place.width,
                  height: place.height,
                  font: place.font,
                  color: ink.ink,
                  "--collage-back-muted": ink.muted,
                } as React.CSSProperties
              }
            />
          )}
        </>
      )}
      <div className="collage-frame__edge" />
    </section>
  );
}
