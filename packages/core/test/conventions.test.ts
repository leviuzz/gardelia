import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Convenzioni dei servizi controllate in automatico (ADR-075 §8): un `TenantContext` nasce SOLO da
 * `resolveTenantContext` (context.ts). Un lavoro senza utente usa un `JobScope` (scope.ts), mai un
 * contesto finto costruito con un cast.
 */
const roots = [
  fileURLToPath(new URL('../src', import.meta.url)),
  fileURLToPath(new URL('../../../apps/web/src', import.meta.url)),
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe('convenzioni dei servizi', () => {
  it('nessun cast a TenantContext fuori da context.ts', () => {
    const problems: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        if (file.endsWith(join('core', 'src', 'context.ts'))) continue;
        const text = readFileSync(file, 'utf8');
        // Il cast nel codice, non nei commenti: righe che non iniziano con un commento.
        const code = text
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
          .join('\n');
        if (/\bas\s+(unknown\s+as\s+)?TenantContext\b/.test(code)) {
          problems.push(relative(join(roots[0]!, '..', '..', '..'), file));
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("nessun «equals» con `mode: 'insensitive'`: è un ILIKE (revisione di M8)", () => {
    // «_» e «%» valgono qualunque carattere: un'email «mar_a@…» troverebbe «maria@…». Le email si
    // confrontano con `lower(email) = lower($1)` (`customer-email.ts`); `contains` per le ricerche
    // resta, e l'import dei clienti ricontrolla le email esatte nel dominio.
    const problems: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const code = readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
          .join('\n');
        if (/equals:\s*[^,}]+,\s*mode:\s*'insensitive'/.test(code)) {
          problems.push(relative(join(roots[0]!, '..', '..', '..'), file));
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

/**
 * Il pannello della piattaforma (ADR-099): un `PlatformContext` nasce SOLO da `resolvePlatformAccess`
 * (`src/admin/context.ts`) e ogni servizio esportato del pannello lo controlla per prima cosa.
 */
describe('convenzioni del pannello della piattaforma', () => {
  const adminDir = fileURLToPath(new URL('../src/admin', import.meta.url));
  /** Il contesto stesso, l'indice e gli aiuti interni (non escono dal modulo). */
  const exempt = new Set(['context.ts', 'index.ts', 'internals.ts']);

  function firstStatementCall(body: ts.ConciseBody | undefined): string | null {
    if (!body || !ts.isBlock(body)) return null;
    const first = body.statements[0];
    if (!first || !ts.isExpressionStatement(first) || !ts.isCallExpression(first.expression)) {
      return null;
    }
    return first.expression.expression.getText();
  }

  it('ogni funzione esportata di src/admin/*.ts comincia con assertPlatformContext(', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const name of readdirSync(adminDir).filter((file) => file.endsWith('.ts'))) {
      if (exempt.has(name)) continue;
      const source = ts.createSourceFile(
        name,
        readFileSync(join(adminDir, name), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const exported = (node: ts.Node) =>
        ts.canHaveModifiers(node) &&
        (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      for (const statement of source.statements) {
        if (!exported(statement)) continue;
        if (ts.isFunctionDeclaration(statement)) {
          checked += 1;
          if (firstStatementCall(statement.body) !== 'assertPlatformContext') {
            problems.push(`${name}: ${statement.name?.getText() ?? '?'}`);
          }
        } else if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            const init = declaration.initializer;
            if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
              checked += 1;
              if (firstStatementCall(init.body) !== 'assertPlatformContext') {
                problems.push(`${name}: ${declaration.name.getText()}`);
              }
            }
          }
        }
      }
    }
    expect(problems).toEqual([]);
    // Il controllo vede davvero i servizi (una ventina).
    expect(checked).toBeGreaterThanOrEqual(20);
  });

  it('l’indice del pannello non esporta gli aiuti interni (solo tipi)', () => {
    const index = readFileSync(join(adminDir, 'index.ts'), 'utf8');
    expect(index).not.toMatch(/^export (?!type )[^;]*from '\.\/internals'/m);
  });

  it('nessun cast a PlatformContext fuori da src/admin/context.ts', () => {
    const problems: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        if (file.endsWith(join('core', 'src', 'admin', 'context.ts'))) continue;
        const code = readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
          .join('\n');
        if (/\bas\s+(unknown\s+as\s+)?PlatformContext\b/.test(code)) {
          problems.push(relative(join(roots[0]!, '..', '..', '..'), file));
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
