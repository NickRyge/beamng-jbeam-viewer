import type { SrcRef } from './util/jtable';

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  src?: SrcRef;
}

/** Collects loader diagnostics (the game would log these with log('E'/'W')). */
export class Diagnostics {
  readonly list: Diagnostic[] = [];
  error(message: string, src?: SrcRef): void {
    this.list.push({ severity: 'error', message, src });
  }
  warn(message: string, src?: SrcRef): void {
    this.list.push({ severity: 'warning', message, src });
  }
  info(message: string, src?: SrcRef): void {
    this.list.push({ severity: 'info', message, src });
  }
}
