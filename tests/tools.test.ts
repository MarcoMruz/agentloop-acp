import { describe, it, expect } from "vitest";
import { toolNameToKind, toolRichTitle, toolExtraContent } from "../src/tools.js";

describe("toolNameToKind", () => {
  it("maps read-related tools to 'read'", () => {
    expect(toolNameToKind("read")).toBe("read");
    expect(toolNameToKind("ReadFile")).toBe("read");
    expect(toolNameToKind("cat")).toBe("read");
    expect(toolNameToKind("ls")).toBe("read");
    expect(toolNameToKind("find")).toBe("read");
    expect(toolNameToKind("grep")).toBe("read");
  });

  it("maps write/edit tools to 'edit'", () => {
    expect(toolNameToKind("write")).toBe("edit");
    expect(toolNameToKind("WriteFile")).toBe("edit");
    expect(toolNameToKind("edit")).toBe("edit");
    expect(toolNameToKind("EditFile")).toBe("edit");
    expect(toolNameToKind("create")).toBe("edit");
    expect(toolNameToKind("mkdir")).toBe("edit");
  });

  it("maps delete tools to 'delete'", () => {
    expect(toolNameToKind("delete")).toBe("delete");
    expect(toolNameToKind("rm")).toBe("delete");
    expect(toolNameToKind("DeleteFile")).toBe("delete");
  });

  it("maps move/rename tools to 'move'", () => {
    expect(toolNameToKind("move")).toBe("move");
    expect(toolNameToKind("rename")).toBe("move");
    expect(toolNameToKind("mv")).toBe("move");
  });

  it("maps search tools to 'search'", () => {
    expect(toolNameToKind("search")).toBe("search");
  });

  it("maps bash/exec tools to 'execute'", () => {
    expect(toolNameToKind("bash")).toBe("execute");
    expect(toolNameToKind("exec")).toBe("execute");
    expect(toolNameToKind("run")).toBe("execute");
    expect(toolNameToKind("sh")).toBe("execute");
  });

  it("maps fetch/http tools to 'fetch'", () => {
    expect(toolNameToKind("fetch")).toBe("fetch");
    expect(toolNameToKind("curl")).toBe("fetch");
    expect(toolNameToKind("http")).toBe("fetch");
  });

  it("returns 'other' for unknown tools", () => {
    expect(toolNameToKind("unknown")).toBe("other");
    expect(toolNameToKind("custom_tool")).toBe("other");
  });
});

describe("toolRichTitle", () => {
  it("includes command for bash tools", () => {
    expect(toolRichTitle("bash", { command: "ls -la" })).toBe("bash: ls -la");
    expect(toolRichTitle("BashTool", { command: "npm test" })).toBe("BashTool: npm test");
  });

  it("includes path for file tools", () => {
    expect(toolRichTitle("read", { path: "/src/main.rs" })).toBe("read: /src/main.rs");
    expect(toolRichTitle("write", { path: "/src/lib.rs" })).toBe("write: /src/lib.rs");
  });

  it("returns bare tool name when no command or path", () => {
    expect(toolRichTitle("unknown", {})).toBe("unknown");
    expect(toolRichTitle("tool", null)).toBe("tool");
  });
});

describe("toolExtraContent", () => {
  it("returns diff for edit tools with old/new text", () => {
    const result = toolExtraContent("edit", {
      path: "main.rs",
      oldText: "fn main() {}",
      newText: "fn main() { println!(\"hello\"); }",
    });
    expect(result).not.toBeNull();
    expect(result).toContain("--- main.rs");
    expect(result).toContain("+++ main.rs");
  });

  it("supports snake_case old_text/new_text", () => {
    const result = toolExtraContent("edit", {
      path: "file.rs",
      old_text: "old",
      new_text: "new",
    });
    expect(result).not.toBeNull();
    expect(result).toContain("-old");
    expect(result).toContain("+new");
  });

  it("returns null for edit tool without old/new text", () => {
    expect(toolExtraContent("edit", { path: "file.rs" })).toBeNull();
  });

  it("returns content preview for write tools", () => {
    const result = toolExtraContent("write", {
      path: "output.rs",
      content: "fn foo() {}\n",
    });
    expect(result).not.toBeNull();
    expect(result).toContain("// output.rs");
    expect(result).toContain("fn foo() {}");
  });

  it("truncates write content over 200 lines", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    const result = toolExtraContent("write", {
      path: "big.rs",
      content: lines.join("\n"),
    });
    expect(result).toContain("more lines");
  });

  it("returns null for other tools", () => {
    expect(toolExtraContent("bash", { command: "ls" })).toBeNull();
    expect(toolExtraContent("read", { path: "file.rs" })).toBeNull();
  });
});
