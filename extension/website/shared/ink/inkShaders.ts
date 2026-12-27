// ABOUTME: WebGL2 shader sources for the ink renderer: strokes, click ripples, tiles and how ink fades.
// ABOUTME: Strokes and ripples are distance fields, so edges stay smooth at any zoom without multisampling.

import { ALL_GONE, QUICK_GONE } from "./inkFade";
import { MAX_NEARBY_PX, NEARBY_SEGMENTS } from "./inkGeometry";
import { MAX_TRAIT } from "./inkTimeline";

/** Texels per slot in the slot table, and slots per table row. */
export const TEXELS_PER_SLOT = 4;
export const TABLE_WIDTH = 2048;
export const SLOTS_PER_ROW = TABLE_WIDTH / TEXELS_PER_SLOT;
export const POINTS_WIDTH = 4096;

/**
 * Words per segment to draw. Each is one quad:
 *   0: its first point (24 bits), and SEGMENT_AT_TIP
 *   1: strength at its start and end, 16 bits each, up to MAX_TRAIT
 *   2: width at its start and end, likewise
 *   3, 4: when its start and end were drawn, in seconds, as floats
 */
export const WORDS_PER_SEGMENT = 5;
/** The stroke is being drawn: it ends at its tip, not its last point. */
export const SEGMENT_AT_TIP = 1 << 24;

// Ink is kept as two textures. One holds its color. The other holds how fresh
// it is, as two numbers that halve at a steady rate: one every half-life, one
// SLOW times slower. They are stored as they were at the texture's base time,
// so ink of any age shares a texture and nothing is redrawn as it fades: the
// passing time is one multiplication when it is shown. Both are premultiplied
// by how much of the pixel the ink covers, which the color keeps as its alpha.
//
// Ink hides what it is drawn over. Fading alone would still let thousands of
// faint lines add up to a dark page.
const FADE_COMMON = `
uniform highp float uBase;  // seconds
uniform highp vec2 uRates;  // halvings per second
vec2 freshness(float strength, float drawnAt) {
  return strength * exp2((drawnAt - uBase) * uRates);
}
`;

// Neighboring segments split the pixels they share: each goes to the nearest
// one. Otherwise soft edges would add up where they meet.
const STROKE_COMMON = `
uniform highp usampler2D uPoints;
uvec4 pointAt(int i) { return texelFetch(uPoints, ivec2(i % ${POINTS_WIDTH}, i / ${POINTS_WIDTH}), 0); }
float progressOf(uvec4 point) { return float(point.z & 0xffffu) / 65535.0; }
`;

export const STROKE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uvec3 aSegment;
layout(location = 1) in vec2 aTimes;
uniform highp sampler2D uTable;
uniform vec4 uView;
uniform float uPx;      // page units per device pixel
flat out vec4 vRadii;   // start radius, end radius, plate growth, textured
flat out vec4 vInk;     // color, alpha
flat out vec4 vPlate;   // color, alpha
flat out vec4 vFresh;   // at the start, at the end
flat out float vTo;     // progress the stroke ends at
flat out float vNear;   // how far along the line to look for nearer segments
flat out ivec3 vPlace;  // first point, segment, segments
${FADE_COMMON}${STROKE_COMMON}
vec4 slotTexel(int slot, int k) {
  return texelFetch(uTable, ivec2((slot % ${SLOTS_PER_ROW}) * ${TEXELS_PER_SLOT} + k, slot / ${SLOTS_PER_ROW}), 0);
}

// Which way the stroke runs in the segment past the end, or 0 when there is none
// or it doubles back.
vec2 joining(vec2 end, int first, int beyond, int count, float ahead, vec2 along) {
  if (beyond < 0 || beyond >= count) return vec2(0.0);
  vec2 run = (uintBitsToFloat(pointAt(first + beyond).xy) - end) * ahead;
  float len = length(run);
  if (len < 1e-6 || dot(run, along) <= 0.0) return vec2(0.0);
  return run / len;
}

void main() {
  int corner = gl_VertexID;
  int index = int(aSegment.x & 0xffffffu);
  bool atTip = (aSegment.x & ${SEGMENT_AT_TIP}u) != 0u;
  uvec4 a = pointAt(index);
  uvec4 b = pointAt(index + 1);
  int slot = int(a.w);
  vec4 place = slotTexel(slot, 0);      // first point, point count, textured, tip
  vec4 ink = slotTexel(slot, 1);        // color, radius
  vec4 plate = slotTexel(slot, 2);      // color, growth (0: no plate)
  vec4 extra = slotTexel(slot, 3);      // end taper, end once done, alpha, plate alpha
  int first = int(place.x);
  int count = int(place.y);
  int segment = index - first;
  float to = atTip ? place.w : extra.y;
  float endTaper = atTip ? extra.x : 1.0;

  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vRadii = vec4(0.0); vInk = vec4(0.0); vPlate = vec4(0.0); vFresh = vec4(0.0);
  vTo = to; vNear = 0.0; vPlace = ivec3(first, segment, count - 1);
  float ta = progressOf(a);
  float tb = progressOf(b);
  if (ta >= to) return;
  float ub = clamp((to - ta) / max(tb - ta, 1e-6), 0.0, 1.0);

  vec2 strengths = vec2(aSegment.y & 0xffffu, aSegment.y >> 16) / 65535.0 * ${MAX_TRAIT}.0;
  vec2 widths = vec2(aSegment.z & 0xffffu, aSegment.z >> 16) / 65535.0 * ${MAX_TRAIT}.0;
  vec2 pa = uintBitsToFloat(a.xy);
  vec2 pb = uintBitsToFloat(b.xy);
  float ra = float((a.z >> 16) & 0xffu) / 255.0 * mix(1.0, float(a.z >> 24) / 255.0, endTaper) * widths.x;
  float rb = float((b.z >> 16) & 0xffu) / 255.0 * mix(1.0, float(b.z >> 24) / 255.0, endTaper) * widths.y;
  vec2 end = mix(pa, pb, ub);
  vRadii = vec4(ra * ink.w, mix(ra, rb, ub) * ink.w, plate.w, place.z);
  vFresh.xy = freshness(strengths.x, aTimes.x);
  vFresh.zw = mix(vFresh.xy, freshness(strengths.y, aTimes.y), ub);
  vInk = vec4(ink.rgb, extra.z);
  vPlate = vec4(plate.rgb, extra.w);

  float reach = max(vRadii.x, vRadii.y) + plate.w + uPx;
  vNear = min((ink.w + plate.w + min(uPx, 2.0)) * 2.0, ${MAX_NEARBY_PX}.0);
  float wobble = place.z * 1.5;
  reach += wobble;
  vec2 along = end - pa;
  float len = length(along);
  along = len > 1e-6 ? along / len : vec2(1.0, 0.0);
  vec2 across = vec2(-along.y, along.x);
  bool atEnd = (corner & 1) == 1;
  bool far = (corner & 2) == 2;
  // Only the stroke's own ends need room for a round cap. Where it carries on
  // into the next segment, the quads just have to meet around the bend.
  vec2 join = vec2(0.0);
  if (len > 1e-6) {
    if (!atEnd) join = joining(pa, first, segment - 1, count, -1.0, along);
    else if (to > tb) join = joining(pb, first, segment + 2, count, 1.0, along);
  }
  float past = join == vec2(0.0)
    ? reach
    : min(reach, reach * abs(dot(join, across)) + uPx + wobble);
  vec2 page = (atEnd ? end + along * past : pa - along * past) + across * (far ? reach : -reach);
  vec2 ndc = (page - uView.xy) / uView.zw * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}`;

export const STROKE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uView;
uniform float uPx;
uniform float uHeight;  // device pixels
flat in vec4 vRadii;
flat in vec4 vInk;
flat in vec4 vPlate;
flat in vec4 vFresh;
flat in float vTo;
flat in float vNear;
flat in ivec3 vPlace;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outFresh;
${STROKE_COMMON}
float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float grain(vec2 p) {
  float sum = 0.0, weight = 0.5;
  for (int i = 0; i < 4; i++) { sum += weight * noise(p); p *= 2.0; weight *= 0.5; }
  return sum - 0.47;
}

// Squared distance to a segment, how far along it, and its length. Neighbors
// have to get the very same numbers for it as it does itself, so everything
// comes from the page position of the pixel and the points as stored.
vec3 segmentAt(uvec4 a, uvec4 b, vec2 page) {
  vec2 pa = uintBitsToFloat(a.xy);
  vec2 pb = uintBitsToFloat(b.xy);
  float ta = progressOf(a);
  float tb = progressOf(b);
  if (tb > vTo) pb = mix(pa, pb, clamp((vTo - ta) / max(tb - ta, 1e-6), 0.0, 1.0));
  vec2 along = pb - pa;
  float square = dot(along, along);
  vec2 offset = page - pa;
  float at = square > 0.0 ? dot(offset, along) / square : 0.0;
  float len = sqrt(square);
  if (at <= 0.0) return vec3(dot(offset, offset), 0.0, len);
  if (at >= 1.0) { vec2 past = page - pb; return vec3(dot(past, past), 1.0, len); }
  vec2 off = offset - along * at;
  return vec3(dot(off, off), at, len);
}

void main() {
  vec2 page = uView.xy + vec2(gl_FragCoord.x, uHeight - gl_FragCoord.y) * uPx;
  if (vRadii.w > 0.5) {
    // The ink style's wobble: the SVG filter shifts pixels by 2px of 0.04 noise.
    page += 2.0 * vec2(grain(page * 0.04), grain(page * 0.04 + 57.0));
  }
  int index = vPlace.x + vPlace.y;
  uvec4 a = pointAt(index);
  uvec4 b = pointAt(index + 1);
  vec3 own = segmentAt(a, b, page);
  float radius = mix(vRadii.x, vRadii.y, own.y);
  float edge = radius - sqrt(own.x);
  if ((edge + vRadii.z) / uPx + 0.5 <= 0.0) discard;

  float gap = 0.0;
  for (int i = 1; i <= ${NEARBY_SEGMENTS}; i++) {
    if (vPlace.y + i >= vPlace.z || gap > vNear || progressOf(b) >= vTo) break;
    a = b;
    b = pointAt(index + i + 1);
    vec3 other = segmentAt(a, b, page);
    if (other.x < own.x) discard;
    gap += other.z;
  }
  gap = 0.0;
  a = pointAt(index);
  for (int i = 1; i <= ${NEARBY_SEGMENTS}; i++) {
    if (vPlace.y - i < 0 || gap > vNear) break;
    b = a;
    a = pointAt(index - i);
    vec3 other = segmentAt(a, b, page);
    if (other.x <= own.x) discard;
    gap += other.z;
  }

  float cover = clamp(edge / uPx + 0.5, 0.0, 1.0);
  // A stroke thinner than a pixel covers only part of it.
  float ink = cover * min(1.0, 2.0 * radius / uPx) * vInk.a;
  float plate = vRadii.z > 0.0
    ? clamp((edge + vRadii.z) / uPx + 0.5, 0.0, 1.0) * vPlate.a * (1.0 - ink)
    : 0.0;
  float whole = ink + plate;
  if (whole <= 0.0) discard;
  outColor = vec4(vInk.rgb * ink + vPlate.rgb * plate, whole);
  outFresh = vec4(mix(vFresh.xy, vFresh.zw, own.y) * whole, 0.0, whole);
}`;

/** Floats per ripple instance: see RippleInstance in InkCanvas. */
export const FLOATS_PER_RIPPLE = 12;

// Rings are ink too, so they fade and are cached like the trails.
export const RIPPLE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 aPlace; // x, y, outer radius, core radius
layout(location = 1) in vec4 aColor; // color, strength
layout(location = 2) in vec4 aTime;  // ms since the click, px per ms, when it was made, _
uniform vec4 uView;
uniform float uPx;
uniform float uStroke;
flat out vec4 vPlace;
flat out vec4 vColor;
flat out vec4 vTime;
flat out vec2 vFresh;
out vec2 vOffset;
${FADE_COMMON}
void main() {
  vec2 side = vec2((gl_VertexID & 1) * 2 - 1, (gl_VertexID >> 1) * 2 - 1);
  vPlace = aPlace; vColor = aColor; vTime = aTime;
  vFresh = freshness(aColor.a, aTime.z);
  vOffset = side * (aPlace.z + uStroke + uPx);
  vec2 ndc = (aPlace.xy + vOffset - uView.xy) / uView.zw * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}`;

export const RIPPLE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform float uPx;
uniform float uStroke;
uniform int uRings;
uniform float uRingDelay;
flat in vec4 vPlace;
flat in vec4 vColor;
flat in vec4 vTime;
flat in vec2 vFresh;
in vec2 vOffset;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outFresh;
void main() {
  float d = length(vOffset);
  if (d > vPlace.z + uStroke + uPx) discard;
  float clear = 1.0;
  for (int i = 0; i < 24; i++) {
    if (i >= uRings) break;
    float since = vTime.x - float(i) * uRingDelay;
    if (since < 0.0) break;
    float target = uRings == 1
      ? vPlace.z
      : mix(vPlace.w, vPlace.z, float(i) / float(uRings - 1));
    float opened = clamp(since / max(1.0, target / vTime.y), 0.0, 1.0);
    float r = target * (1.0 - pow(1.0 - opened, 3.0));
    float cover = clamp((uStroke * 0.5 - abs(d - r)) / uPx + 0.5, 0.0, 1.0);
    clear *= 1.0 - cover;
  }
  if (clear >= 1.0) discard;
  outColor = vec4(vColor.rgb, 1.0) * (1.0 - clear);
  outFresh = vec4(vFresh, 0.0, 1.0) * (1.0 - clear);
}`;

export const COPY_VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uView;
uniform vec4 uRect;     // page area to fill
uniform vec4 uCovers;   // page area the texture covers
out vec2 vUv;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 page = uRect.xy + corner * uRect.zw;
  vec2 ndc = (page - uView.xy) / uView.zw * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  vec2 uv = (page - uCovers.xy) / uCovers.zw;
  vUv = vec2(uv.x, 1.0 - uv.y);
}`;

// Copies a tile's ink, bringing how fresh it is to another base time.
export const COPY_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uColor;
uniform sampler2D uFresh;
uniform vec2 uAging;
in vec2 vUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outFresh;
void main() {
  outColor = texture(uColor, vUv);
  outFresh = vec4(texture(uFresh, vUv).xy * uAging, 0.0, outColor.a);
}`;

export const WHOLE_VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(float(gl_VertexID & 1) * 4.0 - 1.0, float(gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0);
}`;

/** One texture as it is, only where another has nothing yet. */
export const BENEATH_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSource;
uniform sampler2D uAbove;
uniform int uHasAbove;
out vec4 outColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  float above = uHasAbove == 1 ? texelFetch(uAbove, at, 0).a : 0.0;
  outColor = texelFetch(uSource, at, 0) * (1.0 - above);
}`;

/** Shows ink as faded as it is by now. See fadeAt. */
export const SHOW_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uColor;
uniform sampler2D uFresh;
uniform float uOpacity;
uniform float uMinimum;
uniform float uLinger;
uniform bool uShowStages;
uniform vec3 uStageColors[3]; // fading, lingering, faintest
out vec4 outColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 color = texelFetch(uColor, at, 0);
  if (color.a <= 0.0) discard;
  vec2 fresh = texelFetch(uFresh, at, 0).xy / color.a;
  float left = mix(fresh.x, fresh.y, uLinger);
  if (uShowStages) {
    // The same choice as stageAt.
    float quick = (1.0 - uMinimum) * (1.0 - uLinger) * fresh.x;
    float slow = (1.0 - uMinimum) * uLinger * fresh.y;
    int stage = quick + slow < ${ALL_GONE} ? 2
      : quick < ${QUICK_GONE} && slow > quick ? 1 : 0;
    // Still paler with age, so trails stand apart, but never hard to see.
    outColor = vec4(uStageColors[stage], 1.0) * color.a * mix(0.4, 1.0, left);
    return;
  }
  outColor = color * min(1.0, uOpacity * (uMinimum + (1.0 - uMinimum) * left));
}`;

// Cursor icons: one point-sized sprite per moving trail, from an atlas.
export const SPRITE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 aPlace; // x, y, size, opacity
layout(location = 1) in vec4 aCell;  // atlas x, y, w, h (0..1)
uniform vec4 uView;
out vec2 vUv;
flat out float vOpacity;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 page = aPlace.xy + corner * aPlace.z;
  vec2 ndc = (page - uView.xy) / uView.zw * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  vUv = aCell.xy + corner * aCell.zw;
  vOpacity = aPlace.w;
}`;

export const SPRITE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uTexture;
in vec2 vUv;
flat in float vOpacity;
out vec4 outColor;
void main() { outColor = texture(uTexture, vUv) * vOpacity; }`;
