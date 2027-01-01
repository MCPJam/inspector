import { parse, typescript, walk } from "./parse.mjs";

const CLIENT_PATH = /^mcpjam-inspector\/client\/src\//;

const CENTRAL_ERROR_MODULE =
  /^mcpjam-inspector\/client\/src\/(?:components\/ui\/(?:error-card|alert|app-banner|field-error)\.tsx|components\/billing\/LimitNotice\.tsx|components\/evaluate\/preflight-notice\.tsx|lib\/(?:toast\.tsx|convex-error\.ts|error-reporting\.ts|server-error-toast\.ts|server-error-copy\.ts|user-error\.ts))$/;

export const isClientNonCentralErrorFile = (path) =>
  CLIENT_PATH.test(path) && !CENTRAL_ERROR_MODULE.test(path);

export const isClientNonCentralErrorTsx = (path) =>
  isClientNonCentralErrorFile(path) && path.endsWith(".tsx");

const ERROR_IDENT = /^(?:err|error|e|ex|exception|cause|reason|failure)$/i;

const VALIDATION_TOAST_PATTERNS = [
  /\b(?:please\s+)?(?:enter|provide|select|choose|pick|fill(?:\s+in|\s+out)?|specify)\s+(?:a|an|at\s+least|your|the)\b/i,
  /\b(?:must|needs?\s+to)\s+(?:be|have|start|contain|include)\b/i,
  /\binvalid\s+(?:url|email|json|name|input|format|value|port|header|token|key|path|schema)\b/i,
  /\bkeep\s+at\s+least\s+one\b/i,
];

const REQUIRED_TOAST_PATTERN = /\b(?:is|are)\s+required\b/i;
const NON_VALIDATION_REQUIRED_SUBJECT =
  /\b(?:authorization|authentication|permission|sign[- ]in|log[- ]in|access|billing|subscription|approval|consent|re-?authentication|upgrade)\s+(?:is|are)\s+required\b/i;

function isValidationToastMessage(message) {
  if (VALIDATION_TOAST_PATTERNS.some((pattern) => pattern.test(message))) {
    return true;
  }
  return (
    REQUIRED_TOAST_PATTERN.test(message) &&
    !NON_VALIDATION_REQUIRED_SUBJECT.test(message)
  );
}

const HAND_BUILT_ERROR_TAGS = new Set(["div", "section", "aside", "p"]);
const DESTRUCTIVE_SURFACE_CLASS = /\b(?:bg-destructive\/|bg-red-)/;

function isErrorMessageAccess(ts, node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "message" &&
    ts.isIdentifier(node.expression) &&
    ERROR_IDENT.test(node.expression.text)
  );
}

function subtreeHasErrorMessageAccess(ts, root) {
  if (isErrorMessageAccess(ts, root)) return true;
  let found = false;
  walk(root, (child) => {
    if (!found && isErrorMessageAccess(ts, child)) found = true;
  });
  return found;
}

function isToastErrorCall(ts, node) {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "toast" &&
    (node.expression.name.text === "error" ||
      node.expression.name.text === "warning")
  );
}

function staticTextOf(ts, node) {
  if (!node) return "";
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return (
      node.head.text +
      node.templateSpans.map((span) => ` ${span.literal.text}`).join("")
    );
  }
  return "";
}

/**
 * Counts direct exposure of raw `error.message` / `err.message` in JSX text
 * expressions or `toast.error(...)` arguments.
 */
export function countRawErrorMessageDisplay(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (isToastErrorCall(ts, node) && node.arguments.length > 0) {
      if (subtreeHasErrorMessageAccess(ts, node.arguments[0])) {
        count += 1;
      }
      return;
    }
    if (ts.isJsxElement(node)) {
      for (const child of node.children) {
        if (
          ts.isJsxExpression(child) &&
          child.expression &&
          isErrorMessageAccess(ts, child.expression)
        ) {
          count += 1;
        }
      }
    }
  });
  return count;
}

/**
 * Counts `toast.error(...)` / `toast.warning(...)` calls whose static message
 * text is form/input validation copy.
 */
export function countValidationToasts(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (!isToastErrorCall(ts, node) || node.arguments.length === 0) return;
    const message = staticTextOf(ts, node.arguments[0]);
    if (!message) return;
    if (isValidationToastMessage(message)) {
      count += 1;
    }
  });
  return count;
}

function jsxAttrStaticText(ts, attr) {
  if (!attr.initializer) return "";
  if (ts.isStringLiteral(attr.initializer)) return attr.initializer.text;
  if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
    const expr = attr.initializer.expression;
    let text = "";
    const collect = (node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        text += ` ${node.text}`;
      } else if (ts.isTemplateExpression(node)) {
        text += ` ${staticTextOf(ts, node)}`;
      }
    };
    collect(expr);
    walk(expr, collect);
    return text;
  }
  return "";
}

/**
 * Counts hand-built native HTML error boxes/banners (`<div role="alert">`,
 * destructive-tinted `<div>`/`<section>`/`<aside>`/`<p>`) outside shared
 * error primitives.
 */
export function countHandBuiltErrorBoxes(path, text) {
  const ts = typescript();
  let count = 0;
  walk(parse(path, text), (node) => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) {
      return;
    }
    const tagName = node.tagName.getText();
    if (!HAND_BUILT_ERROR_TAGS.has(tagName)) return;

    let hasAlertRole = false;
    let hasDestructiveSurface = false;

    for (const prop of node.attributes.properties) {
      if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name)) continue;
      const name = prop.name.text;
      if (name === "role" && jsxAttrStaticText(ts, prop).trim() === "alert") {
        hasAlertRole = true;
      }
      if (
        name === "className" &&
        DESTRUCTIVE_SURFACE_CLASS.test(jsxAttrStaticText(ts, prop))
      ) {
        hasDestructiveSurface = true;
      }
    }

    if (hasAlertRole || hasDestructiveSurface) {
      count += 1;
    }
  });
  return count;
}
