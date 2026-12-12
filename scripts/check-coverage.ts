import { runTests } from "./run-tests.js";

await runTests("coverage", process.argv.slice(2));
