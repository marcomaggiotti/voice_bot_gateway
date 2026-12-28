// Builds the devices' page out of src/kit and puts it into app/devicekit, next to its Python half; with
// folders as arguments also there. A device gets the whole folder, and nothing in it is edited there.
//
//   npm run kit                                                              after a change in src/kit
//   npm run kit -- ../../sentinel_sensor_gear/sentinel ../../drago_bot/dashboard
//
// Preact stands in for React: the same components, in a tenth of the size.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const web = fileURLToPath(new URL(".", import.meta.url));
const kit = resolve(web, "../app/devicekit"), source = join(web, "src/kit"), built = join(kit, "static");
const PREACT = {
  "react-dom/client": "preact/compat/client", "react/jsx-runtime": "preact/jsx-runtime", "react-dom": "preact/compat", react: "preact/compat",
};
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");

rmSync(built, { recursive: true, force: true });
await build({
  configFile: false, root: web, logLevel: "warn", resolve: { alias: PREACT }, esbuild: { jsx: "automatic" },
  build: {
    outDir: built, emptyOutDir: false, target: "es2020", copyPublicDir: false, cssCodeSplit: false, // a file of its own
    rollupOptions: { input: join(source, "device.tsx"), output: { format: "iife", entryFileNames: "kit.js", assetFileNames: "kit[extname]" } },
  },
});
cpSync(join(source, "index.html"), join(built, "index.html"));

/** What the folder was made from, and what is in it: both are checked by tests (devicekit.changed()). */
const files = ["__init__.py", "pi.py", ...readdirSync(built).sort().map((name) => `static/${name}`)];
const seal = {
  source: sha(...readdirSync(source).sort().map((name) => readFileSync(join(source, name)))),
  files: Object.fromEntries(files.map((name) => [name, sha(readFileSync(join(kit, name)))])),
};
writeFileSync(join(kit, "seal.json"), JSON.stringify(seal, null, 1) + "\n");

for (const folder of process.argv.slice(2)) {
  const target = join(resolve(folder), "devicekit");
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const name of [...files, "seal.json"]) cpSync(join(kit, name), join(target, name), { recursive: true });
  console.log(target);
}
