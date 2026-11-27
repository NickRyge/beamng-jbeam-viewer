import * as vscode from 'vscode';
import type { NamespaceIndex } from '../jbeam/index/PartIndex';
import { LooseDirSource } from '../vfs/LooseDirSource';

/**
 * Shows index diagnostics for files on disk (workspace and loose mods) in the Problems panel.
 * Files inside zips can't be opened, so they only go to the output channel.
 */
export class IndexProblems implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('beamng-jbeam');
  /** namespace -> (abs path -> diagnostics) */
  private readonly byNamespace = new Map<string, Map<string, vscode.Diagnostic[]>>();

  update(ns: NamespaceIndex): void {
    const files = new Map<string, vscode.Diagnostic[]>();
    for (const d of ns.diagnostics) {
      if (!(d.source instanceof LooseDirSource)) continue;
      const abs = d.source.absPath(d.vpath);
      if (!abs) continue;
      const pos = new vscode.Position(d.line, d.col);
      const diag = new vscode.Diagnostic(
        new vscode.Range(pos, pos.translate(0, 1)),
        d.message,
        d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
      );
      diag.source = 'BeamNG Viewer';
      if (d.severity === 'error') diag.message += ' (the game rejects this whole file)';
      files.set(abs, [...(files.get(abs) ?? []), diag]);
    }
    this.byNamespace.set(ns.namespace, files);
    this.publish();
  }

  clear(): void {
    this.byNamespace.clear();
    this.collection.clear();
  }

  private publish(): void {
    const merged = new Map<string, vscode.Diagnostic[]>();
    for (const files of this.byNamespace.values()) {
      for (const [abs, diags] of files) merged.set(abs, [...(merged.get(abs) ?? []), ...diags]);
    }
    this.collection.clear();
    for (const [abs, diags] of merged) this.collection.set(vscode.Uri.file(abs), diags);
  }

  dispose(): void {
    this.collection.dispose();
  }
}
