import {ModuleLoader, type SourceReader} from '../routes/moduleLoader';

/** Strips the common leading indent so fixtures can be indented with the test. Backslashes stay as written, for regexes. */
export function py(strings: TemplateStringsArray, ...values: unknown[]): string {
  return dedent(String.raw({raw: strings}, ...values));
}

/** Like `py`, with escapes applied, so a fixture can hold `\`` and `\${`. */
export function tsx(strings: TemplateStringsArray, ...values: unknown[]): string {
  return dedent(strings.reduce((out, part, i) => out + part + (i < values.length ? String(values[i]) : ''), ''));
}

function dedent(raw: string): string {
  const text = raw.replace(/^\n/, '');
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
