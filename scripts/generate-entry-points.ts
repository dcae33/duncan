import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "fs";
import { join, dirname, resolve } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, "..");
const TEMPLATE_PATH = join(ROOT, "shared", "entry-point-template.md");
const OVERRIDES_DIR = join(ROOT, "shared", "overrides");

interface Override {
  output_file: string;
  tool_header: string;
  tool_specific: string;
  format_notes: string;
}

function parseYaml(content: string): Override {
  const result: Record<string, string> = {};
  let currentKey = "";
  let multilineValue = "";
  let inMultiline = false;
  let multilineIndent = 0;

  for (const line of content.split("\n")) {
    if (inMultiline) {
      // Detect end of multiline block: a line that is not indented enough
      // and contains a key pattern like "key:"
      const lineIndent = line.search(/\S/);
      if (lineIndent >= 0 && lineIndent < multilineIndent && line.trim().match(/^\w[\w_]*:/)) {
        result[currentKey] = multilineValue.trimEnd();
        inMultiline = false;
        // Fall through to process this line as a new key
      } else if (line.trim() === "" || lineIndent >= multilineIndent) {
        // Continue multiline
        const stripped = lineIndent >= multilineIndent ? line.slice(multilineIndent) : line;
        multilineValue += stripped + "\n";
        continue;
      } else {
        // End of multiline (e.g., end of file or different structure)
        result[currentKey] = multilineValue.trimEnd();
        inMultiline = false;
      }
    }

    const match = line.match(/^(\w[\w_]*):\s*(.*)/);
    if (match) {
      const [, key, value] = match;
      if (value === "|") {
        currentKey = key;
        multilineValue = "";
        inMultiline = true;
        // Detect indent from next line
        multilineIndent = 2;
      } else {
        result[key] = value.replace(/^["']|["']$/g, "");
      }
    }
  }

  if (inMultiline) {
    result[currentKey] = multilineValue.trimEnd();
  }

  return {
    output_file: result.output_file || "",
    tool_header: result.tool_header || "",
    tool_specific: result.tool_specific || "",
    format_notes: result.format_notes || "",
  };
}

function main() {
  const template = readFileSync(TEMPLATE_PATH, "utf-8");
  const overrideFiles = readdirSync(OVERRIDES_DIR).filter((f) => f.endsWith(".yaml"));

  console.log(`Template: ${TEMPLATE_PATH}`);
  console.log(`Found ${overrideFiles.length} override(s)\n`);

  for (const file of overrideFiles) {
    const overridePath = join(OVERRIDES_DIR, file);
    const overrideContent = readFileSync(overridePath, "utf-8");
    const override = parseYaml(overrideContent);

    let output = template;
    output = output.replace("{{TOOL_HEADER}}", override.tool_header);
    output = output.replace("{{TOOL_SPECIFIC}}", override.tool_specific);

    // Clean up empty lines from empty replacements
    output = output.replace(/\n{3,}/g, "\n\n");

    const outputPath = join(ROOT, override.output_file);
    const outputDir = dirname(outputPath);
    if (!existsSync(outputDir)) {
      mkdirSync(outputDir, { recursive: true });
    }

    writeFileSync(outputPath, output, "utf-8");

    const wordCount = output.split(/\s+/).filter(Boolean).length;
    console.log(`Generated: ${override.output_file} (${wordCount} words)`);
  }

  console.log("\nDone.");
}

main();
