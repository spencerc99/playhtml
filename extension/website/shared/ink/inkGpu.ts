// ABOUTME: Sets up the WebGL2 programs, buffers and textures the ink renderer draws with.
// ABOUTME: All of it is made again from scratch when the browser loses the GPU context.

import {
  BENEATH_FRAGMENT,
  COPY_FRAGMENT,
  COPY_VERTEX,
  FLOATS_PER_RIPPLE,
  POINTS_WIDTH,
  RIPPLE_FRAGMENT,
  RIPPLE_VERTEX,
  SHOW_FRAGMENT,
  SPRITE_FRAGMENT,
  SPRITE_VERTEX,
  STROKE_FRAGMENT,
  STROKE_VERTEX,
  WHOLE_VERTEX,
  WORDS_PER_SEGMENT,
} from "./inkShaders";
import { CursorSprites } from "./cursorSprites";

/** A texture that can be drawn into. */
export interface Surface {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

/** Somewhere to put ink: its color, and how fresh it is. See inkShaders. */
export interface InkSurface {
  width: number;
  height: number;
  color: Surface;
  fresh: Surface;
  /** Draws into both. */
  framebuffer: WebGLFramebuffer;
}

export interface Program {
  program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
}

/** Everything that lives on the GPU and has to be made again after a lost context. */
export interface Gpu {
  gl: WebGL2RenderingContext;
  stroke: Program;
  ripple: Program;
  copy: Program;
  beneath: Program;
  show: Program;
  sprite: Program;
  emptyVao: WebGLVertexArrayObject;
  segmentVao: WebGLVertexArrayObject;
  segmentBuffer: WebGLBuffer;
  rippleVao: WebGLVertexArrayObject;
  rippleBuffer: WebGLBuffer;
  spriteVao: WebGLVertexArrayObject;
  spriteBuffer: WebGLBuffer;
  spriteTexture: WebGLTexture;
  points: WebGLTexture;
  pointRows: number;
  table: WebGLTexture;
  tableRows: number;
  /** The ink on screen now, before it is shown as faded as it is. */
  screen: InkSurface | null;
  /** Tile-sized scratch space, for ink that goes under a tile's. */
  scratch: InkSurface | null;
}

function compile(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
): Program {
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (
      !gl.getShaderParameter(shader, gl.COMPILE_STATUS) &&
      !gl.isContextLost()
    ) {
      throw new Error(`Ink shader: ${gl.getShaderInfoLog(shader)}`);
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Ink shader: ${gl.getProgramInfoLog(program)}`);
  }
  const locations = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
    uniform(name) {
      let location = locations.get(name);
      if (location === undefined) {
        location = gl.getUniformLocation(program, name);
        locations.set(name, location);
      }
      return location;
    },
  };
}

type Drawing = Pick<Gpu, "gl">;

/** `smooth` blends between texels when drawn at another size. */
export function createSurface(
  { gl }: Drawing,
  width: number,
  height: number,
  { format = gl.RGBA8 as number, smooth = false } = {},
): Surface {
  gl.activeTexture(gl.TEXTURE0);
  const texture = dataTexture(gl);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
  if (smooth) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  return { texture, framebuffer: framebufferFor(gl, [texture]) };
}

function framebufferFor(
  gl: WebGL2RenderingContext,
  textures: readonly WebGLTexture[],
): WebGLFramebuffer {
  const framebuffer = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  const places = textures.map((texture, i) => {
    const place = gl.COLOR_ATTACHMENT0 + i;
    gl.framebufferTexture2D(gl.FRAMEBUFFER, place, gl.TEXTURE_2D, texture, 0);
    return place;
  });
  gl.drawBuffers(places);
  return framebuffer;
}

export function createInkSurface(
  gpu: Drawing,
  width: number,
  height: number,
): InkSurface {
  const { gl } = gpu;
  const color = createSurface(gpu, width, height, { smooth: true });
  const fresh = createSurface(gpu, width, height, {
    format: gl.RG16F,
    smooth: true,
  });
  return {
    width,
    height,
    color,
    fresh,
    framebuffer: framebufferFor(gl, [color.texture, fresh.texture]),
  };
}

/** Bytes a pixel of an InkSurface takes. */
export const INK_PIXEL_BYTES = 8;

export function deleteSurface({ gl }: Drawing, surface: Surface): void {
  gl.deleteFramebuffer(surface.framebuffer);
  gl.deleteTexture(surface.texture);
}

export function deleteInkSurface(gpu: Drawing, surface: InkSurface): void {
  gpu.gl.deleteFramebuffer(surface.framebuffer);
  deleteSurface(gpu, surface.color);
  deleteSurface(gpu, surface.fresh);
}

function dataTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

/** Moves the points to a taller texture. They are copied on the GPU: sending
 * tens of megabytes again would stall the page. */
export function growPoints(gpu: Gpu, rows: number): void {
  const { gl } = gpu;
  const points = dataTexture(gl);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, POINTS_WIDTH, rows);
  if (gpu.pointRows > 0) {
    const source = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
    gl.framebufferTexture2D(
      gl.READ_FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      gpu.points,
      0,
    );
    gl.copyTexSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      0,
      0,
      POINTS_WIDTH,
      gpu.pointRows,
    );
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.deleteFramebuffer(source);
  }
  gl.deleteTexture(gpu.points);
  gpu.points = points;
  gpu.pointRows = rows;
}

/** Whether textures can hold how old ink is. */
export const canKeepAge = (gl: WebGL2RenderingContext): boolean =>
  Boolean(
    gl.getExtension("EXT_color_buffer_half_float") ??
    gl.getExtension("EXT_color_buffer_float"),
  );

/** Builds every program, buffer and texture the renderer needs. */
export function createGpu(gl: WebGL2RenderingContext): Gpu {
  if (!canKeepAge(gl)) throw new Error("no half float textures to draw into");
  const instanced = (attributes: number) => {
    const vao = gl.createVertexArray()!;
    const buffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let i = 0; i < attributes; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, attributes * 16, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    return { vao, buffer };
  };
  const ripples = instanced(FLOATS_PER_RIPPLE / 4);
  const spriteArrays = instanced(2);
  const spriteTexture = dataTexture(gl);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texStorage2D(
    gl.TEXTURE_2D,
    1,
    gl.RGBA8,
    CursorSprites.atlasPx,
    CursorSprites.atlasPx,
  );
  const segmentVao = gl.createVertexArray()!;
  const segmentBuffer = gl.createBuffer()!;
  gl.bindVertexArray(segmentVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, segmentBuffer);
  gl.enableVertexAttribArray(0);
  const stride = WORDS_PER_SEGMENT * 4;
  gl.vertexAttribIPointer(0, 3, gl.UNSIGNED_INT, stride, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 12);
  gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(null);
  return {
    gl,
    stroke: compile(gl, STROKE_VERTEX, STROKE_FRAGMENT),
    ripple: compile(gl, RIPPLE_VERTEX, RIPPLE_FRAGMENT),
    copy: compile(gl, COPY_VERTEX, COPY_FRAGMENT),
    beneath: compile(gl, WHOLE_VERTEX, BENEATH_FRAGMENT),
    show: compile(gl, WHOLE_VERTEX, SHOW_FRAGMENT),
    sprite: compile(gl, SPRITE_VERTEX, SPRITE_FRAGMENT),
    emptyVao: gl.createVertexArray()!,
    segmentVao,
    segmentBuffer,
    rippleVao: ripples.vao,
    rippleBuffer: ripples.buffer,
    spriteVao: spriteArrays.vao,
    spriteBuffer: spriteArrays.buffer,
    spriteTexture,
    points: dataTexture(gl),
    pointRows: 0,
    table: dataTexture(gl),
    tableRows: 0,
    screen: null,
    scratch: null,
  };
}
