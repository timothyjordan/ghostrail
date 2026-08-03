#!/usr/bin/env node
import process from "node:process";
import { run } from "./cli.js";

run(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`ghostrail: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
