from pathlib import Path
p = Path("dev-packages/node-integration-tests/utils/runner/createRunner.ts")
s = p.read_text().replace("import { existsSync } from 'fs';", "import { appendFileSync, existsSync } from 'fs';")
s = s.replace("  const result = spawnSync(runtime, [buildScript, testPath]", "  const buildStarted = performance.now();\n  const result = spawnSync(runtime, [buildScript, testPath]")
s = s.replace("  const outputPath = result.stdout?.match", "  appendFileSync(process.env.BUN_BUILD_PROFILE!, JSON.stringify({ file: testPath, ms: performance.now() - buildStarted }) + '\\n');\n  const outputPath = result.stdout?.match")
p.write_text(s)
