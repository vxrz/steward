import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { PAGE_ROUTES, accessModule, MODULES, pageRouteOf, pageViewRoute, type ModuleId } from '@sm/shared';

/**
 * Page views of usage analytics (ADR 0043, #340): the collector accepts a route template only if PAGE_ROUTES lists it,
 * and PAGE_ROUTES must stay the route table of web/src/App.tsx. This test reads the table with the TypeScript parser and
 * fails when the two differ, so a new page is never silently left out (or a removed one left in). It also checks that no
 * template can carry a name, and which pages a navigation reports.
 */

// the optional package (the CI job without optional packages runs without it); any other failure to load it fails
const zaehlwerk = await import('zaehlwerk').catch((err: unknown) => {
  if ((err as { code?: unknown }).code === 'ERR_MODULE_NOT_FOUND') return null;
  throw err;
});

const APP = path.resolve(import.meta.dirname, '../../web/src/App.tsx');

interface AppRoute {
  path: string;
  redirect: boolean;
  module?: string;
}

/**
 * Every `<Route>` of App.tsx with a path: whether it only redirects, and the module that gates it. A path the test cannot
 * read (a variable, a template with parts, a relative nested route) or a `ModuleGate` it cannot read would leave a page out
 * of PAGE_ROUTES without anything failing, so those are reported in `unreadable` – except the path of a redirect, which is
 * never a page.
 */
function appRoutes(): { routes: AppRoute[]; unreadable: string[] } {
  const source = ts.createSourceFile(APP, fs.readFileSync(APP, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: AppRoute[] = [];
  const unreadable: string[] = [];
  const attr = (el: ts.JsxOpeningLikeElement, name: string) =>
    el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
  const where = (n: ts.Node) => `App.tsx:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText() === 'Route') {
      const pathAttr = attr(node, 'path');
      const element = attr(node, 'element')?.initializer;
      const text = element?.getText() ?? '';
      const redirect = /^\{\s*<Navigate\b/.test(text);
      if (pathAttr) {
        const init = pathAttr.initializer;
        // path="/x" or path={'/x'} / path={`/x`} without parts
        const expr = init && ts.isJsxExpression(init) ? init.expression : init;
        if (expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr))) {
          const gates = [...text.matchAll(/<ModuleGate\b([^>]*)>/g)];
          for (const g of gates) if (!/^\s+module="\w+"\s*$/.test(g[1]!)) unreadable.push(`${where(node)}: ModuleGate not written as module="…" (${g[0]})`);
          out.push({ path: expr.text, redirect, module: /<ModuleGate\s+module="(\w+)"/.exec(text)?.[1] });
        } else if (!redirect) {
          unreadable.push(`${where(node)}: Route path is not a string literal (${init?.getText()})`);
        }
      } else if (!attr(node, 'index')) {
        unreadable.push(`${where(node)}: Route without a path`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { routes: out, unreadable };
}

describe('the page routes of usage analytics', () => {
  const { routes, unreadable } = appRoutes();

  it('are readable: every Route has a string-literal path, every ModuleGate a literal module', () => {
    expect(unreadable, 'routes of App.tsx this test cannot read – write them as path="/x" (or a redirect)').toEqual([]);
  });

  it('are the route table of web/src/App.tsx: neither a page missing nor one that is gone', () => {
    expect(routes.length).toBeGreaterThan(100);
    // a catch-all and redirects are never the page a person ends on; a path in both a redirect and a page counts as a page
    const pages = new Set(routes.filter((r) => !r.redirect && r.path !== '*').map((r) => r.path));
    const listed = new Set(PAGE_ROUTES);
    expect([...pages].filter((p) => !listed.has(p)).sort(), 'pages of App.tsx missing in PAGE_ROUTES (shared/src/pageRoutes.ts)').toEqual([]);
    expect([...listed].filter((p) => !pages.has(p)).sort(), 'PAGE_ROUTES without a page in App.tsx').toEqual([]);
    expect(new Set(PAGE_ROUTES).size).toBe(PAGE_ROUTES.length);
  });

  // (analytics.test.ts sends every template to the collector, which refuses what is no template)
  it('have no segment that can carry a team or user name', () => {
    for (const route of PAGE_ROUTES) {
      for (const segment of route.split('/').filter(Boolean)) {
        // a literal word of the app, or a placeholder – never a value
        expect(segment, route).toMatch(/^(:[a-zA-Z]+|[a-z]+(-[a-z]+)*)$/);
        if (segment.startsWith(':')) expect(segment.toLowerCase(), route).not.toMatch(/team|user|name|owner|email/);
      }
    }
  });

  it('cover every page App.tsx gates by a module with that module (a restricted page is never sent)', () => {
    const gated = routes.filter((r) => r.module && !r.redirect);
    expect(gated.length).toBeGreaterThan(30);
    for (const r of gated) {
      const sample = r.path.replace(/:\w+/g, 'x');
      const id = r.module as ModuleId;
      expect(
        pageViewRoute(sample, (m) => m !== id && m !== accessModule(id)),
        `${r.path} gated by ${id}`,
      ).toBeNull();
    }
  });
});

describe('the page routes and Zählwerk', () => {
  it.skipIf(!zaehlwerk)("every template passes Zählwerk's own rule for a route template", () => {
    const refused = PAGE_ROUTES.filter((r) => !zaehlwerk!.isRouteTemplate(r));
    expect(refused).toEqual([]);
  });
});

describe('pageRouteOf', () => {
  it('turns an address into its template, the most specific first, and never returns the address', () => {
    expect(pageRouteOf('/')).toBe('/');
    expect(pageRouteOf('/runs')).toBe('/runs');
    expect(pageRouteOf('/runs/compare')).toBe('/runs/compare');
    expect(pageRouteOf('/runs/run_8f3a')).toBe('/runs/:id');
    expect(pageRouteOf('/monitors/new')).toBe('/monitors/new');
    expect(pageRouteOf('/monitors/mon_1/edit')).toBe('/monitors/:id/edit');
    expect(pageRouteOf('/plant/sites/berlin/network')).toBe('/plant/sites/:siteId/network');
    expect(pageRouteOf('/plant/sites/berlin/devices')).toBe('/plant/sites/:siteId/:tab');
    expect(pageRouteOf('/settings/status')).toBe('/settings/status');
    expect(pageRouteOf('/settings/modules')).toBe('/settings/:area');
    expect(pageRouteOf('/services/svc_1/costs')).toBe('/services/:id/:tab');
    expect(pageRouteOf('/runs/')).toBe('/runs');
  });

  it('is null for what is no page (the catch-all, redirects)', () => {
    expect(pageRouteOf('/no/such/page')).toBeNull();
    expect(pageRouteOf('/admin')).toBeNull();
    expect(pageRouteOf('/catalogue')).toBeNull();
  });
});

describe('pageViewRoute', () => {
  const all = () => true;
  const without =
    (...off: ModuleId[]) =>
    (id: ModuleId) =>
      !off.includes(id);

  it('reports the template of a page its person may open', () => {
    expect(pageViewRoute('/processes/proc_1', all)).toBe('/processes/:id');
    expect(pageViewRoute('/data-products/dp_1/ports', all)).toBe('/data-products/:id/:tab');
    expect(pageViewRoute('/nowhere', all)).toBeNull();
  });

  it('reports nothing for a page of a module that is off or not theirs', () => {
    expect(pageViewRoute('/costs/service/svc_1', without('costs'))).toBeNull();
    expect(pageViewRoute('/data-products/dp_1', without('dataProducts'))).toBeNull();
    expect(pageViewRoute('/plant/sites/berlin', without('plant'))).toBeNull();
    expect(pageViewRoute('/settings/libraries', without('libraries'))).toBeNull();
    // other modules' pages are unaffected
    expect(pageViewRoute('/runs/run_1', without('costs', 'plant'))).toBe('/runs/:id');
  });

  it('reports nothing for a page the person does not reach', () => {
    expect(pageViewRoute('/runs', all, (p) => p.startsWith('/plant'))).toBeNull();
    expect(pageViewRoute('/plant/sites', all, (p) => p.startsWith('/plant'))).toBe('/plant/sites');
  });

  it('knows the module of every restrictable module with pages', () => {
    for (const m of MODULES.filter((x) => x.pages.length > 0 && x.access?.restrictable))
      expect(
        pageViewRoute(`${m.pages[0]}`.replace(/:\w+/g, 'x'), (id) => id !== m.id),
        m.id,
      ).toBeNull();
  });
});
