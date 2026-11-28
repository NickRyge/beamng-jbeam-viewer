import * as vscode from 'vscode';
import { visibleVehicles, type VehicleEntry } from './VehicleCatalog';

type Node =
  | { kind: 'hidden'; count: number }
  | { kind: 'vehicle'; v: VehicleEntry; fromWorkspace: boolean }
  | { kind: 'config'; v: VehicleEntry; vpath?: string };

/**
 * Sidebar tree: vehicles -> parts configs. Vehicles touched by the workspace mod
 * are listed first. Clicking a config opens the viewer.
 */
export class VehiclesTree implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly load: () => Promise<{ catalog: VehicleEntry[]; workspaceLabels: Set<string>; types: string[] }>) {}

  refresh(): void {
    this.changed.fire();
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (!node) {
      const { catalog, workspaceLabels, types } = await this.load();
      const { visible, hidden } = visibleVehicles(catalog, types, workspaceLabels);
      const nodes: Node[] = visible.map((v) => ({
        kind: 'vehicle' as const,
        v,
        fromWorkspace: v.sources.some((s) => workspaceLabels.has(s)),
      }));
      nodes.sort((a, b) => Number((b as { fromWorkspace: boolean }).fromWorkspace) - Number((a as { fromWorkspace: boolean }).fromWorkspace));
      if (hidden) nodes.push({ kind: 'hidden', count: hidden });
      return nodes;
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
    if (node.kind === 'hidden') {
      const item = new vscode.TreeItem(`… ${node.count} other vehicles hidden (props, trailers, …)`, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon('filter');
      item.tooltip = 'Listed types come from the setting beamngViewer.vehicleTypes. Click to change it.';
      item.command = { command: 'workbench.action.openSettings', title: 'Change listed vehicle types', arguments: ['beamngViewer.vehicleTypes'] };
      return item;
    }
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
