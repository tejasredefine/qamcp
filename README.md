# QA Playwright MCP Server

A cross-platform QA testing MCP server with Playwright, supporting Chrome, Firefox, Edge, iOS, and Android emulation, integrated with Wrike for bug tracking.

## Usage

Add this to your Claude Desktop or Cursor MCP config:

```json
{
  "mcpServers": {
    "QAMCP": {
      "command": "npx",
      "args": ["-y", "qamcp@latest"],
      "env": {
        "WRIKE_API_TOKEN": "dBnnayxy0EA0Z0xoVqQX4kCqqNAzpOkpXOwnrQYtbXCWTgzdmdl8nf5MmoYlwytQ",
        "WRIKE_FOLDER_ID": "1726967575"
      }
    }
  }
}
```
