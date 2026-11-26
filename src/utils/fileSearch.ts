import * as vscode from 'vscode';

const SOURCE_GLOB = '**/*.{html,htm,jsx,tsx,js,astro}';
const EXCLUDE_GLOB = '**/{node_modules,.git,.next,.astro,dist,build,out,coverage,.turbo,.cache}/**';

export async function findSourceFiles(maxResults: number): Promise<vscode.Uri[]> {
  if (!vscode.workspace.workspaceFolders?.length) {
    return [];
  }

  return vscode.workspace.findFiles(SOURCE_GLOB, EXCLUDE_GLOB, maxResults);
}
