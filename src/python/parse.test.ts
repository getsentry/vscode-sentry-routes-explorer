import * as assert from '../test-utils/assert';
import {py} from '../test-utils/fixtures';
import {parseModule} from './parse';
import {tokenize} from './tokenize';

suite('tokenize', () => {
  test('keeps raw regex strings as written and tracks lines', () => {
    const tokens = tokenize('x = r"^(?P<id>\\d+)/$"\ny = 1\n');
    const str = tokens.find(t => t.type === 'string');
    assert.strictEqual(str?.value, '^(?P<id>\\d+)/$');
    assert.strictEqual(str?.prefix, 'r');
    assert.strictEqual(tokens.find(t => t.value === 'y')?.line, 1);
  });

  test('ignores newlines inside brackets and comments', () => {
    const tokens = tokenize('x = [\n  1,  # one\n  2,\n]\n');
    assert.strictEqual(tokens.filter(t => t.type === 'newline').length, 1);
  });

  test('counts lines inside triple-quoted strings', () => {
    const tokens = tokenize('"""a\nb\nc"""\nz = 1\n');
    assert.strictEqual(tokens.find(t => t.value === 'z')?.line, 3);
  });
});

suite('parseModule', () => {
  test('parses imports, including relative and parenthesized', () => {
    const body = parseModule(py`
      import sentry.api.base
      from django.urls import re_path, path as p
      from .endpoints import (
          FooEndpoint,
          BarEndpoint as Bar,
      )
    `);
    assert.deepStrictEqual(body.map(s => s.kind), ['import', 'importFrom', 'importFrom']);
    const rel = body[2];
    assert.ok(rel.kind === 'importFrom');
    assert.strictEqual(rel.level, 1);
    assert.strictEqual(rel.module, 'endpoints');
    assert.deepStrictEqual(rel.names, [{name: 'FooEndpoint', asName: undefined}, {name: 'BarEndpoint', asName: 'Bar'}]);
  });

  test('parses annotated assignments, defs with if/return, and classes', () => {
    const body = parseModule(py`
      URLS: list[URLPattern | URLResolver] = [*OTHER, re_path(r"^a/$", A.as_view())]

      def make(prefix: str, legacy: bool = False) -> list[URLPattern]:
          shared = []
          if legacy:
              return shared
          return shared + extra

      @decorator(
          multi="line",
      )
      class Foo(Base, Mixin, metaclass=Meta):
          """docstring with def get(self)"""
          owner = ApiOwner.CRONS

          def get(self, request):
              for x in y:
                  pass
              return Response()
    `);
    assert.deepStrictEqual(body.map(s => s.kind), ['assign', 'def', 'other', 'class']);
    const def = body[1];
    assert.ok(def.kind === 'def');
    assert.deepStrictEqual(def.params.map(p => p.name), ['prefix', 'legacy']);
    assert.deepStrictEqual(def.body.map(s => s.kind), ['assign', 'if', 'return']);
    const cls = body[3];
    assert.ok(cls.kind === 'class');
    assert.strictEqual(cls.bases.length, 2);
    assert.deepStrictEqual(cls.body.map(s => s.kind), ['other', 'assign', 'def']);
    const get = cls.body[2];
    assert.ok(get.kind === 'def');
    assert.strictEqual(get.line, 15);
  });

  test('skips a statement it cannot parse and keeps going', () => {
    const body = parseModule(py`
      x = [y for y in z if (y := 1)]
      weird = 1 if a else = 2
      after = "ok"
    `);
    const after = body.find(s => s.kind === 'assign' && s.target === 'after');
    assert.ok(after);
  });
});
