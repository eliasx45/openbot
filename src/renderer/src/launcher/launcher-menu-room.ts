// Fork (docs/fork/FEATURES.md, "The launcher reads on any background", fork #194): a picker, the ⌘Return actions
// or the Ask bot menu opens only once the launcher window has grown to hold it. Opening at once placed the menu in
// the short window, where it flipped up over the tabs and was cut by the window's top edge (then jumped down when
// the window grew). The window shrinks back after the closed menu's exit has played.

export interface LauncherMenuRoomOptions {
  /** Asks the main process for the window height with (true) or without (false) the room; resolves with it. */
  grow: (room: boolean) => Promise<number>;
  /** Resolves once the page's viewport has that height (or the screen's limit, or a short timeout). */
  settle: (height: number) => Promise<void>;
  /** The menus may show (the window holds them), or must not. */
  ready: (ready: boolean) => void;
  releaseMs: number;
}

export class LauncherMenuRoom {
  readonly #options: LauncherMenuRoomOptions;
  #room = false;
  #ask = 0;
  #release: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LauncherMenuRoomOptions) {
    this.#options = options;
  }

  /** The window holds a menu now. */
  get ready(): boolean {
    return this.#room;
  }

  /** A menu wants to be open (true), or none does (false). */
  want(wanted: boolean): void {
    this.#cancelRelease();
    const ask = ++this.#ask;
    if (wanted) {
      if (this.#room) return;
      void this.#options
        .grow(true)
        .then((height) => this.#options.settle(height))
        .then(() => {
          if (ask !== this.#ask) return;
          this.#room = true;
          this.#options.ready(true);
        });
      return;
    }
    if (this.#room) {
      this.#room = false;
      this.#options.ready(false);
    }
    this.#release = setTimeout(() => {
      this.#release = null;
      if (ask === this.#ask) void this.#options.grow(false);
    }, this.#options.releaseMs);
  }

  dispose(): void {
    this.#ask += 1;
    this.#cancelRelease();
  }

  #cancelRelease(): void {
    if (this.#release === null) return;
    clearTimeout(this.#release);
    this.#release = null;
  }
}
