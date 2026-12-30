import ts from 'typescript'
import type { Plugin } from 'vite'
import messages from './locales/messages'

// Mark authored labels before JSX compilation. Never walk rendered children or rewrite DOM text.
export function uiLabels(): Plugin {
  return {
    name: 'ducky-ui-labels',
    enforce: 'pre',
    transform(code, id) {
      const match = /\/web\/([^/?]+)\.tsx?$/.exec(id.replaceAll('\\', '/'))
      if (!match || match[1].startsWith('i18n')) return
      const file = match[1]
      const sf = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true)
      const edits: { start: number; end: number; value: string }[] = []
      const replace = (n: ts.Node, value: string) => edits.push({ start: n.getStart(sf), end: n.end, value })
      function visit(n: ts.Node) {
        const parent = n.parent
        if(file==='Guide'&&ts.isVariableDeclaration(n)&&n.name.getText(sf)==='steps')return
        if(file==='Help'&&ts.isStringLiteralLike(n)&&['全部','网页'].includes(n.text))return
        if (ts.isCallExpression(n) && n.expression.getText(sf) === 't') return
        if (
          file === 'remote' &&
          ts.isCallExpression(n) &&
          n.expression.kind === ts.SyntaxKind.SuperKeyword &&
          n.arguments[0]?.getText(sf) === 'message'
        ) {
          replace(n.arguments[0], '__ui(message)')
          return
        }
        if (file === 'Account' && ts.isStringLiteral(n) && n.text === 'zh-CN' && ts.isNewExpression(parent)) {
          replace(n, '__locale()')
          return
        }
        // Keep fixed report categories intact on the wire, including for older servers.
        if (file === 'MessageMenu' && ts.isArrayLiteralExpression(n) && n.getText(sf).includes('垃圾广告'))
          return
        if (
          (file === 'MessageMenu' || file === 'Governance') &&
          ts.isIdentifier(n) &&
          n.text === 'reason' &&
          ts.isJsxExpression(parent)
        ) {
          replace(n, '__ui(reason)')
          return
        }
        // These immutable lookup tables are evaluated outside render. Resolve their labels on read.
        if (
          ['Governance', 'Search', 'Profile'].includes(file) &&
          ts.isVariableDeclaration(n) &&
          n.initializer &&
          ts.isVariableStatement(parent.parent) &&
          ts.isSourceFile(parent.parent.parent) &&
          /^(tabs|labels|durations|empty|descriptions|kinds|relations|orders|presets|options|names)$/.test(
            n.name.getText(sf),
          )
        ) {
          replace(n.initializer, '__table(' + n.initializer.getText(sf) + ')')
          return
        }
        if (ts.isJsxText(n) || ts.isStringLiteralLike(n)) {
          const raw = n.text
          const label = raw.trim().replace(/\s+/g, ' ')
          if (file === 'Access' && (label === 'Ducky Twister' || label === '太鸟转转转')) return
          if (!Object.prototype.hasOwnProperty.call(messages, label)) return
          if (
            ts.isBinaryExpression(parent) &&
            [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
              parent.operatorToken.kind,
            )
          )
            return
          if (ts.isPropertyAssignment(parent) && parent.name === n) return
          if (ts.isJsxText(n)) {
            // Match JSX's indentation trimming while preserving intentional inline spaces.
            const value = raw
              .split(/\r?\n/)
              .map((s, i, all) => {
                if (i > 0) s = s.trimStart()
                if (i < all.length - 1) s = s.trimEnd()
                return s
              })
              .filter(Boolean)
              .join(' ')
            edits.push({ start: n.pos, end: n.end, value: '{__ui(' + JSON.stringify(value) + ')}' })
          } else {
            const value = '__ui(' + JSON.stringify(raw) + ')'
            replace(n, ts.isJsxAttribute(parent) ? '{' + value + '}' : value)
          }
          return
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
      if (!edits.length) return
      let result = code
      for (const { start, end, value } of edits.reverse())
        result = result.slice(0, start) + value + result.slice(end)
      return {
        code: "import { t as __ui, getLocale as __locale, labelTable as __table } from './i18n';\n" + result,
        map: null,
      }
    },
  }
}
