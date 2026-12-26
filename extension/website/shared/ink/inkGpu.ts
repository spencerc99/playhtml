// ABOUTME: Sets up the WebGL2 programs, buffers and textures the ink renderer draws with.
// ABOUTME: All of it is made again from scratch when the browser loses the GPU context.

import {
  COPY_FRAGMENT,
  COPY_VERTEX,
  FLOATS_PER_RIPPLE,
  POINTS_WIDTH,
  RIPPLE_FRAGMENT,
  RIPPLE_VERTEX,
  SPRITE_FRAGMENT,
  SPRITE_VERTEX,
  STROKE_FRAGMENT,
  STROKE_VERTEX,
  TILE_FRAGMENT,
  WORDS_PER_SEGMENT,
} from "./inkShaders";
import { CursorSprites } from "./cursorSprites";

export interface Surface {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  precise: boolean;
}

export interface Program {
  program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
}

/** Everything that lives on the GPU and has to be made again after a lost context. */
export interface Gpu {
  gl: WebGL2RenderingContext;
  /** Whether tiles can hold 16 bits per channel. */
  canBePrecise: boolean;
  stroke: Program;
  ripple: Program;
  copy: Program;
  tile: Program;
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
  /** Stands in where a tile keeps no depth. */
  noDepth: WebGLTexture;
  table: WebGLTexture;
  tableRows: number;
  /** Screen-sized target the moving and rested rings are multiplied in. */
  light: (Surface & { width: number; height: number }) | null;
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

interface SurfaceOptions {
  width: number;
  height: number;
  /** Blend between texels when drawn at another size. */
  smooth: boolean;
  /** 16 bits per channel, for ink too faint for 8. */
  precise?: boolean;
}

export function createSurface(
  { gl }: Pick<Gpu, "gl">,
  { width, height, smooth, precise = false }: SurfaceOptions,
): Surface {
  const texture = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(
    gl.TEXTURE_2D,
    1,
    precise ? gl.RGBA16F : gl.RGBA8,
    width,
    height,
  );
  const filter = smooth ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const framebuffer = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0,
  );
  return { texture, framebuffer, precise };
}

/** Remembers which stroke lies on top at each pixel of a tile. */
export function createDepth(
  { gl }: Pick<Gpu, "gl">,
  width: number,
  height: number,
): WebGLTexture {
  gl.activeTexture(gl.TEXTURE0);
  const depth = dataTexture(gl);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
  return depth;
}

export function deleteSurface({ gl }: Pick<Gpu, "gl">, surface: Surface): void {
  gl.deleteFramebuffer(surface.framebuffer);
  gl.deleteTexture(surface.texture);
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

/** Builds every program, buffer and texture the renderer needs. */
export function createGpu(gl: WebGL2RenderingContext): Gpu {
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
  gl.vertexAttribIPointer(0, WORDS_PER_SEGMENT, gl.UNSIGNED_INT, 0, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  return {
    gl,
    canBePrecise: Boolean(
      gl.getExtension("EXT_color_buffer_half_float") ??
      gl.getExtension("EXT_color_buffer_float"),
    ),
    stroke: compile(gl, STROKE_VERTEX, STROKE_FRAGMENT),
    ripple: compile(gl, RIPPLE_VERTEX, RIPPLE_FRAGMENT),
    copy: compile(gl, COPY_VERTEX, COPY_FRAGMENT),
    tile: compile(gl, COPY_VERTEX, TILE_FRAGMENT),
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
    noDepth: createDepth({ gl }, 1, 1),
    table: dataTexture(gl),
    tableRows: 0,
    light: null,
  };
}
