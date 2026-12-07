interface Rule {
  regex: RegExp;
  owners: string[];
}

/** Matches paths against a GitHub CODEOWNERS file; the last matching rule wins. */
export class CodeOwners {
  private rules: Rule[];

  constructor(source: string) {
    this.rules = [];
    for (const rawLine of source.split('\n')) {
      const line = rawLine.replace(/(^|\s)#.*$/, '').trim();
      if (!line) {
        continue;
      }
      const [pattern, ...owners] = line.split(/\s+/);
      this.rules.push({regex: patternToRegex(pattern), owners});
    }
  }

  ownersOf(relPath: string): string[] {
    for (let i = this.rules.length - 1; i >= 0; i--) {
      if (this.rules[i].regex.test(relPath)) {
        return this.rules[i].owners;
      }
    }
    return [];
  }
}

/** gitignore-style pattern semantics, which CODEOWNERS uses. */
function patternToRegex(pattern: string): RegExp {
  const directoryOnly = pattern.endsWith('/');
  let body = pattern.replace(/^\/|\/$/g, '');
  // A pattern without a leading or middle slash matches at any depth.
  const anchored = pattern.startsWith('/') || body.includes('/');
  body = body
    .split(/(\*\*\/|\/\*\*|\*\*|\*|\?)/)
    .map(part => {
      switch (part) {
        case '**/':
          return '(?:.*/)?';
        case '/**':
          return '/.*';
        case '**':
          return '.*';
        case '*':
          return '[^/]*';
        case '?':
          return '[^/]';
        default:
          return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      }
    })
    .join('');
  const prefix = anchored ? '^' : '^(?:.*/)?';
  // A match on a directory also covers everything under it.
  const suffix = directoryOnly ? '/.*$' : '(?:/.*)?$';
  return new RegExp(prefix + body + suffix);
}
