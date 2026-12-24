// ABOUTME: WebGL2 shader sources for the ink renderer: strokes, click ripples and tile compositing.
// ABOUTME: Strokes and ripples are distance fields, so edges stay smooth at any zoom without multisampling.

/** Texels per slot in the slot table, and slots per table row. */
export const TEXELS_PER_SLOT = 8;
export const TABLE_WIDTH = 2048;
export const SLOTS_PER_ROW = TABLE_WIDTH / TEXELS_PER_SLOT;
export const POINTS_WIDTH = 4096;

/** Each segment is a quad (6 vertices) drawn once per phase. */
export const VERTICES_PER_QUAD = 6;
export const PHASES = 3;

// A see-through trail must not darken where it crosses itself, and overlapping
// segments of one trail are exactly that. Every trail sits at its own depth, so
// each pixel takes ink from a trail once. For that to keep a soft edge, the
// solid pixels of the whole trail have to land before any of its edge pixels:
//   phase 0: solid ink   phase 1: the antialiased rim   phase 2: the pale plate
// All phases of one trail come before the next trail, so trails stack in order.
export const STROKE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uPoints;
uniform highp sampler2D uTable;
uniform vec4 uView;
uniform float uPx;      // page units per device pixel
uniform int uLayer;     // 0: resting stroke, 1: the stroke being drawn over it
flat out vec4 vSegment;
flat out vec4 vRadii;   // start radius, end radius, plate growth, textured
flat out vec4 vInk;     // color, opacity
flat out vec4 vPlate;   // color, opacity
flat out vec4 vJoins;   // directions of the segments before and after, 0: none
flat out int vPhase;
out vec2 vPage;

uvec4 pointAt(int i) { return texelFetch(uPoints, ivec2(i % ${POINTS_WIDTH}, i / ${POINTS_WIDTH}), 0); }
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
  int quad = gl_VertexID / ${VERTICES_PER_QUAD};
  int corner = gl_VertexID - quad * ${VERTICES_PER_QUAD};
  int slot = int(pointAt(quad / ${PHASES}).w);
  vec4 place = slotTexel(slot, 0);      // first point, point count, textured, _
  int first = int(place.x);
  int count = int(place.y);
  int local = quad - first * ${PHASES};
  int phase = local / count;
  int segment = local - phase * count;
  vec4 stroke = slotTexel(slot, 3 + uLayer); // from, to, opacity, width scale
  vec4 extra = slotTexel(slot, 5);      // end taper x2, order x2
  float endTaper = uLayer == 0 ? extra.x : extra.y;
  float order = uLayer == 0 ? extra.z : extra.w;

  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vSegment = vec4(0.0); vRadii = vec4(0.0); vInk = vec4(0.0); vPlate = vec4(0.0); vJoins = vec4(0.0);
  vPhase = phase; vPage = vec2(0.0);
  if (segment >= count - 1 || stroke.z <= 0.0) return;

  uvec4 a = pointAt(first + segment);
  uvec4 b = pointAt(first + segment + 1);
  float ta = float(a.z & 0xffffu) / 65535.0;
  float tb = float(b.z & 0xffffu) / 65535.0;
  if (ta >= stroke.y || tb <= stroke.x) return;
  float span = max(tb - ta, 1e-6);
  float ua = clamp((stroke.x - ta) / span, 0.0, 1.0);
  float ub = clamp((stroke.y - ta) / span, 0.0, 1.0);

  vec4 ink = slotTexel(slot, 1);        // color, radius
  vec4 plate = slotTexel(slot, 2);      // color, growth (0: no plate)
  vec2 alphas = slotTexel(slot, 6).xy;  // ink's own alpha, plate opacity
  vec2 pa = uintBitsToFloat(a.xy);
  vec2 pb = uintBitsToFloat(b.xy);
  float ra = float((a.z >> 16) & 0xffu) / 255.0 * mix(1.0, float(a.z >> 24) / 255.0, endTaper);
  float rb = float((b.z >> 16) & 0xffu) / 255.0 * mix(1.0, float(b.z >> 24) / 255.0, endTaper);
  vec2 from = mix(pa, pb, ua);
  vec2 to = mix(pa, pb, ub);
  float radius = ink.w * stroke.w;
  vRadii = vec4(mix(ra, rb, ua) * radius, mix(ra, rb, ub) * radius, plate.w, place.z);
  vSegment = vec4(from, to);
  float opacity = stroke.z;
  vInk = vec4(ink.rgb, opacity * alphas.x);
  vPlate = vec4(plate.rgb, opacity * alphas.y);

  // The solid phase only fills pixels the ink covers whole.
  float widest = max(vRadii.x, vRadii.y);
  float reach = phase == 0 ? widest - 0.5 * uPx : widest + plate.w + uPx;
  if (reach <= 0.0) return;
  float wobble = place.z * 1.5;
  reach += wobble;
  vec2 along = to - from;
  float len = length(along);
  along = len > 1e-6 ? along / len : vec2(1.0, 0.0);
  vec2 across = vec2(-along.y, along.x);
  bool end = corner == 1 || corner == 2 || corner == 4;
  bool far = corner == 2 || corner == 4 || corner == 5;
  // Only the stroke's own ends need room for a round cap. Where it carries on
  // into the next segment, the quads just have to meet around the bend.
  if (len > 1e-6) {
    if (stroke.x < ta) vJoins.xy = joining(pa, first, segment - 1, count, -1.0, along);
    if (stroke.y > tb) vJoins.zw = joining(pb, first, segment + 2, count, 1.0, along);
  }
  vec2 join = end ? vJoins.zw : vJoins.xy;
  float past = join == vec2(0.0)
    ? reach
    : min(reach, reach * abs(dot(join, across)) + uPx + wobble);
  vPage = (end ? to + along * past : from - along * past) + across * (far ? reach : -reach);
  vec2 ndc = (vPage - uView.xy) / uView.zw * 2.0 - 1.0;
  // Higher order is nearer. The step is well above the depth buffer's own.
  gl_Position = vec4(ndc.x, -ndc.y, 1.0 - (order + 1.0) * ${2 ** -21}, 1.0);
}`;

export const STROKE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform float uPx;
flat in vec4 vSegment;
flat in vec4 vRadii;
flat in vec4 vInk;
flat in vec4 vPlate;
flat in vec4 vJoins;
flat in int vPhase;
in vec2 vPage;
out vec4 outColor;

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

void main() {
  vec2 page = vPage;
  if (vRadii.w > 0.5) {
    // The ink style's wobble: the SVG filter shifts pixels by 2px of 0.04 noise.
    page += 2.0 * vec2(grain(page * 0.04), grain(page * 0.04 + 57.0));
  }
  vec2 along = vSegment.zw - vSegment.xy;
  vec2 offset = page - vSegment.xy;
  if (vPhase > 0) {
    // Past a joint the edge belongs to the next segment, which is nearer.
    float slack = 0.02 * uPx;
    vec2 beyond = page - vSegment.zw;
    if (dot(offset, along) < 0.0 && dot(offset, vJoins.xy) < -slack) discard;
    if (dot(beyond, along) > 0.0 && dot(beyond, vJoins.zw) > slack) discard;
  }
  float h = clamp(dot(offset, along) / max(dot(along, along), 1e-9), 0.0, 1.0);
  float radius = mix(vRadii.x, vRadii.y, h);
  float edge = radius - length(offset - along * h);
  // A stroke thinner than a pixel covers only part of it.
  float ink = clamp(edge / uPx + 0.5, 0.0, 1.0) * min(1.0, 2.0 * radius / uPx);
  float solid = clamp(edge / uPx + 0.5, 0.0, 1.0);
  // Later phases leave alone what earlier ones drew because of its depth, so
  // they only turn away pixels that are too far out, never ones too far in: the
  // two could round differently and leave a pixel to neither.
  if (vPhase == 0 && solid < 1.0) discard;
  if (vPhase == 1 && solid <= 0.0) discard;
  float inkA = ink * vInk.a;
  float plateA = vRadii.z > 0.0
    ? clamp((edge + vRadii.z) / uPx + 0.5, 0.0, 1.0) * vPlate.a * (1.0 - inkA)
    : 0.0;
  if (inkA + plateA <= 0.0) discard;
  outColor = vec4(vInk.rgb * inkA + vPlate.rgb * plateA, inkA + plateA);
}`;

/** Floats per ripple instance: see RippleInstance in InkCanvas. */
export const FLOATS_PER_RIPPLE = 12;

// Ripples are written as how much light they let through (white: untouched),
// so rings multiply over each other and can be cached like the trails.
export const RIPPLE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 aPlace; // x, y, outer radius, core radius
layout(location = 1) in vec4 aColor; // color, opacity
layout(location = 2) in vec4 aTime;  // ms since the click, px per ms, fades as it opens, _
uniform vec4 uView;
uniform float uPx;
uniform float uStroke;
flat out vec4 vPlace;
flat out vec4 vColor;
flat out vec4 vTime;
out vec2 vOffset;
void main() {
  vec2 side = vec2((gl_VertexID & 1) * 2 - 1, (gl_VertexID >> 1) * 2 - 1);
  vPlace = aPlace; vColor = aColor; vTime = aTime;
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
in vec2 vOffset;
out vec4 outColor;
void main() {
  float d = length(vOffset);
  if (d > vPlace.z + uStroke + uPx) discard;
  vec3 light = vec3(1.0);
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
    float alpha = cover * vColor.a * (vTime.z > 0.5 ? 1.0 - opened : 1.0);
    light *= 1.0 - alpha * (1.0 - vColor.rgb);
  }
  if (light == vec3(1.0)) discard;
  outColor = vec4(light, 1.0);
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

export const COPY_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uTexture;
// 1: the texture holds light let through; turn it into see-through ink that
// gives the same result over white paper.
uniform int uFromLight;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec4 texel = texture(uTexture, vUv);
  if (uFromLight == 1) {
    float least = min(texel.r, min(texel.g, texel.b));
    outColor = vec4(texel.rgb - least, 1.0 - least);
  } else {
    outColor = texel;
  }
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
