import {ModuleLoader, type SourceReader} from '../routes/moduleLoader';

/** Strips the common leading indent so fixtures can be indented with the test. */
export function py(strings: TemplateStringsArray, ...values: unknown[]): string {
  const text = String.raw({raw: strings}, ...values).replace(/^\n/, '');
  const indent = Math.min(...text.split('\n').filter(line => line.trim()).map(line => /^ */.exec(line)![0].length));
  return text
    .split('\n')
    .map(line => line.slice(indent))
    .join('\n');
}

export function memoryReader(files: Record<string, string>): SourceReader & {reads: string[]} {
  const reads: string[] = [];
  return {
    reads,
    read: async (relPath: string) => {
      reads.push(relPath);
      return files[relPath];
    },
  };
}

export function loaderFor(files: Record<string, string>): ModuleLoader {
  return new ModuleLoader(memoryReader(files));
}
