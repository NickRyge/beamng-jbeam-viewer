import * as vscode from 'vscode';
import type { VehicleEntry } from './VehicleCatalog';

type Node =
  | { kind: 'vehicle'; v: VehicleEntry; fromWorkspace: boolean }
  | { kind: 'config'; v: VehicleEntry; vpath?: string };

/**
 * Sidebar tree: vehicles -> parts configs. Vehicles touched by the workspace mod
 * are listed first. Clicking a config opens the viewer.
 */
export class VehiclesTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly load: () => Promise<{ catalog: VehicleEntry[]; workspaceLabels: Set<string> }>) {}

  refresh(): void {
    this.changed.fire();
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (!node) {
      const { catalog, workspaceLabels } = await this.load();
      const nodes = catalog.map((v) => ({
        kind: 'vehicle' as const,
        v,
        fromWorkspace: v.sources.some((s) => workspaceLabels.has(s)),
      }));
      return nodes.sort((a, b) => Number(b.fromWorkspace) - Number(a.fromWorkspace));
    }
    if (node.kind === 'vehicle') {
      return [
        { kind: 'config', v: node.v, vpath: undefined },
        ...node.v.configs.map((vpath) => ({ kind: 'config' as const, v: node.v, vpath })),
      ];
    }
    return [];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'vehicle') {
      const item = new vscode.TreeItem(node.v.model, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = `${node.v.configs.length} configs${node.fromWorkspace ? ' · mod' : ''}`;
      item.tooltip = `Sources: ${node.v.sources.join(', ')}`;
      item.iconPath = new vscode.ThemeIcon(node.fromWorkspace ? 'star-full' : 'car');
      return item;
    }
    const label = node.vpath ? node.vpath.slice(node.vpath.lastIndexOf('/') + 1) : '(slot defaults)';
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon(node.vpath ? 'file' : 'symbol-namespace');
    item.tooltip = node.vpath ?? 'Render with every slot at its default part';
    item.command = {
      command: 'beamngViewer.open',
      title: 'Open in BeamNG Viewer',
      arguments: [node.v.model, node.vpath],
    };
    return item;
  }
}
