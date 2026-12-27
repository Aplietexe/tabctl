interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * Which of these points is for the page still the frame that lies at `over`, though the browser gives it to the page. What
 * touches a frame can be the frame for the page. Not where something else is on top. -1 if none.
 */
export function beside(over: Point, points: readonly Point[]): number {
  const at = ({ x, y }: Point): Element | null => {
    let found = document.elementFromPoint(x, y);
    for (let inner; (inner = found?.shadowRoot?.elementFromPoint(x, y)) && inner !== found;) found = inner;
    return found;
  };
  const frame = at(over);
  return points.findIndex((point) => at(point) === frame);
}
