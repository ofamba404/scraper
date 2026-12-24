// Append one mechanical lesson to docs/LEARNINGS.md.
// Usage:
//   node append-learning.mjs --symptom "..." --missing "..." --fix "..." --next "..."
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, token, i, all) => {
    if (!token.startsWith("--")) return pairs;
    pairs.push([token.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : ""]);
    return pairs;
  }, []),
);

const fields = ["symptom", "missing", "fix", "next"];
const missing = fields.filter((k) => !args[k] || !args[k].trim());
if (missing.length) {
  console.error(`Need ${missing.map((k) => "--" + k).join(" ")}`);
  process.exit(1);
}

const text = fields.map((k) => args[k].trim());
if (text.some((s) => s.length > 400)) {
  console.error("Each field must be one sentence, under 400 characters.");
  process.exit(1);
}
const secret = /sk_[A-Za-z0-9]|AQ\.[A-Za-z0-9]|api[_-]?key|bearer\s+[A-Za-z0-9]|-----BEGIN/i;
if (text.some((s) => secret.test(s))) {
  console.error("Refusing to store a token or key.");
  process.exit(1);
}

const learnings = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../docs/LEARNINGS.md");
let body = await fs.readFile(learnings, "utf8");
if (!body.includes("## New gaps")) {
  body += "\n\n## New gaps\n\nRead these before classifying.\n";
}
const symptom = text[0];
if (body.includes(`### `) && body.split("## New gaps")[1]?.includes(symptom)) {
  console.error("That symptom is already logged. Promote one line into CLASSIFY.md instead of adding another entry.");
  process.exit(1);
}

const day = new Date().toISOString().slice(0, 10);
const block = [
  "",
  `### ${day} — ${symptom}`,
  `Missing: ${text[1]}`,
  `Fix: ${text[2]}`,
  `Next: ${text[3]}`,
  "",
].join("\n");

await fs.writeFile(learnings, body.trimEnd() + "\n" + block);
console.log(`Appended to ${learnings}`);
