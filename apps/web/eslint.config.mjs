import { dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const nextConfigPath = require.resolve("eslint-config-next");
const nextRequire = createRequire(nextConfigPath);
const { FlatCompat } = nextRequire("@eslint/eslintrc");
const compat = new FlatCompat({ baseDirectory: dirname(nextConfigPath) });
export default [...compat.extends("next/core-web-vitals", "next/typescript")];
