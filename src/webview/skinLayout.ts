/**
 * Skin editor layout (usability pass): the car | tool rail | flat skin | layers dock, with two draggable
 * dividers. The car's share of the space between the rail and the dock is kept as a fraction (0.5 = the car
 * and the skin equal), the dock as pixels; both survive window resizes and are remembered per browser
 * profile when storage is available. Double-click a divider for the default.
 */
const RAIL = 40;
const MIN_VIEW = 160;
const MIN_DOCK = 220;
const DEFAULT_DOCK = 300;
const KEY = 'beamngViewer.skinLayout';

export interface SkinLayoutState {
  /** the car's share of (window - rail - dock) */
  carFrac: number;
  dock: number;
}

export class SkinLayout {
  private state: SkinLayoutState = { carFrac: 0.5, dock: DEFAULT_DOCK };

  constructor(
    private readonly root: HTMLElement,
    /** the top bar: it wraps on narrow windows, so the views start below its measured height */
    bar: HTMLElement,
    splitCar: HTMLElement,
    splitDock: HTMLElement,
    /** called after the sizes change (the car's renderer needs a resize) */
    private readonly onChange: () => void,
  ) {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SkinLayoutState> | null;
      if (saved && typeof saved.carFrac === 'number' && typeof saved.dock === 'number') this.state = { carFrac: saved.carFrac, dock: saved.dock };
    } catch {
      // no storage in this webview: the defaults
    }
    this.drag(splitCar, (x, w) => {
      const free = w - RAIL - this.state.dock;
      this.state.carFrac = Math.min(Math.max(x, MIN_VIEW), free - MIN_VIEW) / free;
    });
    this.drag(splitDock, (x, w) => {
      this.state.dock = w - x;
    });
    splitCar.addEventListener('dblclick', () => this.set({ carFrac: 0.5 }));
    splitDock.addEventListener('dblclick', () => this.set({ dock: DEFAULT_DOCK }));
    window.addEventListener('resize', () => this.apply());
    new ResizeObserver(() => {
      if (bar.offsetHeight <= 0) return; // hidden outside Skin mode
      this.root.style.setProperty('--skin-top', `${bar.offsetHeight}px`);
      this.onChange();
    }).observe(bar);
    this.apply();
  }

  get(): SkinLayoutState & { car: number } {
    return { ...this.state, car: this.carPx() };
  }

  set(s: Partial<SkinLayoutState>): void {
    Object.assign(this.state, s);
    this.apply();
    this.save();
  }

  private carPx(): number {
    return Math.round((this.root.clientWidth - RAIL - this.state.dock) * this.state.carFrac);
  }

  /** Clamp to the window, then write the CSS variables the page's layout reads. */
  private apply(): void {
    const w = this.root.clientWidth;
    if (w > 0) {
      this.state.dock = Math.min(Math.max(this.state.dock, MIN_DOCK), Math.max(MIN_DOCK, w - RAIL - 2 * MIN_VIEW));
      const free = w - RAIL - this.state.dock;
      if (free > 2 * MIN_VIEW) this.state.carFrac = Math.min(Math.max(this.state.carFrac, MIN_VIEW / free), 1 - MIN_VIEW / free);
    }
    this.root.style.setProperty('--skin-dock', `${this.state.dock}px`);
    this.root.style.setProperty('--skin-car', `${this.carPx()}px`);
    this.onChange();
  }

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // not remembered; fine
    }
  }

  private drag(el: HTMLElement, move: (x: number, width: number) => void): void {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add('drag');
      const onMove = (ev: PointerEvent) => {
        move(ev.clientX - this.root.getBoundingClientRect().left, this.root.clientWidth);
        this.apply();
      };
      const onUp = () => {
        el.classList.remove('drag');
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        el.removeEventListener('pointercancel', onUp);
        this.save();
      };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
      el.addEventListener('pointercancel', onUp);
    });
  }
}
