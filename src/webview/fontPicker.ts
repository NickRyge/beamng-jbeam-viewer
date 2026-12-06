// The font picker of a text layer's style (like Photoshop's): every font family of this computer, each name
// shown in its own font, recently used ones on top, a search field. Hovering or arrowing through the list tries a
// family on the text (onTry); Enter or a click keeps it (onPick); Esc or a click outside goes back (onCancel).
import type { SkinFonts } from './skinText';

const RECENT_KEY = 'beamngViewer.recentFonts';
const RECENT_MAX = 6;

function recentFamilies(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Remember a family as recently used (top of the picker next time). */
export function rememberFamily(family: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([family, ...recentFamilies().filter((f) => f !== family)].slice(0, RECENT_MAX)));
  } catch {
    // no storage: no recent list
  }
}

export interface FontPickerCalls {
  onTry: (family: string | undefined) => void;
  onPick: (family: string) => void;
  onCancel: () => void;
}

export class FontPicker {
  private box: HTMLElement | undefined;
  private calls: FontPickerCalls | undefined;
  private items: Array<{ family: string; el: HTMLElement }> = [];
  private index = -1;
  private readonly outside = (e: PointerEvent) => {
    if (this.box && !this.box.contains(e.target as Node)) this.close(false);
  };

  get isOpen(): boolean {
    return !!this.box;
  }

  /** Open under `anchor` with `current` marked. */
  open(anchor: HTMLElement, fonts: SkinFonts, current: string, calls: FontPickerCalls): void {
    this.close(false);
    this.calls = calls;
    const box = document.createElement('div');
    box.className = 'fontPicker';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Fonts');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Search fonts…';
    search.setAttribute('aria-label', 'Search fonts');
    const list = document.createElement('div');
    list.className = 'fpList';
    const foot = document.createElement('div');
    foot.className = 'fpFoot';
    const count = document.createElement('span');
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.textContent = 'Refresh';
    refresh.title = 'Look for fonts again (after installing one)';
    refresh.addEventListener('click', () => fonts.refresh());
    foot.append(count, refresh);
    box.append(search, list, foot);
    const families = fonts.families().map((f) => f.family);
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const recent = q ? [] : recentFamilies().filter((f) => families.includes(f));
      const all = families.filter((f) => f.toLowerCase().includes(q));
      list.replaceChildren();
      this.items = [];
      const head = (t: string) => {
        const h = document.createElement('div');
        h.className = 'fpHead';
        h.textContent = t;
        list.append(h);
      };
      const row = (family: string) => {
        const el = document.createElement('div');
        el.className = `fpRow${family === current ? ' cur' : ''}`;
        el.setAttribute('role', 'option');
        const name = document.createElement('span');
        name.textContent = family;
        // the name in its own font (the system draws it; the text itself gets the exact face)
        name.style.fontFamily = `"${family.replace(/"/g, '')}", var(--vscode-font-family, sans-serif)`;
        const n = fonts.faces.filter((x) => x.family === family).length;
        const small = document.createElement('small');
        small.textContent = n > 1 ? `${n} styles` : '';
        el.append(name, small);
        el.addEventListener('mouseenter', () => this.mark(this.items.findIndex((x) => x.el === el), true));
        el.addEventListener('click', () => this.close(true, family));
        list.append(el);
        this.items.push({ family, el });
      };
      if (recent.length) {
        head('Recently used');
        recent.forEach(row);
        head('All fonts');
      }
      all.forEach(row);
      count.textContent = fonts.listed ? `${all.length} of ${families.length} families on this computer` : 'Looking for fonts…';
      this.index = -1;
      const cur = this.items.findIndex((x) => x.family === current);
      if (cur >= 0) this.items[cur]!.el.scrollIntoView({ block: 'center' });
    };
    search.addEventListener('input', () => {
      draw();
      this.calls?.onTry(undefined);
    });
    search.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.mark(Math.max(0, Math.min(this.items.length - 1, this.index + (e.key === 'ArrowDown' ? 1 : -1))), true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const f = this.items[this.index]?.family ?? this.items[0]?.family;
        if (f) this.close(true, f);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close(false);
      }
    });
    list.addEventListener('mouseleave', () => {
      this.index = -1;
      for (const it of this.items) it.el.classList.remove('on');
      this.calls?.onTry(undefined);
    });
    document.body.append(box);
    const r = anchor.getBoundingClientRect();
    const height = Math.min(420, window.innerHeight - 20);
    box.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 320))}px`;
    box.style.top = `${Math.max(4, Math.min(r.bottom + 2, window.innerHeight - height - 4))}px`;
    box.style.height = `${height}px`;
    this.box = box;
    draw();
    search.focus();
    setTimeout(() => document.addEventListener('pointerdown', this.outside, true), 0);
  }

  private mark(i: number, tryIt: boolean): void {
    if (i < 0) return;
    this.items[this.index]?.el.classList.remove('on');
    this.index = i;
    const it = this.items[i];
    if (!it) return;
    it.el.classList.add('on');
    it.el.scrollIntoView({ block: 'nearest' });
    if (tryIt) this.calls?.onTry(it.family);
  }

  /** Close: keep `family` (picked) or go back. */
  close(keep: boolean, family?: string): void {
    if (!this.box) return;
    document.removeEventListener('pointerdown', this.outside, true);
    this.box.remove();
    this.box = undefined;
    const calls = this.calls;
    this.calls = undefined;
    if (keep && family) {
      rememberFamily(family);
      calls?.onPick(family);
    } else calls?.onCancel();
  }
}
