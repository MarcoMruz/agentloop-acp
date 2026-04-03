import fs from "node:fs";

/**
 * Extract text + context from an ACP prompt content block array.
 *
 * - Plain string → return as-is
 * - Array of {type: "text"} only → return joined text (no XML wrapping)
 * - Array with mentions/context → wrap in <user_message> + <attached_context> XML
 */
export function extractPromptText(prompt: unknown): string {
  if (typeof prompt === "string") return prompt;
  if (!Array.isArray(prompt)) return "";

  const textParts: string[] = [];
  const contextParts: string[] = [];

  for (const block of prompt as unknown[]) {
    const b = block as Record<string, unknown>;
    const blockType = (b?.["type"] as string) ?? "";
    switch (blockType) {
      case "text":
        if (b["text"]) textParts.push(b["text"] as string);
        break;
      case "mention":
      case "file_context":
      case "code_context":
      case "resource_link":
      case "resource": {
        const name = (b["name"] as string) || (b["uri"] as string) || "unknown";
        const uri = (b["uri"] as string) || "";

        // Try inline content first, then read from file:// URI
        let content: string | null =
          (b["text"] as string | undefined) ?? (b["content"] as string | undefined) ?? null;

        if (!content && uri.startsWith("file://")) {
          const filePath = uri.replace("file://", "");
          try {
            const raw = fs.readFileSync(filePath, "utf-8");
            const lines = raw.split("\n");
            content = lines.length > 500
              ? lines.slice(0, 500).join("\n") + `\n... (truncated, ${lines.length} lines total)`
              : raw;
          } catch { /* ignore */ }
        }

        if (content) {
          contextParts.push(`[${name}] (${uri})\n\`\`\`\n${content}\n\`\`\``);
        } else if (uri) {
          contextParts.push(`[${name}] (${uri})`);
        }
        break;
      }
    }
  }

  const userText = textParts.join("\n");
  if (contextParts.length === 0) return userText;

  return `<user_message>\n${userText}\n</user_message>\n\n<attached_context>\n${contextParts.join("\n\n")}\n</attached_context>`;
}
