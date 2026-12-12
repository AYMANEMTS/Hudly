/* global process, console, setTimeout */
// A stand-in for `claude -p --output-format stream-json`: reads the task on stdin, edits files in
// its working folder, and prints the same kind of JSON lines. "slow" in the task makes it wait.
import { appendFileSync, writeFileSync } from "node:fs";

let task = "";
process.stdin.on("data", (d) => (task += d));
process.stdin.on("end", async () => {
  const say = (ev) => console.log(JSON.stringify(ev));
  say({ type: "system", subtype: "init" });
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "a.txt" } }] } });
  if (task.includes("slow")) await new Promise((r) => setTimeout(r, 60_000));
  appendFileSync("a.txt", "two\n");
  writeFileSync("new.txt", "fresh\n");
  say({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "C:/x/a.txt" } }] },
  });
  say({ type: "assistant", message: { content: [{ type: "text", text: "Working on it" }] } });
  if (task.includes("fail")) {
    say({ type: "result", subtype: "error_during_execution", is_error: true, result: "it broke" });
    process.exit(1);
  }
  say({ type: "result", subtype: "success", result: `Did: ${task.trim()}`, total_cost_usd: 0.12 });
});
