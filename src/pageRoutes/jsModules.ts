import * as ts from 'typescript';
import type {SourceReader} from '../routes/moduleLoader';

/** Import prefixes that webpack and jest map to folders in getsentry/sentry. */
export const DEFAULT_ALIASES: Record<string, string> = {
  'sentry/': 'static/app/',
  'getsentry/': 'static/gsApp/',
  'admin/': 'static/gsAdmin/',
};

const EXTENSIONS = ['.tsx', '.ts', '/index.tsx', '/index.ts', '.jsx', '.js', '/index.jsx', '/index.js'];

export interface JsModule {
  /** Posix path relative to the workspace root. */
  path: string;
  source: ts.SourceFile;
}

/**
 * Finds and parses TS/TSX files by import specifier, and caches the parse per
 * file so a refresh only re-reads the files that changed.
 */
export class JsModuleLoader {
  private parsed = new Map<string, Promise<ts.SourceFile | undefined>>();
  private resolved = new Map<string, Promise<string | undefined>>();
  private found = new Set<string>();

  constructor(
    private reader: SourceReader,
    private aliases: Record<string, string> = DEFAULT_ALIASES,
  ) {}

  isTracked(relPath: string): boolean {
    return this.parsed.has(relPath);
  }

  loadedFiles(): string[] {
    return [...this.found];
  }

  invalidate(relPath: string): void {
    this.found.delete(relPath);
    this.parsed.delete(relPath);
    this.resolved.clear();
  }

  /** The file an import specifier points at, or undefined for packages outside the workspace. */
  resolve(specifier: string, fromPath: string): Promise<string | undefined> {
    const base = this.basePath(specifier, fromPath);
    if (base === undefined) {
      return Promise.resolve(undefined);
    }
    let found = this.resolved.get(base);
    if (!found) {
      found = this.findFile(base);
      this.resolved.set(base, found);
    }
    return found;
  }

  async load(path: string): Promise<JsModule | undefined> {
    const source = await this.parse(path);
    return source ? {path, source} : undefined;
  }

  private basePath(specifier: string, fromPath: string): string | undefined {
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      return joinPath(fromPath.split('/').slice(0, -1).join('/'), specifier);
    }
    for (const [prefix, dir] of Object.entries(this.aliases)) {
      if (specifier.startsWith(prefix)) {
        return joinPath('', dir + specifier.slice(prefix.length));
      }
    }
    return undefined;
  }

  private async findFile(base: string): Promise<string | undefined> {
    if (/\.[jt]sx?$/.test(base) && (await this.parse(base))) {
      return base;
    }
    for (const ext of EXTENSIONS) {
      if (await this.parse(base + ext)) {
        return base + ext;
      }
    }
    return undefined;
  }

  private parse(relPath: string): Promise<ts.SourceFile | undefined> {
    let source = this.parsed.get(relPath);
    if (!source) {
      source = this.reader.read(relPath).then(text => {
        if (text === undefined) {
          return undefined;
        }
        this.found.add(relPath);
        const kind = relPath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
        return ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, kind);
      });
      this.parsed.set(relPath, source);
    }
    return source;
  }
}

/** Undefined when the path climbs above the workspace root, which no import of ours needs. */
function joinPath(dir: string, relative: string): string | undefined {
  const parts = dir ? dir.split('/') : [];
  for (const part of relative.split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) {
        return undefined;
      }
    } else if (part !== '.' && part !== '') {
      parts.push(part);
    }
  }
  return parts.join('/');
}
