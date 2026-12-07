import type {Stmt} from '../python/ast';
import {parseModule} from '../python/parse';

/** Reads a file by its posix path relative to the workspace root. */
export interface SourceReader {
  read(relPath: string): Promise<string | undefined>;
}

export interface ParsedModule {
  /** Dotted module name, eg `sentry.api.urls`. */
  name: string;
  /** Posix path relative to the workspace root. */
  path: string;
  isPackage: boolean;
  body: Stmt[];
}

/**
 * Maps dotted module names to files under the source roots and caches the
 * parsed result per file. The cache outlives a single analysis so a refresh
 * only re-parses the files that changed.
 */
export class ModuleLoader {
  private parsed = new Map<string, Promise<Stmt[] | undefined>>();
  private resolved = new Map<string, Promise<ParsedModule | undefined>>();
  private found = new Set<string>();

  constructor(
    private reader: SourceReader,
    private sourceRoots: string[] = ['src'],
  ) {}

  /** Files read so far, including ones that were missing, which a create event should refresh. */
  isTracked(relPath: string): boolean {
    return this.parsed.has(relPath);
  }

  loadedFiles(): string[] {
    return [...this.found];
  }

  invalidate(relPath: string): void {
    this.found.delete(relPath);
    this.parsed.delete(relPath);
    // Adding or removing a file can change which path a module name maps to.
    this.resolved.clear();
  }

  load(moduleName: string): Promise<ParsedModule | undefined> {
    let found = this.resolved.get(moduleName);
    if (!found) {
      found = this.findModule(moduleName);
      this.resolved.set(moduleName, found);
    }
    return found;
  }

  private async findModule(moduleName: string): Promise<ParsedModule | undefined> {
    const relative = moduleName.split('.').join('/');
    for (const root of this.sourceRoots) {
      for (const [path, isPackage] of [
        [`${root}/${relative}.py`, false],
        [`${root}/${relative}/__init__.py`, true],
      ] as const) {
        const body = await this.parseFile(path);
        if (body) {
          return {name: moduleName, path, isPackage, body};
        }
      }
    }
    return undefined;
  }

  parseFile(relPath: string): Promise<Stmt[] | undefined> {
    let body = this.parsed.get(relPath);
    if (!body) {
      body = this.reader.read(relPath).then(source => {
        if (source === undefined) {
          return undefined;
        }
        this.found.add(relPath);
        return parseModule(source);
      });
      this.parsed.set(relPath, body);
    }
    return body;
  }
}

/** Resolves `from ..x import y` relative to the module doing the import. */
export function resolveImportModule(from: ParsedModule, module: string, level: number): string {
  if (level === 0) {
    return module;
  }
  const parts = from.name.split('.');
  const packageParts = from.isPackage ? parts : parts.slice(0, -1);
  const base = packageParts.slice(0, Math.max(0, packageParts.length - (level - 1)));
  return [...base, ...(module ? module.split('.') : [])].join('.');
}
