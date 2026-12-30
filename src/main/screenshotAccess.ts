/**
 * Whether the panel can be seen in screenshots and screen sharing. Hidden by default; the user can allow it for a few
 * minutes, but never while Claude controls the screen. No Electron import, so it can be unit tested.
 */
export const ALLOW_MS = 5 * 60_000;

export class ScreenshotAccess {
  private timer: NodeJS.Timeout | null = null;
  private controlling = 0;

  /** `apply` gets the time (ms) until which the panel is visible, or null when it is hidden. */
  constructor(private apply: (until: number | null) => void) {}

  get allowed(): boolean {
    return this.timer !== null;
  }

  allow(): void {
    if (this.controlling) throw new Error("Claude is using your screen. Try again when it's finished.");
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), ALLOW_MS);
    this.apply(Date.now() + ALLOW_MS);
  }

  hide(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.apply(null);
  }

  /** Hide the panel while Claude controls the screen. */
  async whileControlling<T>(task: () => Promise<T>): Promise<T> {
    this.controlling++;
    this.hide();
    try {
      return await task();
    } finally {
      this.controlling--;
    }
  }
}
