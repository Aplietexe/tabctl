// How browsers talk to programs they start: four bytes with the length, then that many bytes of text.

export function frame(text: string): Buffer {
  const body = Buffer.from(text);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

const HEAD = 4;

export class Frames {
  #pieces: Buffer[] = [];
  #have = 0;
  /** Until the head is there, only the head. Pieces are joined once enough has come: a big picture comes in hundreds. */
  #need = HEAD;

  push(piece: Buffer): string[] {
    this.#pieces.push(piece);
    this.#have += piece.length;
    const texts: string[] = [];
    while (this.#have >= this.#need) {
      const all = Buffer.concat(this.#pieces);
      this.#need = HEAD + all.readUInt32LE(0);
      const whole = all.length >= this.#need;
      if (whole) texts.push(all.toString('utf8', HEAD, this.#need));
      const rest = whole ? all.subarray(this.#need) : all;
      this.#pieces = [rest];
      this.#have = rest.length;
      if (whole) this.#need = HEAD;
    }
    return texts;
  }
}
