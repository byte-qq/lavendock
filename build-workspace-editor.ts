import {basename, resolve} from "node:path";

export async function buildWorkspaceEditor(appRoot: string) {
  const bundle = await Bun.build({
    entrypoints: [
      resolve(appRoot, "public/workspace-editor.js"),
      Bun.fileURLToPath(import.meta.resolve("monaco-editor/editor/editor.worker.js")),
      Bun.fileURLToPath(import.meta.resolve("monaco-editor/languages/features/json/json.worker.js")),
    ],
    target: "browser",
    format: "esm",
    minify: true,
    splitting: true,
    naming: {entry: "[name].[ext]", chunk: "chunk-[hash].[ext]"},
    loader: {".ttf": "file", ".wasm": "file"},
  });
  const files = bundle.outputs.map(output => [basename(output.path), output] as const);
  const notices = ["LICENSE", "ThirdPartyNotices.txt"].map(name => [
    name, Bun.file(resolve(appRoot, "node_modules/monaco-editor", name), {type: "text/plain; charset=utf-8"}),
  ] as const);
  return new Map(await Promise.all([...files, ...notices].map(async ([name, file]) => [
    "/workspace-editor/" + name,
    {type: file.type, body: Buffer.from(await file.arrayBuffer())},
  ] as const)));
}

if (import.meta.main) await buildWorkspaceEditor(import.meta.dir);
