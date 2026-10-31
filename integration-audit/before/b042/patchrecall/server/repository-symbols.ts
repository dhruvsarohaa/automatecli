import ts from "typescript";
export type SourceDeclaration = { name: string; kind: "function" | "class" | "method" | "variable" | "type"; startLine: number; endLine: number };
export function sourceImports(file: string, content: string, maxExports = 24) {
  const imports = new Set<string>(), exports = new Set<string>();
  const references: { value: string; line: number }[] = [];
  const http: { value: string; line: number; kind: "request" | "route"; inferred?: boolean }[] = [];
  const declarations: SourceDeclaration[] = [];
  if (/\.[cm]?[jt]sx?$/.test(file)) {
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const location = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const imported = (value: string, node: ts.Node) => { imports.add(value); references.push({ value, line: location(node) }); };
    const literal = (node?: ts.Node) => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
    const endpoint = (value: string | undefined, node: ts.Node, kind: "request" | "route", inferred = false) => { if (value?.startsWith("/") && !value.startsWith("//")) http.push({ value: value.split("?")[0], line: location(node), kind, ...(inferred ? { inferred } : {}) }); };
    const requestPath = (node: ts.Node | undefined) => {
      const value = literal(node); if (value !== undefined) return { value, inferred: false };
      if (!node || !ts.isTemplateExpression(node)) return;
      // A static path can survive a dynamic origin or query string. Dynamic
      // path components cannot be joined to a route without runtime evidence.
      if (node.head.text.startsWith("/") && node.head.text.includes("?")) return { value: node.head.text, inferred: true };
      const first = node.templateSpans[0]?.literal.text;
      if (!node.head.text && first?.startsWith("/") && (first.includes("?") || node.templateSpans.length === 1)) return { value: first, inferred: true };
    };
    function walk(node: ts.Node) {
      let name: string | undefined, kind: SourceDeclaration["kind"] = "type";
      if (ts.isFunctionDeclaration(node) && node.name) { name = node.name.text; kind = "function"; }
      else if (ts.isClassDeclaration(node) && node.name) { name = node.name.text; kind = "class"; }
      else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) { name = node.name.text; kind = "method"; if (ts.isClassDeclaration(node.parent) && node.parent.name) name = `${node.parent.name.text}.${name}`; }
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer) || ts.isVariableDeclarationList(node.parent) && ts.isVariableStatement(node.parent.parent) && ts.isSourceFile(node.parent.parent.parent))) { name = node.name.text; kind = "variable"; }
      else if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) name = node.name.text;
      if (name && declarations.length < 256) declarations.push({ name, kind, startLine: location(node), endLine: source.getLineAndCharacterOfPosition(Math.max(node.getStart(source), node.end - 1)).line + 1 });
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imported(node.moduleSpecifier.text, node);
      if (ts.isCallExpression(node)) {
        const expression = node.expression, argument = literal(node.arguments[0]);
        if ((expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(expression) && expression.text === "require") && argument) imported(argument, node);
        const request = requestPath(node.arguments[0]);
        if (ts.isIdentifier(expression) && expression.text === "fetch" && request) endpoint(request.value, node, "request", request.inferred);
        if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
          const owner = expression.expression.text, method = expression.name.text;
          if (owner === "axios" && /^(?:get|post|put|patch|delete)$/.test(method) && request) endpoint(request.value, node, "request", request.inferred);
          if (/^(?:app|router)$/.test(owner) && /^(?:get|post|put|patch|delete|route)$/.test(method)) endpoint(argument, node, "route");
        }
      }
      if (ts.isCaseClause(node)) endpoint(literal(node.expression), node, "route");
      if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(node.operatorToken.kind)) {
        const name = ts.isIdentifier(node.left) ? node.left.text : ts.isPropertyAccessExpression(node.left) ? node.left.name.text : "";
        if (/^(?:path|pathname|url)$/.test(name)) endpoint(literal(node.right), node, "route");
      }
      if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) exports.add(node.name.text);
      if (ts.isVariableStatement(node) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) for (const declaration of node.declarationList.declarations) if (ts.isIdentifier(declaration.name)) exports.add(declaration.name.text);
      if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) for (const element of node.exportClause.elements) exports.add(element.name.text);
      if ((ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) exports.add(node.name.text);
      ts.forEachChild(node, walk);
    }
    walk(source);
  } else if (file.endsWith(".py")) {
    for (const match of content.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) { const value = match[1] || match[2]; imports.add(value); references.push({ value, line: content.slice(0, match.index!).split("\n").length }); }
    for (const match of content.matchAll(/^(?:async\s+)?(?:def|class)\s+(\w+)/gm)) exports.add(match[1]);
  } else {
    for (const match of content.matchAll(/^\s*(?:import|use)\s+["']?([\w./:@-]+)/gm)) { imports.add(match[1]); references.push({ value: match[1], line: content.slice(0, match.index!).split("\n").length }); }
  }
  return { imports: [...imports], exports: [...exports].slice(0, maxExports), limited: content.length > 64000, references, http, declarations };
}

