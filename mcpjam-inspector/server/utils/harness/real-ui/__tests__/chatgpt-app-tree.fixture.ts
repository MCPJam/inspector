/**
 * The chat part of a live chatgpt.com page's accessibility tree after an
 * Excalidraw App drew, read with Playwright by a HARN-147 run on
 * 2026-12-04, with ChatGPT's own "Edit message" button above it. A recorded
 * tree, not a live vendor.
 */
export const CHATGPT_APP_TREE = `- main [ref=f21e291]:
  - region "Conversation" [ref=f21e420]:
    - generic [ref=f21e645]:
      - heading "You said:" [level=4] [ref=f21e647]
      - paragraph [ref=f21e658]:
        - link "MCPJam wd7313bjf88m7mh 2bd68d84" [ref=f21e659] [cursor=pointer]
        - text: Use Excalidraw's create_view tool to draw a box labeled Client with an arrow to a box labeled Server.
      - button "Edit message" [ref=f21e671] [cursor=pointer]
    - generic [ref=f21e682]:
      - generic [ref=f21e683]:
        - status [ref=f21e740]: Opened Draw Diagram
        - button "Open app in tab" [ref=f21e693] [cursor=pointer]
      - iframe [ref=f21e614]:
        - iframe [ref=f26e2]:
          - main [ref=f27e2]:
            - generic [ref=f27e3]:
              - button "Open in Excalidraw" [ref=f27e4] [cursor=pointer]
              - button "Edit" [ref=f27e10] [cursor=pointer]
            - img [ref=f27e20]:
              - generic [ref=f27e24]: Client
              - generic [ref=f27e36]: Server
    - generic [ref=f21e700]:
      - heading "ChatGPT said:" [level=4] [ref=f21e701]
      - paragraph [ref=f21e713]: Your Excalidraw diagram is ready.`;
