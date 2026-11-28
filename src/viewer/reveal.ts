import * as vscode from 'vscode';
import type { SrcRef } from '../protocol/messages';
import { LooseDirSource } from '../vfs/LooseDirSource';
import type { VirtualFS } from '../vfs/VirtualFS';

/** Read-only documents for files inside zips: beamng-vfs:/vehicles/etk800/etk800.jbeam */
export const VFS_SCHEME = 'beamng-vfs';

export class VfsDocumentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly getVfs: () => Promise<VirtualFS>) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const vfs = await this.getVfs();
    return (await vfs.read(uri.path)).toString('utf8');
  }
}

/** Open the file a jbeam row came from and put the cursor on it. */
export async function revealSrc(vfs: VirtualFS, src: SrcRef, preserveFocus = false): Promise<void> {
  const hit = vfs.resolve(src.vpath);
  if (!hit) {
    void vscode.window.showWarningMessage(`BeamNG Viewer: ${src.vpath} not found in any loaded source.`);
    return;
  }
  let uri: vscode.Uri;
  if (hit.source instanceof LooseDirSource && hit.source.absPath(src.vpath)) {
    uri = vscode.Uri.file(hit.source.absPath(src.vpath)!);
  } else {
    uri = vscode.Uri.from({ scheme: VFS_SCHEME, path: src.vpath });
  }
  let doc = await vscode.workspace.openTextDocument(uri);
  if (uri.scheme === VFS_SCHEME && doc.languageId === 'plaintext') {
    doc = await vscode.languages.setTextDocumentLanguage(doc, 'jsonc');
  }
  const pos = new vscode.Position(src.line, src.col);
  // reuse the editor already showing the file, so edit-mode clicks never open a second copy
  const shown = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === doc.uri.toString());
  await vscode.window.showTextDocument(doc, {
    viewColumn: shown?.viewColumn ?? vscode.ViewColumn.Beside,
    preserveFocus,
    selection: new vscode.Range(pos, pos),
  });
}
