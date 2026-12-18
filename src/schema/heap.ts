/**
 * Binary min-heap of free ids. Allocation takes the lowest free id, so the next id depends only on the set
 * of live ids: server, client and late joiner agree whatever order the frees happened in.
 */
export class IdHeap {
  public a: Int32Array
  public n: number

  constructor () {
    this.a = new Int32Array(16)
    this.n = 0
  }

  public clear (): void {
    this.n = 0
  }

  public push (id: number): void {
    if (this.n === this.a.length) {
      const next = new Int32Array(this.n * 2)
      next.set(this.a)
      this.a = next
    }
    const a = this.a
    let i = this.n++
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p]! <= id) { break }
      a[i] = a[p]!
      i = p
    }
    a[i] = id
  }

  /** removes and returns the lowest id; the heap must not be empty */
  public pop (): number {
    const a = this.a
    const top = a[0]!
    const last = a[--this.n]!
    const n = this.n
    let i = 0
    for (;;) {
      let c = 2 * i + 1
      if (c >= n) { break }
      if (c + 1 < n && a[c + 1]! < a[c]!) { c++ }
      if (a[c]! >= last) { break }
      a[i] = a[c]!
      i = c
    }
    a[i] = last
    return top
  }
}
