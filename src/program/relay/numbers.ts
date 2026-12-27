// The numbers of references, over all tabs and over the programs of one browser. Each program begins above what the ones
// before it may have given, so that a reference an agent has from then never means another element.

/** They are reserved in steps, so that the disk is written to now and then, not at every look. */
const STEP = 1000;

export class Numbers {
  from = 0;
  reserved = 0;
  onReserved: () => void = () => {};

  goOnFrom(reserved: number): void {
    this.from = reserved;
    this.reserved = Math.max(this.reserved, reserved);
  }

  given(number: number): void {
    if (number <= this.reserved) return;
    this.reserved = Math.ceil(number / STEP) * STEP;
    this.onReserved();
  }
}
