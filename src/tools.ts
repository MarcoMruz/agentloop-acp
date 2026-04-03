/**
 * Map AgentLoop tool name to ACP ToolKind.
 */
export function toolNameToKind(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("read") || n.includes("cat") || n.includes("ls") || n.includes("find") || n.includes("grep")) return "read";
  if (n.includes("write") || n.includes("edit") || n.includes("create") || n.includes("mkdir")) return "edit";
  if (n.includes("delete") || n.includes("rm")) return "delete";
  if (n.includes("move") || n.includes("rename") || n.includes("mv")) return "move";
  if (n.includes("search")) return "search";
  if (n.includes("bash") || n.includes("sh") || n.includes("exec") || n.includes("run")) return "execute";
  if (n.includes("fetch") || n.includes("curl") || n.includes("http")) return "fetch";
  return "other";
}

/**
 * Build a human-readable title for a tool call.
 */
export function toolRichTitle(toolName: string, input: unknown): string {
  const n = toolName.toLowerCase();
  const inp = input as Record<string, unknown> | null | undefined;
  if (n === "bash" || n.includes("bash") || n.includes("exec") || n.includes("shell")) {
    if (inp?.["command"]) return `${toolName}: ${inp["command"]}`;
  }
  if (inp?.["path"]) return `${toolName}: ${inp["path"]}`;
  return toolName;
}

/**
 * Pre-compute extra display content for edit/write tools.
 * Returns null for other tools (raw output is used instead).
 */
export function toolExtraContent(toolName: string, input: unknown): string | null {
  const n = toolName.toLowerCase();
  const inp = input as Record<string, unknown> | null | undefined;

  if (n === "edit" || n.includes("edit")) {
    const filePath = (inp?.["path"] as string) || "file";
    const oldText = (inp?.["oldText"] ?? inp?.["old_text"]) as string | undefined;
    const newText = (inp?.["newText"] ?? inp?.["new_text"]) as string | undefined;
    if (oldText != null && newText != null) {
      return unifiedDiff(filePath, oldText, newText);
    }
  }

  if (n === "write" || n.includes("write")) {
    const filePath = (inp?.["path"] as string) || "file";
    const content = inp?.["content"] as string | undefined;
    if (content) {
      const lines = content.split("\n");
      const preview = lines.length > 200
        ? lines.slice(0, 200).join("\n") + `\n... (${lines.length - 200} more lines)`
        : content;
      return `// ${filePath}\n${preview}`;
    }
  }

  return null;
}

/**
 * Generate a simple unified diff between old and new text.
 */
function unifiedDiff(filePath: string, oldText: string, newText: string): string {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  let out = `--- ${filePath}\n+++ ${filePath}\n`;

  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const oldLine = oldLines[i];
    const newLine = newLines[i];
    if (oldLine === newLine) {
      out += ` ${oldLine ?? ""}\n`;
    } else {
      if (oldLine != null) out += `-${oldLine}\n`;
      if (newLine != null) out += `+${newLine}\n`;
    }
  }

  return out;
}
