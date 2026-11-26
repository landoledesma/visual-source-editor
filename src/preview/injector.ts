import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';

const CSP_META_PATTERN = /<meta\b[^>]*http-equiv\s*=\s*(["'])?content-security-policy\1?[^>]*>/gi;

export class RuntimeInjector {
  private constructor(
    private readonly script: string,
    private readonly styles: string,
  ) {}

  public static async load(context: vscode.ExtensionContext): Promise<RuntimeInjector> {
    const [script, styles] = await Promise.all([
      fs.readFile(context.asAbsolutePath('out/client/visualEditor.js'), 'utf8'),
      fs.readFile(context.asAbsolutePath('out/client/visualEditor.css'), 'utf8'),
    ]);
    return new RuntimeInjector(script, styles);
  }

  public inject(html: string): string {
    if (html.includes('data-visual-source-editor-runtime')) {
      return html;
    }

    const withoutMetaCsp = html.replace(CSP_META_PATTERN, '');
    const safeScript = this.script.replace(/<\/script/gi, '<\\/script');
    const safeStyles = this.styles.replace(/<\/style/gi, '<\\/style');
    const payload = [
      '<style data-visual-source-editor-runtime>',
      safeStyles,
      '</style>',
      '<script data-visual-source-editor-runtime>',
      safeScript,
      '</script>',
    ].join('\n');

    const bodyClose = withoutMetaCsp.toLocaleLowerCase().lastIndexOf('</body>');
    if (bodyClose >= 0) {
      return `${withoutMetaCsp.slice(0, bodyClose)}${payload}\n${withoutMetaCsp.slice(bodyClose)}`;
    }
    return `${withoutMetaCsp}\n${payload}`;
  }
}
