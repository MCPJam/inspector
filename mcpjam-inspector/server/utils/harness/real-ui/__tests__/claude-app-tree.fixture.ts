/**
 * The App part of a live claude.ai page's accessibility tree, read with
 * Playwright on 2026-12-02 (HARN-147's E3a spike), with claude.ai's own Edit
 * button above it. A recorded tree, not a live vendor.
 */
export const CLAUDE_APP_TREE = `- main [ref=f6e3]:
  - group [ref=f6e148]:
    - textbox "Edit message" [ref=f6e305]: Draw it again
    - button "Edit" [ref=f6e150] [cursor=pointer]:
      - generic [aria-hidden] [ref=f6e151]:
  - 'heading "Claude responded: I''ve drawn it." [level=3] [ref=f6e159]'
  - generic [ref=f6e183]:
    - img "MCPJam wd71p6x3f8nbehe 5482e249 icon" [ref=f6e187]
    - generic [ref=f6e189]:
      - text: MCPJam wd71p6x3f8nbehe 5482e249
      - generic [ref=f6e190]: · create_view
    - button "Expand view" [ref=f6e200] [cursor=pointer]
  - generic [ref=f6e216]:
    - status [ref=f6e217]
    - iframe [ref=f6e222]:
      - iframe [ref=f12e2]:
        - main [ref=f14e2]:
          - generic [ref=f14e3]:
            - button "Open in Excalidraw" [ref=f14e4] [cursor=pointer]
            - button "Edit" [ref=f14e10] [cursor=pointer]
          - img [ref=f14e20]:
            - generic [ref=f14e24]: Client
            - generic [ref=f14e36]: Server
  - paragraph [ref=f6e227]: I redrew it.`;
