// ABOUTME: First-fit allocator for contiguous ranges, used to place trails in one GPU texture.
// ABOUTME: Freed neighbors merge, so trails that grow and move don't leave the space in pieces.

interface Range {
  start: number;
  size: number;
}

export class RangeAllocator {
  private free: Range[] = [];
  private end = 0;

  /** One past the highest index ever handed out since the last reset. */
  get extent(): number {
    return this.end;
  }

  /** Whether this many fit in space given back, without growing the extent. */
  hasGap(size: number): boolean {
    return this.free.some((range) => range.size >= size);
  }

  allocate(size: number): number {
    for (let i = 0; i < this.free.length; i++) {
      const range = this.free[i];
      if (range.size < size) continue;
      const { start } = range;
      range.start += size;
      range.size -= size;
      if (range.size === 0) this.free.splice(i, 1);
      return start;
    }
    const start = this.end;
    this.end += size;
    return start;
  }

  release(start: number, size: number): void {
    if (size <= 0) return;
    let index = 0;
    while (index < this.free.length && this.free[index].start < start) index++;
    this.free.splice(index, 0, { start, size });
    this.mergeWithNext(index);
    if (index > 0) this.mergeWithNext(index - 1);
    const last = this.free[this.free.length - 1];
    if (last && last.start + last.size === this.end) {
      this.end = last.start;
      this.free.pop();
    }
  }

  reset(): void {
    this.free = [];
    this.end = 0;
  }

  private mergeWithNext(index: number): void {
    const range = this.free[index];
    const next = this.free[index + 1];
    if (!range || !next || range.start + range.size !== next.start) return;
    range.size += next.size;
    this.free.splice(index + 1, 1);
  }
}
